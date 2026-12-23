import { test, equal } from "@elements/app";
import { configure } from "./configure";
import { payrollData } from "./pages/payroll";
import { Payroll } from "./pages/payroll/template";
import { importFiles, reportDebit } from "./services";
import { MARCH_14, MARCH_31, acme, acmeFile, bankId } from "./testing";

test("payroll page", () => {
  test("the page lists what the drop did, the pay runs by year and what is not matched", async () => {
    configure({ path: "/pay" }, { providers: [acme] });

    await reportDebit({ externalId: bankId(1), postedOn: "2031-03-14", amountCents: 700000, description: "ACME PAYROLL" });
    await reportDebit({ externalId: bankId(9), postedOn: "2031-01-02", amountCents: 1234, description: "ACME FEE" });

    const report = await importFiles([
      acmeFile("march.csv", [MARCH_14, MARCH_31]),
      { name: "notes.csv", bytes: new TextEncoder().encode("hello") },
    ]);

    const data = payrollData(report);
    const page = new Payroll({ data }).toHtml();

    equal(data.title, "Pay runs");
    equal(data.path, "/pay");
    equal(data.vendors, ["acme"]);
    equal(data.years.some((year) => year.year === 2031), true);
    equal(page.includes("2 pay runs added, 0 skipped as already imported."), true);
    equal(page.includes("matched to the bank debit of 2031-03-14"), true);
    equal(page.includes("waiting for its bank debit"), true);
    equal(page.includes("refused. The file is not a payroll export this app reads."), true);
    equal(page.includes("$16,000.00"), true);
    equal(page.includes("Pay runs with no bank debit"), true);
    equal(page.includes("ACME FEE"), true);
  });
});
