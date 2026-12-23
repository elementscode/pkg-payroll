/** @test tx=false */

import { test, equal, db } from "@elements/app";
import { configure } from "./configure";
import { PayRun } from "./models";
import { importFiles } from "./services";
import { acme, acmeFile } from "./testing";

/* Runs dated in 2032, which no other test file uses, so this file's real commits are its own. */
const JUNE_15 = "2032-06-15,800000,150000,50000,500000";
const JUNE_30 = "2032-06-30,800000,155000,50000,505000";

function storedRuns(): number {
  return db.query<{ n: number }>`
    select count(*)::int as n
    from payroll.payRuns r
    join payroll.files f on f.id = r.fileId
    where f.name = 'rollback-june.csv'
  `.firstOrThrow().n;
}

function storedFiles(): number {
  return db.query<{ n: number }>`
    select count(*)::int as n
    from payroll.files
    where name = 'rollback-june.csv'
  `.firstOrThrow().n;
}

/* Deleting a pay run deletes its lines, withdrawals and notes with it. */
function cleanUp(): void {
  db.query`
    delete from payroll.payRuns
    where fileId in (
      select id
      from payroll.files
      where name = 'rollback-june.csv'
    )
  `;

  db.query`
    delete from payroll.files
    where name = 'rollback-june.csv'
  `;
}

test("payroll rollback", () => {
  test("a throw from onPayRun rolls back the file and every pay run of it", async () => {
    cleanUp();

    configure({}, {
      providers: [acme],
      onPayRun: (payRun: PayRun) => {
        if (payRun.paidOn === "2032-06-30") {
          throw new Error("The ledger has no Wages account.");
        }
      },
    });

    const report = await importFiles([acmeFile("rollback-june.csv", [JUNE_15, JUNE_30])]);

    equal(report.files[0].imported, false);
    equal(report.files[0].reason, "The ledger has no Wages account.");
    equal(report.addedCount, 0);
    equal(storedRuns(), 0);
    equal(storedFiles(), 0);

    configure({}, { providers: [acme] });

    const again = await importFiles([acmeFile("rollback-june.csv", [JUNE_15, JUNE_30])]);

    equal(again.addedCount, 2);
    equal(storedRuns(), 2);
    equal(storedFiles(), 1);

    cleanUp();
  });
});
