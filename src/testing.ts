import { DroppedFile, PayRunInput, PayrollFile, PayrollProvider } from "./models";
import { readCsv } from "./xlsx";

/*
 * A provider for payroll's own tests. Its export is a CSV whose first line is
 * "ACME PAYROLL" and whose other lines are: pay date, gross, employee taxes,
 * employer taxes, net pay, each amount in cents. It takes net pay and both
 * taxes from the bank.
 */
export const acme: PayrollProvider = {
  name: "acme",

  recognizes(file: PayrollFile): boolean {
    return file.text !== undefined && file.text.startsWith("ACME PAYROLL");
  },

  read(file: PayrollFile): PayRunInput[] {
    return readCsv(file.text ?? "").slice(1).map((row) => {
      if (row.length !== 5) {
        throw new Error("A line of the Acme file does not have five fields.");
      }

      const [payDate, gross, employeeTaxes, employerTaxes, netPay] = row;

      return {
        payDate,
        checkDate: payDate,
        grossCents: Number(gross),
        employeeTaxesCents: Number(employeeTaxes),
        employerTaxesCents: Number(employerTaxes),
        benefitsEmployerCents: 0,
        deductionsCents: 0,
        netPayCents: Number(netPay),
        totalCents: Number(netPay) + Number(employeeTaxes) + Number(employerTaxes),
        details: {
          report: "Acme Register",
          employees: 1,
          earnings: { Regular: Number(gross) },
          employeeTaxes: { Withheld: Number(employeeTaxes) },
          employerTaxes: { Employer: Number(employerTaxes) },
          deductions: {},
          employerBenefits: {},
          withdrawals: [
            { label: "net pay", cents: Number(netPay) },
            { label: "taxes", cents: Number(employeeTaxes) + Number(employerTaxes) },
          ],
          notes: [],
        },
      };
    });
  },
};

/* An Acme export file with one line for each run. */
export function acmeFile(name: string, lines: string[]): DroppedFile {
  return { name, bytes: new TextEncoder().encode(["ACME PAYROLL", ...lines].join("\n")) };
}

/* Two runs: 2031-03-14 takes 700000 cents from the bank and 2031-03-31 takes 710000. */
export const MARCH_14 = "2031-03-14,800000,150000,50000,500000";
export const MARCH_31 = "2031-03-31,800000,155000,50000,505000";
export const APRIL_15 = "2031-04-15,800000,150000,50000,500000";
