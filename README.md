# @elements/payroll

Payroll for an Elements app. A person drops the files downloaded from a
payroll provider on one drop area. Payroll reads each file, stores its pay
runs, and matches each pay run to the bank debits that paid it.

Payroll reads `.xlsx` files itself with Node's `zlib`. A provider package,
such as `@elements/payroll-adp` or `@elements/payroll-gusto`, exports a
`PayrollProvider` that recognizes that provider's files and reads the pay runs
from them. The app passes the providers to `configure`.

## Integration

Each block below is copied from the `saas` scaffold, where the build
type checks it, unless the text above the block names another file.

### Install

```bash Terminal
elements install @elements/payroll
elements install @elements/payroll-adp
elements install @elements/payroll-gusto
```

Payroll reads no file without a provider package. Install the package of
each payroll provider the company downloads files from.

### Config Keys

```jsoc config.jsoc
payroll: {
  matchWindowDays: 5,
},
```

A bank debit matches a pay run when it posted within `matchWindowDays` days
of the day the pay run was paid. The key works in development with no value:
`matchWindowDays` is 5 when the key is left out, and it needs no other value
in production. No key holds a path: the app's `index.ts` decides where the
page is. The package uses no key of an outside service, because it reads
files a person downloads.

### Setup

The `configure` call goes in the app's `setup/packages.ts`, which the web
server, the job worker and the tests all run.

```ts setup/packages.ts
import config from "#config";
import * as payroll from "@elements/payroll";
import { provider as adp } from "@elements/payroll-adp";
import { provider as gusto } from "@elements/payroll-gusto";
import { postPayRun, repostPayRun } from "#app/shared/books/pay-runs";
import { authorizePayroll } from "#app/shared/guard";

payroll.configure(config.payroll, {
  providers: [adp, gusto],
  authorize: authorizePayroll,
  onPayRun: postPayRun,
  onPayRunChanged: (run) => repostPayRun(run),
});
```

### Routes

The package has one page and no router. The app routes the page in
`index.ts`, at a path of its own choice.

```ts index.ts
import payrollPage from "#app/pages/payroll";

app.route("/b/payroll", payrollPage);
```

The route is a wrapper page of the app: a folder with two files. `index.ts`
calls the package's `load(req, res)`, here with the title the app's menu
gives the page, and `template.ehtml` holds `<html>`, the app's layout and
the package's template. The template takes `data` and `links`. `links` has
one member, `payRun`: a function that returns the app's own link for the pay
run with an id, or null. The pay date of a pay run with a link is that link.
Here the link is the journal entry the app posted for the pay run, so the
route also passes `entries`, the id of that journal entry for each pay run
by the pay run's id. `payRunEntryIds`, `shellFor`, `Shell`, `SiteLayout`,
the favicon and `style.css` are the app's own files.

```ts app/pages/payroll/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/payroll/pages/payroll";
import { payRunEntryIds } from "#app/shared/books/pay-runs";
import { shellFor } from "#app/shared/shell";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    shell: shellFor(req),
    // The page's title and heading are the name the sidebar gives the page.
    data: { ...load(req, res), title: "Pay Runs" },
    entries: payRunEntryIds(),
  });
}
```

```ehtml app/pages/payroll/template.ehtml
import "./style.css";
import favicon from "#app/shared/assets/favicons/favicon.svg";
import type { PayrollData } from "@elements/payroll/pages/payroll";
import { Payroll } from "@elements/payroll/pages/payroll/template";
import { Shell } from "#app/shared/site";
import { SiteLayout } from "#app/shared/templates/site-layout";

<html lang="en" class="page-payroll" (
  shell: Shell = { sidebarOpen: true, userName: "" },
  data: PayrollData,
  entries: Record<string, string>,
)>
  <head>
    <title>{data.title}</title>
    <meta name="description" content="Drop a file from ADP or Gusto. Each pay run becomes a journal entry and is matched to its bank debit.">
    <link rel="icon" type="image/svg+xml" href={favicon} />
  </head>
  <body>
    <SiteLayout {shell} active="payroll">
      <Payroll
        {data}
        links={{
          payRun: (id: string) => (entries[id] ? `/b/books/journal/${entries[id]}` : null),
        }}
      />
    </SiteLayout>
  </body>
</html>
```

`links` is required, so a wrapper page that leaves it out does not compile.
An app with no record of its own for a pay run passes
`links={{ payRun: () => null }}`, and every pay date is plain text. The year
select is a query on the page the browser is on (`?year=2031`), so it needs
no path.

### Menu

The page has one menu entry, in the list of the app's menu file,
`app/shared/templates/site-layout/index.ehtml`.

```ts app/shared/templates/site-layout/index.ehtml
{ page: "payroll", label: "Pay Runs", href: "/b/payroll", icon: "calendar" },
```

### Hooks

`providers` connects payroll to the provider packages. Each provider package
exports a `provider`, and a dropped file goes to the first provider that
recognizes it.

`onPayRun` and `onPayRunChanged` connect payroll to
`@elements/accounting-ledger`. Payroll calls each hook inside the database
transaction that stores or changes the pay run, so the journal entry commits
with the pay run. An app that passes `onPayRun` passes `onPayRunChanged`
too. The two functions below are from `app/shared/books/pay-runs.ts` of the
`saas` scaffold. `payRunPosting` is the app's function that returns the journal
entry of a pay run, or null for a pay run with every amount zero, and
`rememberEntry` saves the id of the pay run's journal entry in the app's
`payRunEntries` table.

```ts app/shared/books/pay-runs.ts
import { db } from "@elements/app";
import * as ledger from "@elements/accounting-ledger";
import { payRunPosting } from "./postings";
import type { PayRunAmounts } from "./postings";

/** @server */
export function postPayRun(run: PayRunAmounts): void {
  const posting = payRunPosting(run);

  if (posting) {
    rememberEntry(run.id, ledger.post(posting));
  }
}

/** @server */
export function repostPayRun(run: PayRunAmounts): void {
  const held = db.query<{ transactionId: string }>`
    select transactionId
    from payRunEntries
    where payRunId = ${run.id}
  `.first();

  if (held) {
    ledger.reverse(held.transactionId);
  }

  const posting = payRunPosting(run);

  if (posting) {
    rememberEntry(run.id, ledger.post({ ...posting, sourceId: `${run.id}:${crypto.randomUUID()}` }));

    return;
  }

  db.query`
    delete from payRunEntries
    where payRunId = ${run.id}
  `;
}
```

`PayRunAmounts` is the app's type for the fields of a `PayRun` the journal
entry needs:

```ts app/shared/books/postings.ts
export interface PayRunAmounts {
  id: string;
  vendor: string;
  paidOn: string;
  grossCents: number;
  employerTaxesCents: number;
  benefitsEmployerCents: number;

  /** What the provider takes from the bank for this pay run. */
  totalCents: number;
}
```

`reportDebit` connects payroll to `@elements/bank-feeds`. It is a function
the app calls, not a hook: the app's `onTransaction` hook of bank-feeds
reports each bank debit of a payroll provider, and payroll matches the debit
to its pay run. The lines below are from `importBankTransaction` in
`app/shared/books/bank.ts` of the `saas` scaffold, an `async` function.
`isPayrollDebit` is the app's function that reads a bank transaction's
description. A bank transaction that leaves the account has a negative
amount, and `reportDebit` takes the amount as a positive number.

```ts app/shared/books/bank.ts
if (transaction.amountCents < 0 && isPayrollDebit(transaction.description)) {
  await payroll.reportDebit({
    externalId: transaction.id,
    postedOn: transaction.postedOn,
    amountCents: -transaction.amountCents,
    description: transaction.description,
  });
}
```

`onMatched` reports each bank debit that is matched to a pay run. No
scaffold passes it. The call below is the one payroll's own test in
`src/test.ts` compiles, where `acme` is the test's provider: it keeps the
pay day of the pay run and the app's id for the bank transaction.

```ts
import { configure } from "@elements/payroll";
import type { Debit, PayRun } from "@elements/payroll";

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
```

`authorize` connects payroll to the package that signs people in. Payroll
passes the hook a `PayrollAction` and allows the action only when the hook
returns `true`. The `saas` scaffold keeps one row for each action in
`app/shared/guard.ts`, and `@elements/auth` checks the signed-in user's
roles. `FINANCE` is the app's list of role names, `["employee", "finance"]`.

```ts app/shared/guard.ts
import * as auth from "@elements/auth";
import { PayrollAction } from "@elements/payroll/models";
import { FINANCE } from "./access";

const PAYROLL: Record<PayrollAction, string[]> = {
  [PayrollAction.Read]: FINANCE,
  [PayrollAction.Import]: FINANCE,
};

/** @server */
export function authorizePayroll(action: PayrollAction): boolean {
  auth.requireRoles(PAYROLL[action]);

  return true;
}
```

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

The seven totals of a pay run are what the vendor's file states, and are
stored as the file gives them. `totalCents` is what the vendor takes from the
bank for the pay run.

`payRuns.status` is a generated column: `none` when `totalCents` is 0,
`matched` when `matchedAt` is set, and `waiting` otherwise. No statement
writes it.

A pay run is stored once, whatever its amounts are. A pay run with a
`vendorId` is unique on `(vendor, vendorId)`. A pay run with no `vendorId` is
unique on `(vendor, paidOn, label)`, and two null `label` values count as
equal. `label` holds the words a vendor that gives a pay run no id writes
after the pay day in its file to tell apart two pay runs of one day, such as
"Bonus".

Deleting a pay run deletes its lines, withdrawals and notes. Postgres refuses
to delete a file that a pay run was read from, and a pay run that a debit is
matched to.

The withdrawals of a pay run add up to its `totalCents`. A constraint trigger
checks the sum when the transaction commits.

## Enums

Each enum is a Postgres type in the `payroll` schema and a TypeScript `enum`
exported from `@elements/payroll` and `@elements/payroll/models`. The value of
each member is the Postgres label.

| Postgres type | TypeScript | Members |
|---|---|---|
| `payroll.payRunStatus` | `PayRunStatus` | `Waiting = "waiting"`, `Matched = "matched"`, `None = "none"` |
| `payroll.lineCategory` | `LineCategory` | `Earning = "earning"`, `EmployeeTax = "employeeTax"`, `EmployerTax = "employerTax"`, `Deduction = "deduction"`, `EmployerBenefit = "employerBenefit"` |
| `payroll.withdrawalKind` | `WithdrawalKind` | `NetPay = "netPay"`, `Taxes = "taxes"`, `TaxesAndDeductions = "taxesAndDeductions"` |

`vendor` is text, because each provider package names its own vendor.

## Configuration

"Integration" above has the `configure` call as an app writes it. The types
of the call are below.

```ts
configure(opts?: PayrollOptions, hooks?: PayrollHooks): void

interface PayrollOptions {
  matchWindowDays?: number;  // default 5
}

interface PayrollHooks {
  providers?: PayrollProvider[];
  onPayRun?: (payRun: PayRun) => void | Promise<void>;
  onPayRunChanged?: (payRun: PayRun, previous: PayRun) => void | Promise<void>;
  onMatched?: (payRun: PayRun, debit: Debit) => void | Promise<void>;
  authorize?: (action: PayrollAction) => boolean | Promise<boolean>;
}
```

## Hooks

`providers` is in the hooks and not in the options, because a provider is a
value with functions and the options are plain values from `config.jsoc`.

- `onPayRun` is called once for each pay run ever stored, by `importFiles` or
  by `recordPayRun`, inside the `db.tx()` that inserts the pay run. An app
  that keeps books posts the journal entry there: debit wages
  (`grossCents`), employer taxes (`employerTaxesCents`) and employer
  benefits (`benefitsEmployerCents`), credit a clearing account for
  `totalCents`, and credit a liability for the rest, which is `grossCents +
  employerTaxesCents + benefitsEmployerCents - totalCents`. A throw
  rolls back the pay run. For an imported file it also rolls back the file's
  row and every other pay run of the file, and the file is reported as
  refused with the error's message.
- `onPayRunChanged` is called when a file, or `recordPayRun`, gives a pay run
  that is already stored other amounts, such as a corrected export. Payroll
  changes the stored row to the new amounts and keeps its `id`, so one pay
  run is never two rows. `payRun` is the pay run as it is stored now and
  `previous` is the pay run as it was. The hook is called inside the
  `db.tx()` that changes the row. The app replaces the journal entry it
  posted in `onPayRun` there: it reverses the entry of `previous` and posts
  the entry of `payRun`. A throw undoes the change, and the file is reported
  as refused with the error's message. An app that passes `onPayRun` passes
  `onPayRunChanged` too. With `onPayRun` and no `onPayRunChanged`, payroll
  refuses a file that changes a stored pay run, because the app could not
  correct what it recorded.
- `onMatched` is called when a pay run is matched, once for each bank debit of
  the match, inside the `db.tx()` that records the match.
- `authorize` is given a `PayrollAction` and must return `true` to allow the
  current session to take it. A hook that returns nothing, `false` or any
  other value refuses, and so does a hook that throws. The page function and
  the `@rpc` function call `authorize` first. With no `authorize` passed,
  they throw a `ForbiddenError`.

## Permissions

`PayrollAction` is an enum exported from `@elements/payroll` and from
`@elements/payroll/models`. Each function below calls the `authorize` hook
with its action as its first statement.

| Action | Allows | Functions that pass it |
|---|---|---|
| `PayrollAction.Read` | Open the payroll page and read the pay runs and the unmatched lists. | `load` of the payroll page |
| `PayrollAction.Import` | Import dropped payroll files, which stores their pay runs. | `importDropped`, the `@rpc` function `PayrollDrop` calls |

## Providers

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

## Types

```ts
interface PayRun {
  id: string;
  fileId: string | null;         // the imported file, or null for recordPayRun
  vendor: string;                // "adp", "gusto"
  vendorId: string | null;       // the vendor's own id for the run, or null
  label: string | null;          // words that tell apart two runs of one day, or null
  paidOn: string;                // "2026-12-15"
  periodStartsOn: string | null;
  periodEndsOn: string | null;
  grossCents: number;
  employeeTaxesCents: number;
  employerTaxesCents: number;
  benefitsEmployerCents: number;
  deductionsCents: number;
  netPayCents: number;
  totalCents: number;            // what the vendor takes from the bank
  details: PayRunDetails;
  matchedAt: Date | null;
  status: PayRunStatus;
}

interface PayRunDetails {
  employees: number;
  earnings: Record<string, number>;
  employeeTaxes: Record<string, number>;
  employerTaxes: Record<string, number>;
  deductions: Record<string, number>;
  employerBenefits: Record<string, number>;
  withdrawals: { kind: WithdrawalKind; amountCents: number }[];
  notes: string[];
}
```

`details` is read from the pay run's rows in `payroll.payRunLines`,
`payroll.payRunWithdrawals` and `payroll.payRunNotes`. Each map is a line's
name from the vendor's file with its amount in cents. `withdrawals` lists the
amounts the vendor takes from the bank as separate debits, and they add up to
`totalCents`.

`PayRunInput` is what a provider returns for each pay run and what
`recordPayRun` takes. It has the fields of `PayRun` without `id`, `fileId`,
`matchedAt` and `status`. `vendorId`, `label`, `periodStartsOn` and
`periodEndsOn` are optional.

```ts
interface Debit {
  id: string;                  // payroll's own id
  externalId: string;          // the app's id for the bank transaction
  postedOn: string;
  amountCents: number;
  description: string | null;
  payRunId: string | null;     // the pay run it paid, or null
}
```

## Exports

Every function below has the `@server` build tag. `importFiles`,
`recordPayRun` and `reportDebit` are async, because they await the app's
hooks. Write `await` in front of a call to each.

| Function | What it does |
|---|---|
| `importFiles(files: { name, bytes }[]): Promise<ImportReport>` | Imports each file with the provider that recognizes it. A pay run already imported with the same amounts is skipped. A pay run already imported with other amounts is changed to the file's amounts and reported to `onPayRunChanged`. A file no provider recognizes, one its provider cannot read, or one whose change cannot be made is refused with the reason and none of its pay runs is stored or changed. Each file is one `db.tx()`. The report lists `added`, `changed` and `skipped` pay runs for each file, with `addedCount`, `changedCount`, `skippedCount` and `refusedCount`. |
| `recordPayRun(input: PayRunInput): Promise<{ payRun: PayRun; isNew: boolean; isChanged: boolean }>` | Stores a pay run that comes from no file, calls `onPayRun` inside the same `db.tx()` and matches the pay run to the debits already reported. A pay run already stored with the same amounts is returned with `isNew` and `isChanged` false and no hook is called. A pay run already stored with other amounts is changed, `onPayRunChanged` is called, and `isChanged` is true. `importFiles` stores each pay run of a file the same way. |
| `reportDebit({ externalId, postedOn, amountCents, description? }): Promise<Debit>` | Records a bank debit the app says is a payroll debit and matches it to its pay run when the pay run is stored. `externalId` is the app's id for the bank transaction, a uuid. The same `externalId` again changes nothing. |
| `unmatched(): Unmatched` | `{ debitsWithoutPayRun, payRunsWithoutDebit, amountDifferences }` for a reconcile page. |
| `listPayRuns(): PayRun[]` | Every pay run with its details, the newest `paidOn` first. |
| `countPayRuns(): number` | The number of stored pay runs. |
| `payRunYears(): number[]` | The calendar years that have a pay run, the newest first. |
| `payRunYear(year): PayRunYear` | The pay runs paid in one year as `PayRunSummary` rows (the totals, the notes and the status, with no lines), the newest first, with the year's sums. |
| `findPayRun(id): PayRun` | The pay run with an id. |
| `matchOf(payRunId): PayRunMatch` | A pay run with the bank debits matched to it. |
| `debitsOf(payRunId): Debit[]` | The bank debits matched to a pay run. |
| `findDebit(id): Debit` | The bank debit with payroll's own id. |
| `findDebitByExternalId(externalId): Debit` | The bank debit with the id the app gave it in `reportDebit`. |
| `payrollData(report?, year?): PayrollData` | The data of the payroll page, with no `authorize` call. `report` is what the last drop did. `year` is the year to show, and the newest year is shown when it is left out or has no pay run. |
| `fileWords(file: FileReport): string`, `debitWords(match: PayRunMatch): string` | The words the import report writes for a file and for a pay run's bank debits. |
| `readWorkbook(bytes): Workbook` | Reads an `.xlsx` file into sheets of typed cells: a string, a number, or a date as `"2026-12-15"`. |
| `writeWorkbook(sheets): Uint8Array` | Writes sheets to the bytes of an `.xlsx` file. A test calls `writeWorkbook` to build a file in a provider's layout. |
| `readCsv(text): string[][]` | Reads CSV text into rows of fields. |
| `sheetNamed`, `cellText`, `cellNumber`, `cellCents`, `cellDay`, `serialToDay`, `dayToSerial` | Helpers for a provider that reads cells. `cellNumber` and `cellCents` read `"(1,234.56)"` as a negative amount, read an empty cell as 0, and throw an `Error` that names the text when a cell holds text that is not an amount. `cellDay` reads a date cell, or text that starts with `2031-06-13`, `2031/06/13` or `6/13/2031`. |
| `new SheetTable(sheet, title, headerRow?)`, `SheetTable.find(sheet, title, headings)` | A sheet read by its column headings: `rows` (each with its row number in the sheet), `has(heading)`, `cell`, `text`, `day` and `cents(row, heading)`. `title` starts each error, such as "The payrolls sheet of the Acme export". `cents` throws an `Error` that names the row, the column and the text when the text is not an amount, and `importFiles` refuses the file with that message. |

`readWorkbook` refuses a file whose sheet has a row numbered past 1,048,576
or a cell in a column past 16,384, which are the limits of the `.xlsx` format.

A pay run with a `vendorId` is already stored when a stored pay run has the
same `vendor` and `vendorId`. A pay run with no `vendorId` is already stored
when a stored pay run with no `vendorId` has the same `vendor`, `paidOn` and
`label`. The amounts are not part of the rule, so a corrected file finds the
pay run it corrects and changes it. The books of an app that posts in
`onPayRun` and replaces in `onPayRunChanged` never hold two entries for one
pay run.

A change is refused, and the file with it, in three cases. The stored pay run
is matched to bank debits and the file gives it a different `totalCents`. The
app passed `onPayRun` and no `onPayRunChanged`. The file gives one pay run
two sets of amounts.

A file with the same bytes as a file already imported is the same row of
`payroll.files`, whatever its name.

## Matching

A bank debit matches a pay run when its amount equals the pay run's
`totalCents` and it posted within `matchWindowDays` of `paidOn`, before or
after. A vendor may take one pay run as several debits, such as net pay and
taxes on different days. Several debits match one pay run when they add up to
its `totalCents` within the same window. The debit and the pay run can arrive
in either order. Each matched debit names its pay run in `payRunId`, and the
pay run's `matchedAt` is set.

A pay run with a negative `totalCents` is a reversal. It matches one reported
debit with the same negative `amountCents`.

## Pages

The package has no `<html>` page and no router. The payroll page is a folder with a
`load` function and a template, and the app routes the payroll page from a page of its own.
`load(req, res)` is the default export of `@elements/payroll/pages/payroll`, and
the data type is exported from the same file. The tag is exported from
`@elements/payroll/pages/payroll/template` and takes two attributes, `data`
and `links`. The data type has a `title` for the app's `<title>`.

| Page folder | Tag | Data type | Path an app routes it at | What `load` checks |
|---|---|---|---|---|
| `pages/payroll` | `<Payroll>` | `PayrollData` | `/payroll` | `authorize(PayrollAction.Read)` |

The path in the table is an example: the app chooses it. `links` is
required and its type, `PayrollLinks`, is exported beside the data type. It
has one member, `payRun: (id: string) => string | null`, the app's link for
the pay run with the id, or null for a pay run with none. No link is built
anywhere else in the package.

The page shows the pay runs of one year. When more than one year has a pay
run, a select of the years is over the table, and choosing a year requests
the same page with `?year=2031`. With no `year` in the query it shows the
newest year.
The page is built from the `@elements/ui` page templates: `PageHeader`,
`FormSection` around the drop area, and `TableFrame` around each table. A pay run's notes are in a row of their own under the pay run.
`PayrollData` is `{ title, report?, years: number[], year: PayRunYear | null, unmatched }`.

"Routes" in "Integration" has the two files of an app page.

## Templates

The page is built from four templates, each exported from the package:
`PayrollDrop` (`templates/payroll-drop`, the drop
area with what the last drop did), `ImportReportList`
(`templates/import-report`), `PayRunTable` (`templates/pay-run-table`) and
`UnmatchedLists` (`templates/unmatched-lists`).

An app links each pay run of the table to a record of its own, such as the
journal entry the app posted for the pay run, with `links.payRun` of the
page. `PayRunTable` takes the same function as its required `link`
attribute, `(payRunId: string) => string | null`. The pay date of a pay run
whose link is not null is that link.

`PayrollDrop` takes `.xlsx` and `.csv` files, several at once, and calls the
`importDropped(files, year?)` `@rpc` function as soon as files are dropped.
Its `year` attribute is the year the page shows. The files travel
in the rpc message, which `server.maxUpload` in the app's `config.jsoc` limits
to 25 MB by default. A year of pay runs from ADP is about 7 KB and from Gusto
about 30 KB.

