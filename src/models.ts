import { Workbook } from "./xlsx";

/** What a person can do in payroll. The app's authorize hook is given one. */
export enum PayrollAction {
  /** Open the payroll page and read the pay runs and the unmatched lists. */
  Read,

  /** Import dropped payroll files, which stores their pay runs. */
  Import,
}

/** A file as it was downloaded from a provider: its name and its bytes. */
export interface DroppedFile {
  name: string;
  bytes: Uint8Array;
}

/**
 * A file handed to a provider. workbook is set when the file is an .xlsx,
 * read once by payroll. text is set when it is not, for a .csv export.
 */
export interface PayrollFile {
  name: string;
  bytes: Uint8Array;
  workbook?: Workbook;
  text?: string;
}

/**
 * A payroll provider's reader. A provider package exports one and the app
 * passes it to `payroll.configure`.
 */
export interface PayrollProvider {
  /** The vendor's name as it is stored, such as "acme". */
  vendor: string;

  /** Whether the file is one of this provider's exports. */
  recognizes(file: PayrollFile): boolean;

  /**
   * The report the file is and the pay runs in it. It throws a
   * ValidationError with the reason when the file is this provider's but
   * cannot be read. `importFiles` shows that reason to the person, and
   * throws any other error on without showing a word of it.
   */
  read(file: PayrollFile): PayrollReport;
}

/** What a provider reads from one file. */
export interface PayrollReport {
  /** The report the file is, as the vendor names it: "Payroll Summary". */
  report: string;
  payRuns: PayRunInput[];
}

/**
 * What one withdrawal from the bank pays. TaxesAndDeductions is one debit
 * that holds taxes together with deductions and the employer's share of them.
 * The values are the ones the check constraint payRunWithdrawalsKindCheck
 * allows in payroll.payRunWithdrawals.kind, and a test compares the two
 * lists.
 */
export enum WithdrawalKind {
  NetPay = "netPay",
  Taxes = "taxes",
  TaxesAndDeductions = "taxesAndDeductions",
}

/** One amount the vendor takes from the bank for a pay run, when the file tells them apart. */
export interface Withdrawal {
  kind: WithdrawalKind;
  amountCents: number;
}

/**
 * What a line of a pay run is. Each member is one map of `PayRunDetails`.
 * The values are the ones the check constraint payRunLinesCategoryCheck
 * allows in payroll.payRunLines.category, and a test compares the two lists.
 */
export enum LineCategory {
  Earning = "earning",
  EmployeeTax = "employeeTax",
  EmployerTax = "employerTax",
  Deduction = "deduction",
  EmployerBenefit = "employerBenefit",
}

/**
 * The breakdown of a pay run. Each map is a line's name from the vendor's
 * file with its amount in whole cents. A stored pay run's details are read
 * from payroll.payRunLines, payroll.payRunWithdrawals and payroll.payRunNotes.
 */
export interface PayRunDetails {
  /** The number of people paid in the run. */
  employees: number;
  earnings: Record<string, number>;
  employeeTaxes: Record<string, number>;
  employerTaxes: Record<string, number>;
  deductions: Record<string, number>;
  employerBenefits: Record<string, number>;

  /**
   * The amounts the vendor takes from the bank as separate debits, one for
   * each kind at most. They add up to the run's totalCents. Empty when the
   * file does not tell them apart.
   */
  withdrawals: Withdrawal[];

  /** Sentences about what the file does not say, for the person reading the run. */
  notes: string[];
}

/**
 * A pay run as a provider reads it from a file, or as the app records it
 * with `recordPayRun`. Dates are calendar days, "2026-12-15". Money is whole
 * cents.
 */
export interface PayRunInput {
  /** The vendor's name, such as "acme". */
  vendor: string;

  /** The vendor's own id for the run. Left out when the vendor gives a run no id. */
  vendorId?: string;

  /**
   * The words a vendor that gives a run no id writes beside the pay day to
   * tell apart two runs of one day, such as "Bonus". Left out when it writes
   * none. A run with no `vendorId` is found again by its vendor, pay day
   * and label.
   */
  label?: string;

  /** The calendar day the employees are paid. */
  paidOn: string;
  periodStartsOn?: string;
  periodEndsOn?: string;

  /** Wages before anything is taken out. */
  grossCents: number;

  /** Taxes withheld from the employees' pay. */
  employeeTaxesCents: number;

  /** Taxes the employer owes on top of gross pay. */
  employerTaxesCents: number;

  /** Benefits the employer pays on top of gross pay, such as a retirement match. */
  benefitsEmployerCents: number;

  /** Deductions taken from the employees' pay other than taxes. */
  deductionsCents: number;

  /** What the employees are paid. */
  netPayCents: number;

  /** What the vendor takes from the bank for this run. */
  totalCents: number;
  details: PayRunDetails;
}

/**
 * Waiting: no bank debit has matched the run yet. Matched: its bank debits
 * add up to its total. None: the vendor takes nothing from the bank for the
 * run, so it waits for no debit. The values are the ones the check
 * constraint payRunsStatusCheck allows in payroll.payRuns.status, and a test
 * compares the two lists.
 */
export enum PayRunStatus {
  Waiting = "waiting",
  Matched = "matched",
  None = "none",
}

/** A stored pay run. Dates are calendar days, "2026-12-15". Money is whole cents. */
export interface PayRun {
  id: string;

  /** The id of the imported file the run was read from. Null for a run recorded with `recordPayRun`. */
  fileId: string | null;

  /** The vendor's name, such as "acme". */
  vendor: string;

  /** The vendor's own id for the run, or null when the vendor gives a run no id. */
  vendorId: string | null;

  /** The words that tell the run apart from another of the same pay day, or null when the vendor writes none. */
  label: string | null;

  /** The calendar day the employees are paid. */
  paidOn: string;
  periodStartsOn: string | null;
  periodEndsOn: string | null;

  /** Wages before anything is taken out. */
  grossCents: number;

  /** Taxes withheld from the employees' pay. */
  employeeTaxesCents: number;

  /** Taxes the employer owes on top of gross pay. */
  employerTaxesCents: number;

  /** Benefits the employer pays on top of gross pay. */
  benefitsEmployerCents: number;

  /** Deductions taken from the employees' pay other than taxes. */
  deductionsCents: number;

  /** What the employees are paid. */
  netPayCents: number;

  /** What the vendor takes from the bank for this run. */
  totalCents: number;
  details: PayRunDetails;

  /** The instant the run's bank debits were matched to it. */
  matchedAt: Date | null;
  status: PayRunStatus;
}

/** A bank debit the app reports as a payroll debit. amountCents is positive for money leaving the bank. */
export interface NewDebit {
  /** The app's id for the bank transaction, a uuid. */
  externalId: string;

  /** The calendar day the bank posted it, "2026-12-15". */
  postedOn: string;
  amountCents: number;

  /** The bank's words for the debit. */
  description?: string;
}

/** A stored bank debit. */
export interface Debit {
  /** Payroll's own id for the debit. */
  id: string;

  /** The app's id for the bank transaction. */
  externalId: string;
  postedOn: string;
  amountCents: number;
  description: string | null;

  /** The pay run the debit paid, alone or with other debits. Null until it is matched. */
  payRunId: string | null;
}

/** A pay run with the bank debits matched to it. */
export interface PayRunMatch {
  payRun: PayRun;

  /** True when the run's debits add up to its total, or it has nothing to pay. */
  matched: boolean;
  debits: Debit[];
}

/** What importing one file did. */
export interface FileReport {
  name: string;

  /** False when the file was refused. Nothing from a refused file is stored. */
  imported: boolean;

  /** Why the file was refused, as a sentence. Null when it was imported. */
  reason: string | null;

  /** The vendor of the provider that recognized the file, or null when none did. */
  vendor: string | null;

  /** The report the file is, as the vendor names it, or null when the file was not read. */
  report: string | null;

  /** The pay runs this file added, each matched to its bank debits or waiting for them. */
  added: PayRunMatch[];

  /**
   * The pay runs that were already imported with other amounts, as they are
   * stored now: this file's amounts replaced the stored ones.
   */
  changed: PayRunMatch[];

  /** The pay runs in this file that were already imported with the same amounts, as they are stored. */
  skipped: PayRunMatch[];
}

/** What `importFiles` did, file by file, in the order the files were given. */
export interface ImportReport {
  files: FileReport[];
  addedCount: number;
  changedCount: number;
  skippedCount: number;
  refusedCount: number;
}

/** A pay run whose nearby bank debits do not add up to its total. */
export interface AmountDifference {
  payRun: PayRun;

  /** The unmatched debits within the match window of the day the run was paid. */
  debits: Debit[];

  /** The debits' sum minus the run's total. Negative when the bank took less. */
  differenceCents: number;
}

/** What is not matched, for a reconcile page. */
export interface Unmatched {
  /** Debits with no unmatched pay run within the match window. */
  debitsWithoutPayRun: Debit[];

  /** Pay runs waiting with no unmatched debit within the match window. */
  payRunsWithoutDebit: PayRun[];

  /** Pay runs waiting whose nearby debits add up to a different amount. */
  amountDifferences: AmountDifference[];
}

/**
 * A pay run as the pay runs page lists it: the totals the vendor's file
 * states, the notes and the status, without the lines and withdrawals.
 */
export interface PayRunSummary {
  id: string;
  vendor: string;

  /** The calendar day the employees are paid. */
  paidOn: string;
  grossCents: number;
  employeeTaxesCents: number;
  employerTaxesCents: number;
  benefitsEmployerCents: number;
  deductionsCents: number;
  netPayCents: number;

  /** What the vendor takes from the bank for this run. */
  totalCents: number;

  /** Sentences about what the vendor's file does not say, in their order. */
  notes: string[];
  status: PayRunStatus;
}

/** The pay runs of one calendar year, newest first, with their sums. */
export interface PayRunYear {
  year: number;
  payRuns: PayRunSummary[];
  grossCents: number;
  employeeTaxesCents: number;
  employerTaxesCents: number;
  benefitsEmployerCents: number;
  deductionsCents: number;
  netPayCents: number;
  totalCents: number;
}

/** The data of the payroll page, which `PayrollDrop` passes to `onImported`. */
export type { PayrollData } from "./pages/payroll";

const accountingDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  currencySign: "accounting",
});

/** Whole cents as dollars in accounting notation: a negative amount is in parentheses. */
export function money(cents: number): string {
  return accountingDollars.format(cents / 100);
}

/**
 * A vendor's stored name as a page writes it. A stored name is lower case,
 * and a name of up to three letters is a set of initials: "adp" is "ADP",
 * and "gusto" is "Gusto".
 */
export function vendorName(vendor: string): string {
  if (vendor.length <= 3) {
    return vendor.toUpperCase();
  }

  return vendor.charAt(0).toUpperCase() + vendor.slice(1);
}

const dayWords = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

/** A day such as "2026-12-15" as "Dec 15, 2026". Anything that is not a day is written as it is. */
export function dayName(day: string): string {
  const time = Date.parse(`${day}T00:00:00Z`);

  return Number.isNaN(time) ? day : dayWords.format(time);
}

/**
 * What importing a file did, as the words the import report writes after
 * the file's name: the vendor and report with the counts of pay runs, or the
 * reason the file was refused.
 */
export function fileWords(file: FileReport): string {
  if (!file.imported) {
    return `: refused. ${file.reason}`;
  }

  const source = `${file.vendor ? vendorName(file.vendor) : ""} ${file.report ?? ""}`.trim();
  const counts = [`${file.added.length} pay runs added`];

  if (file.changed.length > 0) {
    counts.push(`${file.changed.length} changed to the file's amounts`);
  }

  counts.push(`${file.skipped.length} skipped as already imported`);

  return `: ${source}. ${counts.join(", ")}.`;
}

/** Whether a pay run's bank debits have arrived, as the words the import report writes beside the run. */
export function debitWords(match: PayRunMatch): string {
  if (match.payRun.status === PayRunStatus.None) {
    return "nothing to pay from the bank";
  }

  if (!match.matched) {
    return "waiting for its bank debit";
  }

  if (match.debits.length === 1) {
    return `matched to the bank debit of ${match.debits[0].postedOn}`;
  }

  return `matched to ${match.debits.length} bank debits`;
}
