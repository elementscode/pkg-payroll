/** @test tx=false */

import { test, equal, db } from "@elements/app";
import { configure } from "./configure";
import { ImportReport } from "./models";
import { importFiles } from "./services";
import { acme, acmeFile } from "./testing";

/*
 * Tests with real commits on separate database connections. This file's
 * tests are not wrapped in a transaction: each `db.tx()` of importFiles
 * checks out its own connection and commits, so two imports running at once
 * are two sessions racing, as two requests are.
 *
 * The pay runs are dated in 2039, which no other test file uses, and every
 * file's name starts with "race-", so cleanUp deletes exactly what this file
 * committed.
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

/* Deleting a pay run deletes its lines, withdrawals and notes with it. */
function cleanUp(): void {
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

  test("this file leaves nothing behind", () => {
    cleanUp();

    equal(storedDays(), []);
  });
});
