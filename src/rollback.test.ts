/** @test tx=false */

import { ValidationError, test, equal, db } from "@elements/app";
import { configure } from "./configure";
import { PayRun } from "./models";
import { importFiles } from "./services";
import { acme, acmeFile } from "./testing";

/*
 * Runs dated in 2032, which no other test file uses, so this file's real
 * commits are its own. The last two lines are the run "rollback-1" before
 * and after a correction that adds 5000 cents of tax.
 */
const JUNE_15 = "2032-06-15,800000,150000,50000,500000";
const JUNE_30 = "2032-06-30,800000,155000,50000,505000";
const JULY_15 = "2032-07-15,800000,150000,50000,500000,rollback-1";
const JULY_15_CORRECTED = "2032-07-15,800000,155000,50000,500000,rollback-1";

const FILES = ["rollback-june.csv", "rollback-july.csv", "rollback-july-corrected.csv", "rollback-july-twice.csv"];

/* The totals of the stored pay runs that name one of this test's files, the earliest pay day first. */
function storedTotals(): number[] {
  return db.query<{ totalCents: number }>`
    select r.totalCents
    from payroll.payRuns r
    join payroll.files f on f.id = r.fileId
    where f.name = any(${FILES}::text[])
    order by
      r.paidOn,
      r.id
  `.all().map((row) => row.totalCents);
}

function storedFiles(): string[] {
  return db.query<{ name: string }>`
    select name
    from payroll.files
    where name = any(${FILES}::text[])
    order by name
  `.all().map((row) => row.name);
}

/* Deleting a pay run deletes its lines, withdrawals and notes with it. */
function cleanUp(): void {
  db.query`
    delete from payroll.payRuns
    where fileId in (
      select id
      from payroll.files
      where name = any(${FILES}::text[])
    )
  `;

  db.query`
    delete from payroll.files
    where name = any(${FILES}::text[])
  `;
}

test("payroll rollback", () => {
  test("a throw from onPayRun rolls back the file and every pay run of it", async () => {
    cleanUp();

    configure({}, {
      providers: [acme],
      onPayRun: (payRun: PayRun) => {
        if (payRun.paidOn === "2032-06-30") {
          throw new ValidationError("The ledger has no Wages account.");
        }
      },
    });

    const report = await importFiles([acmeFile("rollback-june.csv", [JUNE_15, JUNE_30])]);

    equal(report.files[0].imported, false);
    equal(report.files[0].reason, "The ledger has no Wages account.");
    equal(report.addedCount, 0);
    equal(storedTotals(), []);
    equal(storedFiles(), []);

    configure({}, { providers: [acme] });

    const again = await importFiles([acmeFile("rollback-june.csv", [JUNE_15, JUNE_30])]);

    equal(again.addedCount, 2);
    equal(storedTotals(), [700000, 710000]);
    equal(storedFiles(), ["rollback-june.csv"]);

    cleanUp();
  });

  test("a throw from onPayRunChanged undoes the change to the stored run, and the corrected file is refused", async () => {
    cleanUp();

    configure({}, {
      providers: [acme],
      onPayRunChanged: () => {
        throw new ValidationError("The ledger's period is closed.");
      },
    });

    await importFiles([acmeFile("rollback-july.csv", [JULY_15])]);

    const corrected = await importFiles([acmeFile("rollback-july-corrected.csv", [JULY_15_CORRECTED])]);

    equal(corrected.files[0].imported, false);
    equal(corrected.files[0].reason, "The ledger's period is closed.");
    equal(corrected.changedCount, 0);
    equal(storedTotals(), [700000]);
    equal(storedFiles(), ["rollback-july.csv"]);

    cleanUp();
  });

  test("an error that is not a ValidationError is thrown on, no word of it is in a report, and the file is rolled back", async () => {
    cleanUp();

    /* What a database or a hook's own code says when it fails: text no browser should see. */
    const secret = 'duplicate key value violates unique constraint "ledgerEntriesKey" (password=hunter2)';

    configure({}, {
      providers: [acme],
      onPayRun: (payRun: PayRun) => {
        if (payRun.paidOn === "2032-06-30") {
          throw new Error(secret);
        }
      },
    });

    let thrown = "";
    let report = "";

    try {
      report = JSON.stringify(await importFiles([acmeFile("rollback-june.csv", [JUNE_15, JUNE_30])]));
    }
    catch (error) {
      thrown = (error as Error).message;
    }

    equal(report, "");
    equal(thrown, secret);
    equal(storedTotals(), []);
    equal(storedFiles(), []);

    /* The same from a provider's reader: its own error is thrown on, and a ValidationError is the file's reason. */
    configure({}, {
      providers: [{
        vendor: "broken",
        recognizes: () => true,
        read: () => {
          throw new TypeError(secret);
        },
      }],
    });

    thrown = "";
    report = "";

    try {
      report = JSON.stringify(await importFiles([acmeFile("rollback-broken.csv", [JUNE_15])]));
    }
    catch (error) {
      thrown = (error as Error).message;
    }

    equal([report, thrown], ["", secret]);
    equal(storedFiles(), []);

    cleanUp();
  });

  test("a file that gives one pay run two sets of amounts is refused and nothing from it is stored", async () => {
    cleanUp();
    configure({}, { providers: [acme] });

    const report = await importFiles([acmeFile("rollback-july-twice.csv", [JULY_15, JULY_15_CORRECTED])]);

    equal(report.files[0].imported, false);
    equal(report.files[0].reason, "The file has the pay run of 2032-07-15 twice, with different amounts.");
    equal(storedTotals(), []);
    equal(storedFiles(), []);

    cleanUp();
  });
});
