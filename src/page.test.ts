import { test, equal, session } from "@elements/app";
import { configure } from "./configure";
import { debitWords, fileWords } from "./models";
import { payrollData } from "./pages/payroll";
import { Payroll } from "./pages/payroll/template";
import { importFiles, recordPayRun, reportDebit } from "./services";
import { PayRunTable } from "./templates/pay-run-table";
import { acme, acmeFile } from "./testing";

/* The id of the user each test signs in as: the package refuses every page and rpc function for nobody. */
const SIGNED_IN = "00000000-0000-4000-8000-0000000000aa";

/*
 * Pay runs dated in 2035 and 2036 and bank ids from 51, which no other test
 * file uses. Test files run at the same time, each in its own open database
 * transaction, and two files that store the same pay run and the same debit
 * in opposite orders each wait for the other.
 */
const MARCH_14 = "2035-03-14,800000,150000,50000,500000";
const MARCH_31 = "2035-03-31,800000,155000,50000,505000";
const APRIL_15 = "2035-04-15,800000,150000,50000,500000";

/* A uuid for the nth bank transaction of this file. */
function bankId(n: number): string {
  return `00000000-0000-4000-8000-${String(50 + n).padStart(12, "0")}`;
}

/* The run of 2035-03-14 with 5000 cents more tax, so the file changes the stored run. */
const MARCH_14_CORRECTED = "2035-03-14,800000,155000,50000,500000";

test("payroll page", () => {
  test("payrollData has the years, the pay runs of the shown year with their sums, and what is not matched", async () => {
    session.login(SIGNED_IN);

    configure({}, { providers: [acme] });

    await reportDebit({ externalId: bankId(1), postedOn: "2035-03-14", amountCents: 700000, description: "ACME PAYROLL" });
    await reportDebit({ externalId: bankId(9), postedOn: "2035-01-02", amountCents: 1234, description: "ACME FEE" });

    const report = await importFiles([acmeFile("march.csv", [MARCH_14, MARCH_31])]);
    const data = payrollData(report, 2035);

    equal(data.title, "Pay runs");
    equal(data.report, report);
    equal(data.years.includes(2035), true);
    equal(data.year!.year, 2035);
    equal(data.year!.payRuns.map((payRun) => payRun.paidOn), ["2035-03-31", "2035-03-14"]);
    equal(data.year!.payRuns.map((payRun) => payRun.totalCents), [710000, 700000]);
    equal(data.year!.grossCents, 1600000);
    equal(data.year!.totalCents, 1410000);
    equal(data.unmatched.payRunsWithoutDebit.some((payRun) => payRun.paidOn === "2035-03-31"), true);
    equal(data.unmatched.debitsWithoutPayRun.map((debit) => debit.description), ["ACME FEE"]);
  });

  test("the pay date of a pay run is a link only when the app's link for that pay run is not null", async () => {
    session.login(SIGNED_IN);

    configure({}, { providers: [acme] });

    await importFiles([acmeFile("march.csv", [MARCH_14, MARCH_31])]);

    const year = payrollData(undefined, 2035).year!;
    const first = year.payRuns[0].id;
    const plain = new PayRunTable({ year, link: () => null }).toHtml();

    const linked = new PayRunTable({
      year,
      link: (id: string) => (id === first ? `/t-entry/${id}` : null),
    }).toHtml();

    equal(plain.includes("<a "), false);
    equal(linked.includes(`href='/t-entry/${first}'`), true);
    equal(linked.split("/t-entry/").length, 2);
  });

  test("an app with no record of a pay run passes payRun: null, and every pay date is plain text", async () => {
    session.login(SIGNED_IN);

    configure({}, { providers: [acme] });

    await importFiles([acmeFile("march.csv", [MARCH_14, MARCH_31])]);

    const data = payrollData(undefined, 2035);
    const plain = new Payroll({ data, links: { payRun: null } }).toHtml();
    const linked = new Payroll({ data, links: { payRun: (id: string) => `/t-entry/${id}` } }).toHtml();

    equal(plain.includes("Mar 14, 2035"), true);
    equal(plain.includes("href="), false);
    equal(linked.includes(`href='/t-entry/${data.year!.payRuns[0].id}'`), true);
  });

  test("every link the page renders comes from its links, and the year select posts to the same page", async () => {
    session.login(SIGNED_IN);

    configure({}, { providers: [acme] });

    await importFiles([acmeFile("years.csv", [MARCH_14, "2036-03-15,800000,150000,50000,500000"])]);

    const html = new Payroll({
      data: payrollData(undefined, 2035),
      links: { payRun: (id: string) => `/t-entry/${id}` },
    }).toHtml();

    /* The value of every href and action attribute of the page. */
    const targets = [...html.matchAll(/\s(?:href|action)=(['"])(.*?)\1/g)].map((each) => each[2]);

    equal(targets.length > 0, true);
    equal(targets.filter((each) => !each.startsWith("/t-entry/")), []);

    /* The year select is drawn, in a form with no action. */
    equal(html.includes("aria-label='Years'"), true);
  });

  test("payrollData shows the newest year when the year asked for has no pay run", async () => {
    session.login(SIGNED_IN);

    configure({}, { providers: [acme] });

    await importFiles([acmeFile("march.csv", [MARCH_14])]);

    const data = payrollData(undefined, 1999);

    equal(data.years.includes(1999), false);
    equal(data.year!.year, data.years[0]);
  });

  test("a pay run's notes are in the year's list, in their order", async () => {
    session.login(SIGNED_IN);

    configure({}, {});

    const input = acme.read({ name: "one.csv", bytes: new Uint8Array(), text: `ACME PAYROLL\n${APRIL_15}` }).payRuns[0];

    input.details.notes = ["The first note.", "The second note."];
    await recordPayRun(input);

    const listed = payrollData(undefined, 2035).year!.payRuns.find((payRun) => payRun.paidOn === "2035-04-15")!;

    equal(listed.notes, ["The first note.", "The second note."]);
  });

  test("fileWords says what importing a file did", async () => {
    session.login(SIGNED_IN);

    configure({}, { providers: [acme], onPayRunChanged: () => {} });

    const first = await importFiles([
      acmeFile("march.csv", [MARCH_14, MARCH_31]),
      { name: "notes.csv", bytes: new TextEncoder().encode("hello") },
    ]);

    const second = await importFiles([acmeFile("march-corrected.csv", [MARCH_14_CORRECTED, MARCH_31])]);

    equal(fileWords(first.files[0]), ": Acme Acme Register. 2 pay runs added, 0 skipped as already imported.");
    equal(fileWords(first.files[1]), ": refused. The file is not a payroll export this app reads. It reads exports from: acme.");

    equal(
      fileWords(second.files[0]),
      ": Acme Acme Register. 0 pay runs added, 1 changed to the file's amounts, 1 skipped as already imported.",
    );
  });

  test("debitWords says whether a pay run's bank debits have arrived", async () => {
    session.login(SIGNED_IN);

    configure({}, { providers: [acme] });

    await reportDebit({ externalId: bankId(1), postedOn: "2035-03-14", amountCents: 700000 });
    await reportDebit({ externalId: bankId(2), postedOn: "2035-04-14", amountCents: 500000 });
    await reportDebit({ externalId: bankId(3), postedOn: "2035-04-16", amountCents: 200000 });

    const report = await importFiles([acmeFile("spring.csv", [MARCH_14, MARCH_31, APRIL_15, "2035-05-15,0,0,0,0"])]);
    const [march14, march31, april15, may15] = report.files[0].added;

    equal(debitWords(march14), "matched to the bank debit of 2035-03-14");
    equal(debitWords(march31), "waiting for its bank debit");
    equal(debitWords(april15), "matched to 2 bank debits");
    equal(debitWords(may15), "nothing to pay from the bank");
  });
});
