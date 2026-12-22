# @elements/payroll

Payroll for an Elements app. A person drops the files downloaded from a
payroll provider on one drop area. Payroll reads each file, stores its pay
runs, and matches each pay run to the bank debits that paid it.

Payroll reads `.xlsx` files itself with Node's `zlib`. A provider package,
such as `@elements/payroll-adp` or `@elements/payroll-gusto`, exports a
`PayrollProvider` that recognizes that provider's files and reads the pay runs
from them. The app passes the providers to `configure`.

## Tables

All three tables are in the `payroll` schema. Money is stored in cents, as integers.

| Table | A row is |
|---|---|
| `payroll.payRuns` | One pay run: `provider`, `reference`, `payDate`, `periodStart`, `periodEnd`, `checkDate`, `grossCents`, `employeeTaxesCents`, `employerTaxesCents`, `benefitsEmployerCents`, `deductionsCents`, `netPayCents`, `totalCents`, `details` (jsonb), `fileName`, `matchedDebitId`, `matchedAt`, `status`. |
| `payroll.debits` | One bank debit the app reported: `id` (text, given by the app), `postedOn`, `amountCents`, `description`, `matchedPayRunId`. |
| `payroll.files` | One imported file: `name`, `sha256`, `provider`, `report`, `importedAt`. |

`totalCents` is what the provider takes from the bank for the run. `status` is
`waiting` (no bank debit yet), `matched`, or `none` (the provider takes nothing
from the bank for the run).

## configure

```ts
configure(opts?: PayrollOptions, hooks?: PayrollHooks): void

interface PayrollOptions {
  path?: string;             // the path the app routes the payroll page at, default "/payroll"
  matchWindowDays?: number;  // default 5
}

interface PayrollHooks {
  providers?: PayrollProvider[];
  onPayRun?: (payRun: PayRun) => void | Promise<void>;
  onMatched?: (payRun: PayRun, debit: Debit) => void | Promise<void>;
  authorize?: (action: PayrollAction) => unknown;
}
```

`providers` is in the hooks and not in the options, because a provider is a
value with functions and the options are plain values from `config.jsoc`.

- `onPayRun` is called once for each pay run ever imported, inside the
  `db.tx()` that inserts the pay run. The app posts the journal entry there:
  debit wages (`grossCents`), employer taxes (`employerTaxesCents`) and
  employer benefits (`benefitsEmployerCents`), credit Payroll clearing for
  `totalCents`, and credit a liability for `unpaidCents(payRun)`. A throw
  rolls back the pay run and every other pay run of the same file, and the
  file is reported as refused with the error's message.
- `onMatched` is called when a pay run is matched, once for each bank debit of
  the match, inside the `db.tx()` that records the match.
- `authorize` is given a `PayrollAction` and throws to refuse the current
  session. The page function and the `@rpc` function call `authorize` first.
  With no `authorize` passed, they throw a `ForbiddenError`.

## Actions

`PayrollAction` is an enum exported from `@elements/payroll` and from
`@elements/payroll/models`. Each function below calls the `authorize` hook
with its action as its first statement.

| Action | Allows | Functions that pass it |
|---|---|---|
| `PayrollAction.Read` | Open the payroll page and read the pay runs and the unmatched lists. | `load` of the payroll page |
| `PayrollAction.Import` | Import dropped payroll files, which stores their pay runs. | `importDropped`, the `@rpc` function `PayrollDrop` calls |

## A provider

```ts
interface PayrollProvider {
  name: string;                            // "adp", "gusto"
  recognizes(file: PayrollFile): boolean;
  read(file: PayrollFile): PayRunInput[];  // throws an Error with the reason
}

interface PayrollFile {
  name: string;
  bytes: Uint8Array;
  workbook?: Workbook;  // set when the file is an .xlsx
  text?: string;        // set when it is not, for a .csv
}
```

## The PayRun type

```ts
interface PayRun {
  id: string;
  provider: string;
  reference: string;             // the provider's own id for the run, or ""
  payDate: string;               // "2026-12-15"
  periodStart: string | null;
  periodEnd: string | null;
  checkDate: string;
  grossCents: number;
  employeeTaxesCents: number;
  employerTaxesCents: number;
  benefitsEmployerCents: number;
  deductionsCents: number;
  netPayCents: number;
  totalCents: number;            // what the provider takes from the bank
  details: PayRunDetails;
  fileName: string;
  matchedDebitId: string | null;
  matchedAt: Date | null;
  status: "waiting" | "matched" | "none";
}

interface PayRunDetails {
  report: string;
  employees: number;
  earnings: Record<string, number>;
  employeeTaxes: Record<string, number>;
  employerTaxes: Record<string, number>;
  deductions: Record<string, number>;
  employerBenefits: Record<string, number>;
  withdrawals: { label: string; cents: number }[];
  notes: string[];
}
```

Each map in `details` is a category name from the provider's file with its
amount in cents. `withdrawals` lists the amounts the provider takes from the
bank as separate debits, and they add up to `totalCents`.

## Functions

Every function below has the `@server` build tag. `importFiles` and
`reportDebit` are async, because they await the app's hooks. Write `await` in
front of a call to either.

| Function | What it does |
|---|---|
| `importFiles(files: { name, bytes }[]): Promise<ImportReport>` | Imports each file with the provider that recognizes it. A pay run already imported is skipped. A file no provider recognizes, or one its provider cannot read, is refused with the reason and none of its pay runs is stored. Each file is one `db.tx()`. |
| `reportDebit({ id, postedOn, amountCents, description? }): Promise<Debit>` | Records a bank debit the app says is a payroll debit and matches it to its pay run when the pay run is stored. The same `id` again changes nothing. |
| `unmatched(): Unmatched` | `{ debitsWithoutPayRun, payRunsWithoutDebit, amountDifferences }` for a reconcile page. |
| `listPayRuns(): PayRun[]` | Every pay run, the newest pay date first. |
| `payRunsByYear(): PayRunYear[]` | The pay runs grouped by year, each year with its sums. |
| `findPayRun(id): PayRun` | The pay run with an id. |
| `matchOf(payRunId): PayRunMatch` | A pay run with the bank debits matched to it. |
| `debitsOf(payRunId): Debit[]` | The bank debits matched to a pay run. |
| `listDebits(): Debit[]`, `findDebit(id): Debit` | The bank debits the app reported. |
| `unpaidCents(payRun): number` | Gross pay, employer taxes and employer benefits, less `totalCents`: what the provider does not take from the bank. |
| `payrollData(report?): PayrollData` | The data of the payroll page, with no `authorize` call. `report` is what the last drop did. |
| `readWorkbook(bytes): Workbook` | Reads an `.xlsx` file into sheets of typed cells: a string, a number, or a date as `"2026-12-15"`. |
| `writeWorkbook(sheets): Uint8Array` | Writes sheets to the bytes of an `.xlsx` file. A test calls `writeWorkbook` to build a file in a provider's layout. |
| `readCsv(text): string[][]` | Reads CSV text into rows of fields. |
| `sheetNamed`, `cellText`, `cellNumber`, `cellCents`, `serialToDay`, `dayToSerial` | Helpers for a provider that reads cells. |

A pay run is already imported when a stored pay run has the same provider,
pay date, total and `reference`. `reference` is the provider's own id for the
pay run and is `""` when the file has none.

## Matching

A bank debit matches a pay run when its amount equals the pay run's
`totalCents` and it posted within `matchWindowDays` of the pay date, before or
after. A provider may take one pay run as several debits, such as net pay and
taxes on different days. Several debits match one pay run when they add up to
its `totalCents` within the same window. The debit and the pay run can arrive
in either order.

A pay run with a negative `totalCents` is a reversal. It matches one reported
debit with the same negative `amountCents`.

## Page

The package has no `<html>` page and no router. The payroll page is a folder with a
`load` function and a template, and the app routes the payroll page from a page of its own.
`load(req, res)` is the default export of `@elements/payroll/pages/payroll`, and
the data type is exported from the same file. The tag is exported from
`@elements/payroll/pages/payroll/template` and takes one attribute, `data`. The
data type has a `title` for the app's `<title>`.

| Page folder | Tag | Data type | Path an app routes it at | What `load` checks |
|---|---|---|---|---|
| `pages/payroll` | `<Payroll>` | `PayrollData` | `<path>` | `authorize(PayrollAction.Read)` |

Other exported templates: `PayrollDrop` (`templates/payroll-drop`, the drop
area with what the last drop did), `ImportReportList`
(`templates/import-report`), `PayRunTable` (`templates/pay-run-table`) and
`UnmatchedLists` (`templates/unmatched-lists`).

`PayrollDrop` takes `.xlsx` and `.csv` files, several at once, and calls the
`importDropped` `@rpc` function as soon as files are dropped. The files travel
in the rpc message, which `server.maxUpload` in the app's `config.jsoc` limits
to 25 MB by default. A year of pay runs from ADP is about 7 KB and from Gusto
about 30 KB.

## The app's files

The `configure` call goes in the app's `setup/packages.ts`, which every process runs: the web server, the job
worker and tests.

```ts
import * as payroll from "@elements/payroll";
import { provider as adp } from "@elements/payroll-adp";
import { provider as gusto } from "@elements/payroll-gusto";

payroll.configure(config.payroll, {
  providers: [adp, gusto],
  authorize: (action) => {
    switch (action) {
      case payroll.PayrollAction.Read:
        requireFinance();
        break;

      case payroll.PayrollAction.Import:
        requireAdmin();
        break;
    }
  },
  onPayRun: (payRun) => {
    // post the journal entry for the pay run to the ledger
  },
  onMatched: (payRun, debit) => {
    // mark the bank transaction with the id debit.id as reconciled
  },
});
```

The app calls `await payroll.reportDebit(...)` from its bank feed for each
bank transaction it decides is a payroll debit.

The payroll page is a page of the app, in the app's own layout:

```ts
// app/pages/payroll/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/payroll/pages/payroll";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    data: load(req, res),
  });
}
```

```ehtml
// app/pages/payroll/template.ehtml
import type { PayrollData } from "@elements/payroll/pages/payroll";
import { Payroll } from "@elements/payroll/pages/payroll/template";

<html lang="en" (
  data: PayrollData,
)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <main class="container">
      <Payroll {data} />
    </main>
  </body>
</html>
```

The route goes in `index.ts`:

```ts
app.route("/payroll", payrollPage);
```

## Node built-ins

`src/xlsx.ts`, `src/xlsx-writer.ts` and `src/services.ts` import `zlib` and
`crypto` by their plain names. A `#zlib` import redirect in `config.jsoc` is
not resolved when the server runs (see
`elements/notes/2026-12-22-package-system-issues.md`). Every function that
calls `zlib` or `crypto` has the `@server` build tag.
