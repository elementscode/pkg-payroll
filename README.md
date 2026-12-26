![The pay runs page: a drop zone for payroll files, and each pay run's provider, gross pay, taxes, net pay and the bank debit it was matched to.](.github/payroll.png)

# @elements/payroll

Pay runs imported from the files a person downloads from a payroll provider
and drops on one drop area. The package stores each file's pay runs and
matches each pay run to the bank debits that paid it. The payroll provider
pays the employees and computes the taxes, and this package records what the
provider's file says. A provider package reads each file:
`@elements/payroll-adp` for ADP, `@elements/payroll-gusto` for Gusto.

Install [Elements](https://elements.dev), then add this package to your app:

```bash Terminal
elements install @elements/payroll
```

Or tell your agent to add `@elements/payroll` to your app.

## Integration

### Install

```bash Terminal
elements install @elements/payroll
```

Install the package of each provider the same way.

### Config Keys

No key must be set. Configuration has the one key, which has a default.

### Setup

```ts setup/packages.ts
import * as auth from "@elements/auth";
import * as payroll from "@elements/payroll";
import { PayrollAction } from "@elements/payroll/models";
import { provider as adp } from "@elements/payroll-adp";

payroll.configure({}, {
  providers: [adp],
  authorize: (action) => {
    switch (action) {
      case PayrollAction.Read:
      case PayrollAction.Import:
        auth.requireRoles(["finance"]);

        return true;

      default:
        return false;
    }
  },
});
```

`providers` and `authorize` are required. A dropped file goes to the first
provider that recognizes it. This `authorize` needs `@elements/auth`. It
allows each action to a signed-in user who holds the `finance` role, and
`auth.requireRoles` reads the user's roles from the database on every call.

### Routes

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
import "./style.css";
import type { PayrollData } from "@elements/payroll/pages/payroll";
import { Payroll } from "@elements/payroll/pages/payroll/template";

<html lang="en" (data: PayrollData)>
  <head><title>{data.title}</title></head>
  <body>
    <Payroll {data} links={{ payRun: null }} />
  </body>
</html>
```

```css app/pages/payroll/style.css
@import "#app/shared/styles/page.css";
```

`payRun: null` draws every pay date as plain text. An app with a record of
its own for a pay run, such as a journal entry, passes a function that
returns the link for the pay run with an id, or null.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/payroll` | Pay Runs | `calendar` |

### Hooks

Payroll reads no bank account, so without `reportDebit` no pay run is ever
`matched`. With `@elements/bank-feeds` installed, the app reports each bank
debit of a payroll provider. A bank transaction that leaves the account has
a negative amount, and `reportDebit` takes the amount as a positive number.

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

The optional hooks are `onPayRun`, `onPayRunChanged` and `onMatched`: see
Hooks. `elements scaffold show saas` describes an app with
`@elements/payroll` that posts each pay run to `@elements/accounting-ledger`
in `app/shared/books/pay-runs.ts`.

## Exports

Each function has the `@server` build tag. `importFiles`, `recordPayRun` and
`reportDebit` are async and must be awaited, because they await the app's
hooks.

| Function | Result | Access |
|---|---|---|
| `importFiles(files: { name, bytes }[]): Promise<ImportReport>` | Imports each file with the provider that recognizes it, each file in one `db.tx()`. `bytes` is a `Uint8Array`. A pay run already imported with the same amounts is skipped, and one with other amounts is changed and reported to `onPayRunChanged`. A refused file stores and changes nothing. An `ImportReport` is `{ files, addedCount, changedCount, skippedCount, refusedCount }`, and each of `files` is `{ name, imported, reason, vendor, report, added, changed, skipped }`. | the caller authorizes |
| `recordPayRun(input: PayRunInput): Promise<{ payRun, isNew, isChanged }>` | Stores a pay run that comes from no file, calls `onPayRun` in the same `db.tx()` and matches the pay run to the debits already reported. | the caller authorizes |
| `reportDebit({ externalId, postedOn, amountCents, description? }): Promise<Debit>` | Records a bank debit and matches it to its pay run when the pay run is stored. `externalId` is the app's id for the bank transaction, a UUID. The same `externalId` again changes nothing. | the caller authorizes |
| `unmatched(): Unmatched` | `{ debitsWithoutPayRun, payRunsWithoutDebit, amountDifferences }`, the last a list of `{ payRun, debits, differenceCents }`. | the caller authorizes |
| `listPayRuns(): PayRun[]` | Every pay run with its details, the newest `paidOn` first. | the caller authorizes |
| `countPayRuns(): number` | The number of stored pay runs. | the caller authorizes |
| `payRunYears(): number[]` | The calendar years that have a pay run, the newest first. | the caller authorizes |
| `payRunYear(year): PayRunYear` | The pay runs paid in one year as `PayRunSummary` rows, with the year's sums. | the caller authorizes |
| `findPayRun(id): PayRun` | The pay run with an id. | the caller authorizes |
| `matchOf(payRunId): PayRunMatch` | `{ payRun, matched, debits }`. | the caller authorizes |
| `debitsOf(payRunId): Debit[]` | The bank debits matched to a pay run. | the caller authorizes |
| `findDebit(id): Debit`, `findDebitByExternalId(externalId): Debit` | The bank debit with payroll's id, or with the app's id. | the caller authorizes |
| `payrollData(report?, year?): PayrollData` | The data of the payroll page. | the caller authorizes |
| `fileWords(file)`, `debitWords(match)` | The text the import report writes for a file and for a pay run's bank debits. | reads no data |
| `readWorkbook(bytes): Workbook`, `writeWorkbook(sheets): Uint8Array`, `readCsv(text): string[][]` | Read and write an `.xlsx` file, and read CSV text. A `Workbook` is `{ sheets }` and a sheet is `{ name, rows }`: `rows[0]` is row 1 and a row's `[0]` is column A. A row or a cell the file leaves out is `undefined` at its place, so a loop visits the rows a sheet has with `rows.forEach`. | reads no data |
| `sheetNamed`, `cellText`, `cellNumber`, `cellCents`, `cellDay`, `serialToDay`, `dayToSerial`, `SheetTable` | Helpers for a provider that reads cells. `cellCents` reads an amount written with a `.` before the cents: `1,234.56`, `1234.5`, `$12`, and `-12.34` or `(1,234.56)` for a negative amount. A comma stands between groups of three digits and an empty cell is 0. It throws on any other text, such as `1.234,56`, and on a number cell that holds a part of a cent. | reads no data |

A provider package exports one `PayrollProvider`:
`{ vendor: string, recognizes(file: PayrollFile): boolean, read(file: PayrollFile): PayrollReport }`.
A `PayrollFile` is `{ name, bytes, workbook?, text? }` and a `PayrollReport`
is `{ report: string, payRuns: PayRunInput[] }`. `read` throws a
`ValidationError` with the reason.

A `PayRunInput` with every required member. `vendorId`, `label`,
`periodStartsOn` and `periodEndsOn` can be added. Each map of `details` has
a line's name with its amount in cents, and the `withdrawals` add up to
`totalCents`.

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
  `status`. A `Debit` is
  `{ id, externalId, postedOn, amountCents, description, payRunId }`.
- A file that changes a stored pay run is refused in three cases: the pay
  run is matched to bank debits and the file gives a different `totalCents`,
  the app passed `onPayRun` and no `onPayRunChanged`, or the file gives one
  pay run two sets of amounts.
- A bank debit matches a pay run when its amount equals `totalCents` and it
  posted within `matchWindowDays` of `paidOn`. Several debits match one pay
  run when they add up to `totalCents`: the smallest such set of the
  unmatched debits in that window. When finding the set takes more than
  500,000 steps, which more than 17 unmatched debits in the window can, the
  pay run matches one debit of exactly each amount in its `withdrawals`. The
  debit and the pay run can arrive in either order.
- A pay run with a negative `totalCents` is a reversal. It matches one debit
  with the same negative `amountCents`.

## Hooks

The package awaits each hook, in the `db.tx()` of the write it reports, so a
throw undoes the write. A `ValidationError` thrown during an import refuses
the file with its message, which the person who dropped the file reads. Any
other error ends the import and is thrown on, and no word of it is shown.

| Hook | Type | Called |
|---|---|---|
| `providers` | `PayrollProvider[]` | Not a function: the list of provider readers. |
| `authorize` | `(action: PayrollAction) => boolean \| Promise<boolean>` | By the page's `load` and by the `@rpc` function. Only `true` allows the action. With no hook both throw `ForbiddenError`. With nobody signed in both throw `AuthError` (401) and the hook is not called. |
| `onPayRun` | `(payRun: PayRun) => void \| Promise<void>` | Once for each pay run ever stored. |
| `onPayRunChanged` | `(payRun: PayRun, previous: PayRun) => void \| Promise<void>` | When a file, or `recordPayRun`, gives a stored pay run other amounts. The row keeps its `id`. |
| `onMatched` | `(payRun: PayRun, debit: Debit) => void \| Promise<void>` | When a pay run is matched, once for each bank debit of the match. |

An app that keeps books posts this journal entry in `onPayRun`: debit wages
(`grossCents`), employer taxes (`employerTaxesCents`) and employer benefits
(`benefitsEmployerCents`), credit a clearing account for `totalCents`, and
credit a liability for the difference. It replaces the entry in
`onPayRunChanged`.

## Pages

| Import | Tag | Data | `links` |
|---|---|---|---|
| `@elements/payroll/pages/payroll` | `<Payroll>` | `PayrollData` | `payRun: ((id: string) => string \| null) \| null` |

- The page shows the pay runs of one year and reads the `year` query.
- `@elements/payroll/templates/<name>` exports the parts of the page:
  `PayrollDrop` (`payroll-drop`), `ImportReportList` (`import-report`),
  `PayRunTable` (`pay-run-table`) and `UnmatchedLists` (`unmatched-lists`).
  `PayRunTable` takes the value of `links.payRun` as its required `link`
  attribute.
- `PayrollDrop` takes `.xlsx` and `.csv` files and calls the `@rpc` function
  `importDropped(files, year?)`. `server.maxUpload` in `config.jsoc` limits
  the files of one drop, 25 MB by default. One file is at most 5 MB. The
  parts of an `.xlsx` file unzip to at most 50 MB, and its sheets hold at
  most 5,000,000 rows and cells.

## Configuration

`configure(opts?: PayrollOptions, hooks?: PayrollHooks): void`.

| Option | Type | Default | Meaning |
|---|---|---|---|
| `matchWindowDays` | `number` | `5` | A bank debit matches a pay run when it posted within this many days of `paidOn`, before or after. |

## Permissions

| `PayrollAction` | Asked by |
|---|---|
| `Read` | `load` of the payroll page, and `importDropped` with `Import`, because it returns the page's data |
| `Import` | `importDropped` |

## Tables

Schema `payroll`. Money is cents in a `bigint`. Each table also has `id`,
`createdAt` and `updatedAt`.

| Table | Columns |
|---|---|
| `payroll.files` | `name` (the file's name as text, at most 255 characters, with control characters and the path separators `/` and `\` left out), `sha256` (unique, so the same bytes are one row under any name), `vendor`, `report` |
| `payroll.payRuns` | `fileId` (or null), `vendor`, `vendorId`, `label`, `paidOn`, `periodStartsOn`, `periodEndsOn`, `employees`, `grossCents`, `employeeTaxesCents`, `employerTaxesCents`, `benefitsEmployerCents`, `deductionsCents`, `netPayCents`, `totalCents` (what the vendor takes from the bank), `matchedAt`, `status` |
| `payroll.payRunLines` | `payRunId`, `category`, `name`, `amountCents`. Unique on `(payRunId, category, name)`. |
| `payroll.payRunWithdrawals` | `payRunId`, `kind`, `amountCents`. Unique on `(payRunId, kind)`. The withdrawals of a pay run add up to its `totalCents`, checked at commit. |
| `payroll.payRunNotes` | `payRunId`, `position`, `note`. Unique on `(payRunId, position)`. |
| `payroll.debits` | `externalId` (uuid, unique), `postedOn`, `amountCents`, `description`, `payRunId` (the pay run it paid, or null) |

- `payRuns.status` is generated: `none` when `totalCents` is 0, `matched`
  when `matchedAt` is set, and `waiting` otherwise.
- A pay run is unique on `(vendor, vendorId)`, or with no `vendorId` on
  `(vendor, paidOn, label)`. `label` tells apart two pay runs of one day,
  such as "Bonus".
- Deleting a pay run deletes its lines, withdrawals and notes. A file that a
  pay run was read from, and a pay run that a debit is matched to, cannot be
  deleted.

## Values

The value of each member is the value the column holds. `vendor` takes any
text, because each provider package names its own vendor.

| Column | TypeScript enum | Values |
|---|---|---|
| `payRuns.status` | `PayRunStatus` | `waiting`, `matched`, `none` |
| `payRunLines.category` | `LineCategory` | `earning`, `employeeTax`, `employerTax`, `deduction`, `employerBenefit` |
| `payRunWithdrawals.kind` | `WithdrawalKind` | `netPay`, `taxes`, `taxesAndDeductions` |
