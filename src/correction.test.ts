import { test, equal } from "@elements/app";
import { PayrollHooks, configure } from "./configure";
import { PayRun, PayRunStatus } from "./models";
import { importFiles, listPayRuns, recordPayRun, reportDebit } from "./services";
import { acme, acmeFile, bankId } from "./testing";

/*
 * Pay runs dated in 2034, which no other test file uses. The first file has
 * the run "run-1" with a total of 700000 cents. The corrected file has the
 * same run with 5000 cents more tax withheld, so its total is 705000. The
 * last two lines are one run with no vendor id, before and after the same
 * correction.
 */
const FIRST = "2034-03-14,800000,150000,50000,500000,run-1";
const CORRECTED = "2034-03-14,800000,155000,50000,500000,run-1";
const NO_ID = "2034-04-14,800000,150000,50000,500000";
const NO_ID_CORRECTED = "2034-04-14,800000,155000,50000,500000";

function payRunsOf2034(): PayRun[] {
  return listPayRuns().filter((payRun) => payRun.paidOn.startsWith("2034"));
}

/*
 * An app's books for the test: one posting of cents for each pay run id, as
 * a ledger holds one journal entry for a pay run. postings counts every
 * posting ever made, so a second posting for one run shows.
 */
interface Books {
  cents: Map<string, number>;
  postings: number;
}

function setUp(hooks: PayrollHooks = {}): Books {
  const books: Books = { cents: new Map<string, number>(), postings: 0 };

  configure({}, {
    providers: [acme],
    onPayRun: (payRun: PayRun) => {
      books.cents.set(payRun.id, payRun.totalCents);
      books.postings++;
    },
    onPayRunChanged: (payRun: PayRun, previous: PayRun) => {
      equal(previous.id, payRun.id);
      equal(books.cents.get(previous.id), previous.totalCents);

      books.cents.set(payRun.id, payRun.totalCents);
    },
    ...hooks,
  });

  return books;
}

test("payroll corrections", () => {
  test("a corrected file for a pay run with the same vendor id changes the stored run and stores no second run", async () => {
    const books = setUp();
    const first = await importFiles([acmeFile("march.csv", [FIRST])]);
    const corrected = await importFiles([acmeFile("march-corrected.csv", [CORRECTED])]);
    const stored = payRunsOf2034();

    equal(stored.length, 1);
    equal(stored[0].id, first.files[0].added[0].payRun.id);
    equal(stored[0].totalCents, 705000);
    equal(stored[0].employeeTaxesCents, 155000);
    equal(stored[0].details.employeeTaxes, { Withheld: 155000 });
    equal(stored[0].details.withdrawals.map((withdrawal) => withdrawal.amountCents), [500000, 205000]);
    equal(stored[0].fileId, corrected.files[0].changed[0].payRun.fileId);

    equal(corrected.addedCount, 0);
    equal(corrected.changedCount, 1);
    equal(corrected.skippedCount, 0);
    equal(corrected.files[0].changed.map((each) => each.payRun.id), [stored[0].id]);

    equal(books.postings, 1);
    equal([...books.cents.values()], [705000]);
  });

  test("a corrected file for a pay run with no vendor id changes the run of that vendor, pay day and label", async () => {
    const books = setUp();

    await importFiles([acmeFile("april.csv", [NO_ID])]);

    const corrected = await importFiles([acmeFile("april-corrected.csv", [NO_ID_CORRECTED])]);

    equal(corrected.changedCount, 1);
    equal(payRunsOf2034().map((payRun) => payRun.totalCents), [705000]);
    equal(books.postings, 1);
    equal([...books.cents.values()], [705000]);
  });

  test("the corrected file again, and the first file's bytes again, change the run once each and never add a run", async () => {
    const books = setUp();

    await importFiles([acmeFile("march.csv", [FIRST])]);
    await importFiles([acmeFile("march-corrected.csv", [CORRECTED])]);

    const again = await importFiles([acmeFile("march-corrected.csv", [CORRECTED])]);

    equal(again.changedCount, 0);
    equal(again.skippedCount, 1);
    equal(payRunsOf2034().length, 1);
    equal(books.postings, 1);
  });

  test("recordPayRun changes a stored run that has other amounts and says so", async () => {
    const books = setUp();
    const input = acme.read({ name: "one.csv", bytes: new Uint8Array(), text: `ACME PAYROLL\n${FIRST}` }).payRuns[0];
    const changedInput = acme.read({ name: "one.csv", bytes: new Uint8Array(), text: `ACME PAYROLL\n${CORRECTED}` }).payRuns[0];
    const first = await recordPayRun(input);
    const changed = await recordPayRun(changedInput);
    const same = await recordPayRun(changedInput);

    equal([first.isNew, first.isChanged], [true, false]);
    equal([changed.isNew, changed.isChanged], [false, true]);
    equal([same.isNew, same.isChanged], [false, false]);
    equal(changed.payRun.id, first.payRun.id);
    equal(changed.payRun.totalCents, 705000);
    equal(books.postings, 1);
    equal([...books.cents.values()], [705000]);
  });

  test("an async onPayRunChanged is waited for before the file is reported as imported", async () => {
    let finished = false;

    setUp({
      onPayRunChanged: async () => {
        await Promise.resolve();
        await Promise.resolve();

        finished = true;
      },
    });

    await importFiles([acmeFile("march.csv", [FIRST])]);
    await importFiles([acmeFile("march-corrected.csv", [CORRECTED])]);

    equal(finished, true);
  });

  test("with onPayRun and no onPayRunChanged, a file that changes a stored run is refused and nothing changes", async () => {
    const books = setUp({ onPayRunChanged: undefined });

    await importFiles([acmeFile("march.csv", [FIRST])]);

    const corrected = await importFiles([acmeFile("march-corrected.csv", [CORRECTED])]);

    equal(corrected.files[0].imported, false);
    equal(
      corrected.files[0].reason,
      "@elements/payroll: the file changes the pay run of 2034-03-14, which is already imported. Pass an onPayRunChanged function to payroll.configure() so the app can correct what it recorded for the run.",
    );
    equal(payRunsOf2034().map((payRun) => payRun.totalCents), [700000]);
    equal(books.postings, 1);
  });

  test("a change of total to a run that is matched to its bank debits is refused", async () => {
    const books = setUp();

    await importFiles([acmeFile("march.csv", [FIRST])]);
    await reportDebit({ externalId: bankId(41), postedOn: "2034-03-14", amountCents: 700000 });

    const corrected = await importFiles([acmeFile("march-corrected.csv", [CORRECTED])]);

    equal(corrected.files[0].imported, false);
    equal(
      corrected.files[0].reason,
      "The pay run of 2034-03-14 is matched to bank debits of $7,000.00, and the file gives it a total of $7,050.00.",
    );
    equal(payRunsOf2034().map((payRun) => payRun.status), [PayRunStatus.Matched]);
    equal([...books.cents.values()], [700000]);
  });

  test("a changed run is matched to a debit of its new total that was waiting", async () => {
    setUp();

    await reportDebit({ externalId: bankId(42), postedOn: "2034-03-14", amountCents: 705000 });
    await importFiles([acmeFile("march.csv", [FIRST])]);

    equal(payRunsOf2034()[0].status, PayRunStatus.Waiting);

    const corrected = await importFiles([acmeFile("march-corrected.csv", [CORRECTED])]);

    equal(corrected.files[0].changed[0].matched, true);
    equal(corrected.files[0].changed[0].debits.map((debit) => debit.externalId), [bankId(42)]);
  });
});
