/** @test tx=false */

import { test, assert, equal, db } from "@elements/app";
import { configure } from "./configure";
import { ImportReport } from "./models";
import { importFiles, reportDebit } from "./services";
import { acme, acmeFile } from "./testing";

/*
 * Tests with real commits on separate database connections. This file's
 * tests are not wrapped in a transaction: each `db.tx()` of importFiles
 * checks out its own connection and commits, so two imports running at once
 * are two sessions racing, as two requests are.
 *
 * The pay runs are dated from 2039 to 2042, years no other test file uses.
 * Every file's name starts with "race-" and every debit has one description,
 * so cleanUp deletes exactly what this file committed.
 */
const RUNS = [
  "2039-01-15,800000,150000,50000,500000",
  "2039-01-31,800000,151000,50000,500000",
  "2039-02-15,800000,152000,50000,500000",
  "2039-02-28,800000,153000,50000,500000",
  "2039-03-15,800000,154000,50000,500000",
  "2039-03-31,800000,155000,50000,500000",
];

const RACERS = 8;

/* The bank's words for every debit this file reports, so cleanUp finds them. */
const RACE_DEBIT = "race-debit";

/* Deleting a pay run deletes its lines, withdrawals and notes with it. A
   debit names its pay run, so the debits go first. */
function cleanUp(): void {
  db.query`
    delete from payroll.debits
    where description = ${RACE_DEBIT}
  `;

  db.query`
    delete from payroll.payRuns
    where fileId in (
      select id
      from payroll.files
      where name like 'race-%'
    )
  `;

  db.query`
    delete from payroll.files
    where name like 'race-%'
  `;
}

/* The pay days of the stored pay runs that name one of this file's files, the earliest first. */
function storedDays(): string[] {
  return db.query<{ paidOn: string }>`
    select r.paidOn::text as paidOn
    from payroll.payRuns r
    join payroll.files f on f.id = r.fileId
    where f.name like 'race-%'
    order by r.paidOn
  `.all().map((row) => row.paidOn);
}

/* How many of this file's pay runs wait for a debit. */
function waitingRuns(): number {
  return db.query<{ count: number }>`
    select count(*)::int as count
    from payroll.payRuns r
    join payroll.files f on f.id = r.fileId
    where f.name like 'race-%'
      and r.matchedAt is null
  `.firstOrThrow().count;
}

/* How many of this file's debits are matched to no pay run. */
function unmatchedDebits(): number {
  return db.query<{ count: number }>`
    select count(*)::int as count
    from payroll.debits
    where description = ${RACE_DEBIT}
      and payRunId is null
  `.firstOrThrow().count;
}

/* The message of what each call threw, or "" for a call that threw nothing. */
async function settled(calls: Promise<unknown>[]): Promise<string[]> {
  return await Promise.all(calls.map(async (call) => {
    try {
      await call;
    } catch (error) {
      return (error as Error).message;
    }

    return "";
  }));
}

test("payroll concurrency", () => {
  test("files with the same pay runs in opposite orders, imported at once, are all imported", async () => {
    cleanUp();
    configure({}, { providers: [acme] });

    const forward = acmeFile("race-forward.csv", RUNS);
    const backward = acmeFile("race-backward.csv", [...RUNS].reverse());

    // Each import stores every run of its file in one database transaction.
    // Stored in the order of the file, an import that holds the first run
    // and an import that holds the last each wait for the other, and
    // Postgres stops one of them with "deadlock detected".
    const reports: ImportReport[] = await Promise.all(Array.from({ length: RACERS }, (unused, at) => {
      return importFiles([at % 2 === 0 ? forward : backward]);
    }));

    equal(reports.map((report) => report.files[0].reason).filter((reason) => reason !== null), []);
    equal(reports.filter((report) => report.files[0].imported).length, RACERS);
    equal(reports.reduce((sum, report) => sum + report.addedCount, 0), RUNS.length);
    equal(reports.reduce((sum, report) => sum + report.skippedCount, 0), RUNS.length * (RACERS - 1));
    equal(storedDays(), RUNS.map((run) => run.slice(0, 10)));

    cleanUp();
  });

  test("a pay run and the debit that pays it, arriving at once, end matched", async () => {
    cleanUp();
    configure({}, { providers: [acme] });

    const months = ["01", "02", "03", "04", "05", "06", "07", "08"];

    // Each month has one pay run of 700000 and one debit of 700000, and the
    // months are further apart than the match window. An import that does
    // not see the debit yet, beside a report that does not see the pay run
    // yet, would leave both unmatched for good.
    const arrivals: Promise<unknown>[] = months.flatMap((month) => [
      importFiles([acmeFile(`race-pair-${month}.csv`, [`2040-${month}-15,800000,150000,50000,500000`])]),
      reportDebit({ externalId: crypto.randomUUID(), postedOn: `2040-${month}-15`, amountCents: 700000, description: RACE_DEBIT }),
    ]);

    equal((await settled(arrivals)).filter((message) => message !== ""), []);
    equal(waitingRuns(), 0);
    equal(unmatchedDebits(), 0);

    cleanUp();
  });

  test("a corrected file and a debit report for one pay run, arriving at once, do not stop each other", async () => {
    cleanUp();
    configure({}, { providers: [acme] });

    for (const month of ["01", "02", "03", "04", "05", "06"]) {
      // The stored run has a total of 705000 and a debit of 700000 near it.
      await importFiles([acmeFile(`race-first-${month}.csv`, [`2041-${month}-15,800000,155000,50000,500000`])]);
      await reportDebit({ externalId: crypto.randomUUID(), postedOn: `2041-${month}-15`, amountCents: 700000, description: RACE_DEBIT });

      // The corrected file makes the total 700000, which the first debit
      // pays. The second debit makes the debits add up to 705000. Each holds
      // the run or a debit and then needs the other.
      const corrected = importFiles([acmeFile(`race-corrected-${month}.csv`, [`2041-${month}-15,800000,150000,50000,500000`])]);
      const reported = reportDebit({ externalId: crypto.randomUUID(), postedOn: `2041-${month}-16`, amountCents: 5000, description: RACE_DEBIT });

      equal(await settled([reported]), [""]);

      // The file is imported, or refused because the debit got there first
      // and the run is matched to 705000.
      const reason = (await corrected).files[0].reason ?? "";

      assert(reason === "" || reason.includes("is matched to bank debits"), `the corrected file of month ${month} was refused: ${reason}`);
    }

    equal(waitingRuns(), 0);

    cleanUp();
  });

  test("two pay runs with one total and one debit, imported at once, match the debit to one of them", async () => {
    cleanUp();
    configure({}, { providers: [acme] });

    const months = ["01", "02", "03", "04", "05", "06"];

    for (const month of months) {
      await reportDebit({ externalId: crypto.randomUUID(), postedOn: `2042-${month}-15`, amountCents: 700000, description: RACE_DEBIT });
    }

    // Two runs of one pay day, told apart by Acme's own id for each.
    const imports = months.flatMap((month) => ["a", "b"].map((id) => {
      return importFiles([acmeFile(`race-twin-${month}-${id}.csv`, [`2042-${month}-15,800000,150000,50000,500000,race-${month}-${id}`])]);
    }));

    equal((await Promise.all(imports)).map((report) => report.files[0].reason).filter((reason) => reason !== null), []);
    equal(waitingRuns(), months.length);
    equal(unmatchedDebits(), 0);

    cleanUp();
  });

  test("this file leaves nothing behind", () => {
    cleanUp();

    equal(storedDays(), []);
    equal(unmatchedDebits(), 0);
  });
});
