import { test, equal } from "@elements/app";
import { configure } from "./configure";
import { Debit, PayRun, PayRunStatus, Unmatched, WithdrawalKind } from "./models";
import {
  countPayRuns,
  importFiles,
  listPayRuns as everyPayRun,
  matchOf,
  payRunYear,
  payRunYears,
  reportDebit,
  unmatched as everyUnmatched,
} from "./services";
import { APRIL_15, MARCH_14, MARCH_31, acme, acmeFile, bankId } from "./testing";

/*
 * These tests use pay dates in 2031. Another test file commits rows dated
 * 2032 for a moment while it runs, so the lists are read for 2031 only.
 */
function listPayRuns(): PayRun[] {
  return everyPayRun().filter((payRun) => payRun.paidOn.startsWith("2031"));
}

function unmatched(): Unmatched {
  const lists = everyUnmatched();

  return {
    debitsWithoutPayRun: lists.debitsWithoutPayRun,
    payRunsWithoutDebit: lists.payRunsWithoutDebit.filter((payRun) => payRun.paidOn.startsWith("2031")),
    amountDifferences: lists.amountDifferences,
  };
}

function setUp(): { payRuns: PayRun[]; matches: string[] } {
  const seen = { payRuns: [] as PayRun[], matches: [] as string[] };

  configure({}, {
    providers: [acme],
    onPayRun: (payRun: PayRun) => {
      seen.payRuns.push(payRun);
    },
    onMatched: (payRun: PayRun, debit: Debit) => {
      seen.matches.push(`${payRun.paidOn} ${debit.externalId}`);
    },
  });

  return seen;
}

test("payroll", () => {
  test("importFiles stores each pay run of a recognized file and reports it", async () => {
    const seen = setUp();
    const report = await importFiles([acmeFile("march.csv", [MARCH_14, MARCH_31])]);

    equal(report.addedCount, 2);
    equal(report.skippedCount, 0);
    equal(report.refusedCount, 0);
    equal(report.files[0].vendor, "acme");
    equal(report.files[0].report, "Acme Register");
    equal(report.files[0].added.map((each) => each.matched), [false, false]);

    const payRuns = listPayRuns();

    equal(payRuns.map((payRun) => payRun.paidOn), ["2031-03-31", "2031-03-14"]);
    equal(payRuns[1].totalCents, 700000);
    equal(payRuns[1].vendor, "acme");
    equal(payRuns[1].vendorId, null);
    equal(payRuns[1].status, PayRunStatus.Waiting);
    equal(payRuns[1].details.employees, 1);
    equal(payRuns[1].details.earnings, { Regular: 800000 });
    equal(payRuns[1].details.employeeTaxes, { Withheld: 150000 });
    equal(payRuns[1].details.employerTaxes, { Employer: 50000 });
    equal(payRuns[1].details.deductions, {});
    equal(payRuns[1].details.withdrawals, [
      { kind: WithdrawalKind.NetPay, amountCents: 500000 },
      { kind: WithdrawalKind.Taxes, amountCents: 200000 },
    ]);
    equal(payRuns[1].details.notes, []);

    equal(payRuns[1].fileId !== null, true);
    equal(payRuns[0].fileId, payRuns[1].fileId);
    equal(seen.payRuns.length, 2);
    equal(payRunYears().includes(2031), true);
    equal(payRunYear(2031).grossCents, 1600000);
    equal(payRunYear(2031).payRuns.map((payRun) => payRun.id), payRuns.map((payRun) => payRun.id));
  });

  test("countPayRuns counts the stored pay runs", async () => {
    setUp();

    const before = countPayRuns();

    await importFiles([acmeFile("march.csv", [MARCH_14, MARCH_31])]);

    equal(countPayRuns(), before + 2);
  });

  test("a file no provider recognizes is refused and nothing from it is stored", async () => {
    setUp();

    const report = await importFiles([
      { name: "notes.csv", bytes: new TextEncoder().encode("Date,Amount\n2031-03-14,10\n") },
    ]);

    equal(report.refusedCount, 1);
    equal(report.files[0].imported, false);
    equal(report.files[0].reason, "The file is not a payroll export this app reads. It reads exports from: acme.");
    equal(listPayRuns().length, 0);
  });

  test("a file its provider cannot read is refused with the provider's reason", async () => {
    setUp();

    const report = await importFiles([acmeFile("broken.csv", [MARCH_14, "2031-03-31,1"])]);

    equal(report.files[0].imported, false);
    equal(report.files[0].vendor, "acme");
    equal(report.files[0].reason, "A line of the Acme file does not have five fields.");
    equal(listPayRuns().length, 0);
  });

  test("importing the same file twice adds nothing the second time", async () => {
    const seen = setUp();

    await importFiles([acmeFile("march.csv", [MARCH_14, MARCH_31])]);

    const again = await importFiles([acmeFile("march.csv", [MARCH_14, MARCH_31])]);

    equal(again.addedCount, 0);
    equal(again.skippedCount, 2);
    equal(again.files[0].imported, true);
    equal(again.files[0].skipped[0].payRun.fileId, listPayRuns()[0].fileId);
    equal(listPayRuns().length, 2);
    equal(seen.payRuns.length, 2);
  });

  test("two files that overlap add each pay run once", async () => {
    setUp();

    const report = await importFiles([
      acmeFile("march.csv", [MARCH_14, MARCH_31]),
      acmeFile("march-april.csv", [MARCH_31, APRIL_15]),
    ]);

    equal(report.files[1].added.map((each) => each.payRun.paidOn), ["2031-04-15"]);
    equal(report.files[1].skipped.map((each) => each.payRun.paidOn), ["2031-03-31"]);
    equal(listPayRuns().length, 3);
  });

  test("a debit reported before its pay run is matched when the run is imported", async () => {
    const seen = setUp();
    const debit = await reportDebit({ externalId: bankId(1), postedOn: "2031-03-12", amountCents: 700000, description: "ACME PAYROLL" });

    equal(debit.payRunId, null);
    equal(unmatched().debitsWithoutPayRun.map((each) => each.externalId), [bankId(1)]);

    const report = await importFiles([acmeFile("march.csv", [MARCH_14])]);
    const added = report.files[0].added[0];

    equal(added.matched, true);
    equal(added.payRun.status, PayRunStatus.Matched);
    equal(added.payRun.matchedAt !== null, true);
    equal(added.debits.map((each) => each.externalId), [bankId(1)]);
    equal(seen.matches, [`2031-03-14 ${bankId(1)}`]);
    equal(unmatched().debitsWithoutPayRun.length, 0);
  });

  test("a pay run imported before its debit is matched when the debit is reported", async () => {
    const seen = setUp();

    await importFiles([acmeFile("march.csv", [MARCH_14])]);

    equal(unmatched().payRunsWithoutDebit.map((payRun) => payRun.paidOn), ["2031-03-14"]);

    const debit = await reportDebit({ externalId: bankId(2), postedOn: "2031-03-17", amountCents: 700000 });
    const again = await reportDebit({ externalId: bankId(2), postedOn: "2031-03-17", amountCents: 700000 });

    equal(debit.payRunId, listPayRuns()[0].id);
    equal(again.payRunId, debit.payRunId);
    equal(listPayRuns()[0].status, PayRunStatus.Matched);
    equal(seen.matches, [`2031-03-14 ${bankId(2)}`]);
    equal(unmatched().payRunsWithoutDebit.length, 0);
  });

  test("a debit outside the match window does not match", async () => {
    setUp();
    await importFiles([acmeFile("march.csv", [MARCH_14])]);

    const debit = await reportDebit({ externalId: bankId(3), postedOn: "2031-03-20", amountCents: 700000 });

    equal(debit.payRunId, null);
    equal(unmatched().payRunsWithoutDebit.length, 1);
    equal(unmatched().debitsWithoutPayRun.length, 1);
  });

  test("two debits that add up to a run's total match it together", async () => {
    const seen = setUp();

    await importFiles([acmeFile("march.csv", [MARCH_14])]);

    const netPay = await reportDebit({ externalId: bankId(4), postedOn: "2031-03-13", amountCents: 500000 });

    equal(netPay.payRunId, null);

    const taxes = await reportDebit({ externalId: bankId(5), postedOn: "2031-03-15", amountCents: 200000 });
    const match = matchOf(listPayRuns()[0].id);

    equal(taxes.payRunId, match.payRun.id);
    equal(match.matched, true);
    equal(match.debits.map((each) => each.externalId), [bankId(4), bankId(5)]);
    equal(seen.matches.length, 2);
    equal(unmatched().amountDifferences.length, 0);
  });

  test("a debit of a different amount near a pay run is listed as an amount difference", async () => {
    setUp();
    await importFiles([acmeFile("march.csv", [MARCH_14])]);
    await reportDebit({ externalId: bankId(6), postedOn: "2031-03-14", amountCents: 699000 });

    const lists = unmatched();

    equal(lists.amountDifferences.length, 1);
    equal(lists.amountDifferences[0].differenceCents, -1000);
    equal(lists.amountDifferences[0].debits.map((each) => each.externalId), [bankId(6)]);
    equal(lists.payRunsWithoutDebit.length, 0);
    equal(lists.debitsWithoutPayRun.length, 0);
  });
});
