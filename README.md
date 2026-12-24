# @elements/payroll

Pay runs imported from a payroll provider, for an Elements app. A person
drops the files downloaded from the provider on one drop area. The package
reads each file, stores its pay runs, and matches each pay run to the bank
debits that paid it.

Payroll reads `.xlsx` files itself with Node's `zlib`. A provider package,
such as `@elements/payroll-adp` or `@elements/payroll-gusto`, exports a
`PayrollProvider` that recognizes that provider's files and reads the pay runs
from them. The app passes the providers to `configure`.

## Integration

### Install

```bash Terminal
elements install @elements/payroll
```

Payroll pays no employee, computes no tax and calls no provider's API: the
payroll provider runs the payroll, and this package stores the pay runs of
the files a person downloads from the provider. It reads no file without a
provider package. Install the package of each provider the same way:
`@elements/payroll-adp` for ADP and `@elements/payroll-gusto` for Gusto.

### Config Keys

No key must be set, so the app's `config.jsoc` needs no `payroll` section.
The one key, `matchWindowDays`, has a working default and is listed under
"Configuration".

### Setup

```ts setup/packages.ts
import * as payroll from "@elements/payroll";
import { provider as adp } from "@elements/payroll-adp";

payroll.configure({}, {
  providers: [adp],
  authorize: () => true,
});
```

This `authorize` lets every visitor open the page and import a file. An app
with `@elements/auth` returns `true` only for a signed-in user:
`authorize: () => auth.currentUser() !== null`.

### Routes

The package has one page, which works by itself: the drop area, the pay runs
of one year and the lists of what is not matched.

```ts index.ts
import payrollPage from "#app/pages/payroll";

app.route("/payroll", payrollPage);
```

```ts app/pages/payroll/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/payroll/pages/payroll";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/payroll/template.ehtml
import "#app/shared/styles/page.css";
import type { PayrollData } from "@elements/payroll/pages/payroll";
import { Payroll } from "@elements/payroll/pages/payroll/template";

<html lang="en" (data: PayrollData)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <Payroll {data} links={{ payRun: null }} />
  </body>
</html>
```

`payRun: null` draws every pay date as plain text. An app with a record of
its own for a pay run, such as the journal entry it posted, passes a function
that returns the link to that record for the pay run with an id, a UUID, or
null for a pay run with none.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/payroll` | Pay Runs | `calendar` |

### Hooks

`authorize` and `providers` are the two members an app must pass. A dropped
file goes to the first provider that recognizes it.

Payroll reads no bank account, so without `reportDebit` no pay run is ever
`matched`. With `@elements/bank-feeds` installed, the app reports each bank
debit of a payroll provider with `reportDebit`, and payroll matches the debit
to its pay run. A bank transaction that leaves the account has a negative amount, and
`reportDebit` takes the amount as a positive number. `externalId` is the
app's id for the bank transaction, a UUID.

```ts app/shared/payroll-debits.ts
import type { BankTransaction } from "@elements/bank-feeds";
import * as payroll from "@elements/payroll";

/** @server */
export async function reportPayrollDebit(transaction: BankTransaction): Promise<void> {
  if (transaction.amountCents < 0 && /ADP|GUSTO/i.test(transaction.description)) {
    await payroll.reportDebit({
      externalId: transaction.id,
      postedOn: transaction.postedOn,
      amountCents: -transaction.amountCents,
      description: transaction.description,
    });
  }
}
```

The app passes the function to bank-feeds:
`bankFeeds.configure({}, { onTransaction: reportPayrollDebit })`.

With `@elements/accounting-ledger` installed, the app posts a journal entry
for each pay run in `onPayRun` and replaces the entry in `onPayRunChanged`.
`app/shared/books/pay-runs.ts` of the saas scaffold has both functions.

`elements scaffold show saas` describes the saas scaffold, which uses this
package in `setup/packages.ts` and `app/pages/payroll/template.ehtml`.

## Exports

Every function below has the `@server` build tag. `importFiles`,
`recordPayRun` and `reportDebit` are async, because they await the app's
hooks.

| Function | What it does |
|---|---|
| `importFiles(files: { name, bytes }[]): Promise<ImportReport>` | Imports each file with the provider that recognizes it. A pay run already imported with the same amounts is skipped. A pay run already imported with other amounts is changed to the file's amounts and reported to `onPayRunChanged`. A file no provider recognizes, one its provider cannot read, or one whose change cannot be made is refused with the reason and none of its pay runs is stored or changed. Each file is one `db.tx()`. `bytes` is a `Uint8Array`. An `ImportReport` is `{ files, addedCount, changedCount, skippedCount, refusedCount }`, and each of `files` is a `FileReport`: `{ name, imported, reason, vendor, report, added, changed, skipped }`, the last three lists of `PayRunMatch`. |
| `recordPayRun(input: PayRunInput): Promise<{ payRun: PayRun; isNew: boolean; isChanged: boolean }>` | Stores a pay run that comes from no file, calls `onPayRun` inside the same `db.tx()` and matches the pay run to the debits already reported. |
| `reportDebit({ externalId, postedOn, amountCents, description? }): Promise<Debit>` | Records a bank debit the app says is a payroll debit and matches it to its pay run when the pay run is stored. The same `externalId` again changes nothing. |
| `unmatched(): Unmatched` | `{ debitsWithoutPayRun, payRunsWithoutDebit, amountDifferences }`: a list of `Debit`, a list of `PayRun`, and a list of `{ payRun, debits, differenceCents }`. |
| `listPayRuns(): PayRun[]` | Every pay run with its details, the newest `paidOn` first. |
| `countPayRuns(): number` | The number of stored pay runs. |
| `payRunYears(): number[]` | The calendar years that have a pay run, the newest first. |
| `payRunYear(year): PayRunYear` | The pay runs paid in one year as `PayRunSummary` rows, the newest first, with the year's sums. |
| `findPayRun(id): PayRun` | The pay run with an id. |
| `matchOf(payRunId): PayRunMatch` | A pay run with the bank debits matched to it: `{ payRun, matched, debits }`. |
| `debitsOf(payRunId): Debit[]` | The bank debits matched to a pay run. |
| `findDebit(id): Debit`, `findDebitByExternalId(externalId): Debit` | The bank debit with payroll's own id, and the one with the id the app gave it in `reportDebit`. |
| `payrollData(report?, year?): PayrollData` | The data of the payroll page, with no `authorize` call. |
| `fileWords(file: FileReport): string`, `debitWords(match: PayRunMatch): string` | The words the import report writes for a file and for a pay run's bank debits. |
| `readWorkbook(bytes): Workbook`, `writeWorkbook(sheets): Uint8Array` | Reads an `.xlsx` file into sheets of typed cells, and writes sheets to the bytes of an `.xlsx` file. |
| `readCsv(text): string[][]` | Reads CSV text into rows of fields. |
| `sheetNamed`, `cellText`, `cellNumber`, `cellCents`, `cellDay`, `serialToDay`, `dayToSerial` | Helpers for a provider that reads cells. `cellNumber` and `cellCents` read `"(1,234.56)"` as a negative amount and throw an `Error` that names the text when a cell holds text that is not an amount. |
| `new SheetTable(sheet, title, headerRow?)`, `SheetTable.find(sheet, title, headings)` | A sheet read by its column headings: `rows`, `has(heading)`, `cell`, `text`, `day` and `cents(row, heading)`. `cents` throws an `Error` that names the row, the column and the text when the text is not an amount. |

A provider package exports one `PayrollProvider`:

```ts
interface PayrollProvider {
  vendor: string;                          // "adp", "gusto"
  recognizes(file: PayrollFile): boolean;
  read(file: PayrollFile): PayrollReport;  // throws an Error with the reason
}

interface PayrollReport {
  report: string;          // the report the file is, as the vendor names it
  payRuns: PayRunInput[];
}

interface PayrollFile {
  name: string;
  bytes: Uint8Array;
  workbook?: Workbook;  // set when the file is an .xlsx
  text?: string;        // set when it is not, for a .csv
}
```

A `PayRunInput` with every required member, as a provider returns it and as
`recordPayRun` takes it. `vendorId`, `label`, `periodStartsOn` and
`periodEndsOn` can be added. A day is text such as `"2026-12-15"`, each map
of `details` has a line's name with its amount in cents, and the
`withdrawals` add up to `totalCents`.

```ts app/shared/pay-run.ts
import * as payroll from "@elements/payroll";

/** @server */
export async function recordDecemberPayRun(): Promise<void> {
  await payroll.recordPayRun({
    vendor: "manual",
    paidOn: "2026-12-15",
    grossCents: 1000000,
    employeeTaxesCents: 200000,
    employerTaxesCents: 76500,
    benefitsEmployerCents: 0,
    deductionsCents: 50000,
    netPayCents: 750000,
    totalCents: 1076500,
    details: {
      employees: 2,
      earnings: { Salary: 1000000 },
      employeeTaxes: { "Federal Income Tax": 200000 },
      employerTaxes: { "Social Security": 76500 },
      deductions: { "Health Insurance": 50000 },
      employerBenefits: {},
      withdrawals: [
        { kind: payroll.WithdrawalKind.NetPay, amountCents: 750000 },
        { kind: payroll.WithdrawalKind.TaxesAndDeductions, amountCents: 326500 },
      ],
      notes: [],
    },
  });
}
```

- A `PayRun` is a `PayRunInput` with `id`, `fileId`, `matchedAt` and
  `status`, and null for each optional member that was left out. A `Debit`
  is `{ id, externalId, postedOn, amountCents, description, payRunId }`.
- A change to a stored pay run is refused, and the file with it, in three
  cases: the stored pay run is matched to bank debits and the file gives it
  a different `totalCents`, the app passed `onPayRun` and no
  `onPayRunChanged`, or the file gives one pay run two sets of amounts.
- A bank debit matches a pay run when its amount equals the pay run's
  `totalCents` and it posted within `matchWindowDays` of `paidOn`. Several
  debits match one pay run when they add up to its `totalCents` within the
  same window. The debit and the pay run can arrive in either order.
- A pay run with a negative `totalCents` is a reversal. It matches one
  reported debit with the same negative `amountCents`.

## Hooks

| Hook | Type | Called |
|---|---|---|
| `providers` | `PayrollProvider[]` | Not a function: the list of provider readers. |
| `authorize` | `(action: PayrollAction) => boolean \| Promise<boolean>` | First, by the page's `load` and by the `@rpc` function. Only `true` allows the action. With no hook both throw `ForbiddenError`. |
| `onPayRun` | `(payRun: PayRun) => void \| Promise<void>` | Once for each pay run ever stored, by `importFiles` or by `recordPayRun`, inside the `db.tx()` that inserts the pay run. A throw rolls back the pay run. For an imported file it also rolls back the file's row and every other pay run of the file, and the file is reported as refused with the error's message. |
| `onPayRunChanged` | `(payRun: PayRun, previous: PayRun) => void \| Promise<void>` | When a file, or `recordPayRun`, gives a stored pay run other amounts, such as a corrected export. Payroll changes the stored row and keeps its `id`. The hook is called inside the `db.tx()` that changes the row, and a throw undoes the change. With `onPayRun` and no `onPayRunChanged`, payroll refuses a file that changes a stored pay run. |
| `onMatched` | `(payRun: PayRun, debit: Debit) => void \| Promise<void>` | When a pay run is matched, once for each bank debit of the match, inside the `db.tx()` that records the match. |

An app that keeps books posts this journal entry in `onPayRun`: debit wages
(`grossCents`), employer taxes (`employerTaxesCents`) and employer benefits
(`benefitsEmployerCents`), credit a clearing account for `totalCents`, and
credit a liability for the difference.

## Pages

| Page folder | Tag | Data type | Links type and members |
|---|---|---|---|
| `pages/payroll` | `<Payroll>` | `PayrollData` | `PayrollLinks`: `payRun: ((id: string) => string \| null) \| null` |

- The page shows the pay runs of one year. When more than one year has a pay
  run, a select of the years is over the table, and choosing a year requests
  the same page with `?year=2031`.
- `PayrollData` is
  `{ title, report?, years: number[], year: PayRunYear | null, unmatched }`.
- An app can import the four templates the page is built from:
  `PayrollDrop` (`templates/payroll-drop`), `ImportReportList`
  (`templates/import-report`), `PayRunTable` (`templates/pay-run-table`) and
  `UnmatchedLists` (`templates/unmatched-lists`). `PayRunTable` takes the
  value of `links.payRun` as its required `link` attribute.
- `PayrollDrop` takes `.xlsx` and `.csv` files, several at once, and calls
  the `importDropped(files, year?)` `@rpc` function as soon as files are
  dropped. The files travel in the rpc message, which `server.maxUpload` in
  the app's `config.jsoc` limits to 25 MB by default.

## Configuration

`configure(opts?: PayrollOptions, hooks?: PayrollHooks): void`.

| Option | Type | Default | Meaning |
|---|---|---|---|
| `matchWindowDays` | `number` | `5` | A bank debit matches a pay run when it posted within this many days of the day the pay run was paid, before or after. |

## Permissions

| `PayrollAction` | Allows | Functions that pass it |
|---|---|---|
| `Read` | Open the payroll page and read the pay runs and the unmatched lists. | `load` of the payroll page |
| `Import` | Import dropped payroll files, which stores their pay runs. | `importDropped`, the `@rpc` function `PayrollDrop` calls |

## Tables

All six tables are in the `payroll` schema. Money is stored in cents, as
`bigint`. Each table also has `id`, `createdAt` and `updatedAt`.

| Table | A row is |
|---|---|
| `payroll.files` | One imported file: `name`, `sha256` (unique), `vendor`, `report`. |
| `payroll.payRuns` | One pay run: `fileId` (the file it was read from, or null), `vendor`, `vendorId`, `label`, `paidOn`, `periodStartsOn`, `periodEndsOn`, `employees`, `grossCents`, `employeeTaxesCents`, `employerTaxesCents`, `benefitsEmployerCents`, `deductionsCents`, `netPayCents`, `totalCents`, `matchedAt`, `status`. |
| `payroll.payRunLines` | One earning, tax, deduction or benefit line of a pay run: `payRunId`, `category`, `name`, `amountCents`. Unique on `(payRunId, category, name)`. |
| `payroll.payRunWithdrawals` | One amount the vendor takes from the bank for a pay run: `payRunId`, `kind`, `amountCents`. Unique on `(payRunId, kind)`. |
| `payroll.payRunNotes` | One sentence about what the vendor's file does not say: `payRunId`, `position`, `note`. Unique on `(payRunId, position)`. |
| `payroll.debits` | One bank debit the app reported: `externalId` (the app's id for the bank transaction, a uuid, unique), `postedOn`, `amountCents`, `description`, `payRunId` (the pay run it paid, or null). |

- The seven totals of a pay run are stored as the vendor's file gives them.
  `totalCents` is what the vendor takes from the bank for the pay run.
- `payRuns.status` is a generated column: `none` when `totalCents` is 0,
  `matched` when `matchedAt` is set, and `waiting` otherwise.
- A pay run with a `vendorId` is unique on `(vendor, vendorId)`. A pay run
  with no `vendorId` is unique on `(vendor, paidOn, label)`, and two null
  `label` values count as equal. `label` holds the words a vendor that gives
  a pay run no id writes after the pay day to tell apart two pay runs of one
  day, such as "Bonus".
- Deleting a pay run deletes its lines, withdrawals and notes. Postgres
  refuses to delete a file that a pay run was read from, and a pay run that a
  debit is matched to.
- The withdrawals of a pay run add up to its `totalCents`. A constraint
  trigger checks the sum when the transaction commits.
- A file with the same bytes as a file already imported is the same row of
  `payroll.files`, whatever its name.

## Enums

Exported from `@elements/payroll` and `@elements/payroll/models`. The value of
each member is the Postgres label.

| Postgres type | TypeScript | Members |
|---|---|---|
| `payroll.payRunStatus` | `PayRunStatus` | `Waiting = "waiting"`, `Matched = "matched"`, `None = "none"` |
| `payroll.lineCategory` | `LineCategory` | `Earning = "earning"`, `EmployeeTax = "employeeTax"`, `EmployerTax = "employerTax"`, `Deduction = "deduction"`, `EmployerBenefit = "employerBenefit"` |
| `payroll.withdrawalKind` | `WithdrawalKind` | `NetPay = "netPay"`, `Taxes = "taxes"`, `TaxesAndDeductions = "taxesAndDeductions"` |

`vendor` is text, because each provider package names its own vendor.
