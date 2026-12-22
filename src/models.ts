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
  /** The provider's name as it is stored: "adp", "gusto". */
  name: string;

  /** Whether the file is one of this provider's exports. */
  recognizes(file: PayrollFile): boolean;

  /**
   * The pay runs in the file. It throws an Error with the reason when the
   * file is this provider's but cannot be read.
   */
  read(file: PayrollFile): PayRunInput[];
}

/** One amount the provider takes from the bank for a pay run, when the file tells them apart. */
export interface Withdrawal {
  /** What the withdrawal pays, such as "net pay" or "taxes". */
  label: string;
  cents: number;
}

/**
 * The breakdown of a pay run. Each map is a category name from the
 * provider's file with its amount in whole cents.
 */
export interface PayRunDetails {
  /** The report the file is, as the provider names it: "Payroll Summary". */
  report: string;

  /** The number of people paid in the run. */
  employees: number;
  earnings: Record<string, number>;
  employeeTaxes: Record<string, number>;
  employerTaxes: Record<string, number>;
  deductions: Record<string, number>;
  employerBenefits: Record<string, number>;

  /**
   * The amounts the provider takes from the bank as separate debits. They
   * add up to the run's totalCents. Empty when the file does not tell them
   * apart.
   */
  withdrawals: Withdrawal[];

  /** Sentences about what the file does not say, for the person reading the run. */
  notes: string[];
}

/**
 * A pay run as a provider reads it from a file. Dates are calendar days,
 * "2026-12-15". Money is whole cents.
 */
export interface PayRunInput {
  /** The provider's own id for the run, when the file has one. */
  reference?: string;
  payDate: string;
  periodStart?: string;
  periodEnd?: string;
  checkDate: string;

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

  /** What the provider takes from the bank for this run. */
  totalCents: number;
  details: PayRunDetails;
}

/**
 * waiting: no bank debit has matched the run yet. matched: its bank debits
 * add up to its total. none: the provider takes nothing from the bank for
 * the run, so it waits for no debit.
 */
export type PayRunStatus = "waiting" | "matched" | "none";

/** A stored pay run. Dates are calendar days, "2026-12-15". Money is whole cents. */
export interface PayRun {
  id: string;

  /** The provider's name: "adp", "gusto". */
  provider: string;

  /** The provider's own id for the run, or "" when the file has none. */
  reference: string;
  payDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  checkDate: string;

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

  /** What the provider takes from the bank for this run. */
  totalCents: number;
  details: PayRunDetails;

  /** The name of the file the run was read from. */
  fileName: string;

  /** The id of the bank debit that paid the run, or the first of them when several did. */
  matchedDebitId: string | null;
  matchedAt: Date | null;
  status: PayRunStatus;
}

/** A bank debit the app reports as a payroll debit. amountCents is positive for money leaving the bank. */
export interface NewDebit {
  /** The app's id for the debit, such as its bank transaction id. */
  id: string;

  /** The calendar day the bank posted it, "2026-12-15". */
  postedOn: string;
  amountCents: number;
  description?: string;
}

/** A stored bank debit. */
export interface Debit {
  id: string;
  postedOn: string;
  amountCents: number;
  description: string;
  matchedPayRunId: string | null;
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

  /** Why the file was refused, as a sentence. "" when it was imported. */
  reason: string;

  /** The provider that recognized the file, or "" when none did. */
  provider: string;

  /** The report the file is, as the provider names it, or "". */
  report: string;

  /** The pay runs this file added, each matched to its bank debits or waiting for them. */
  added: PayRunMatch[];

  /** The pay runs in this file that were already imported, as they are stored. */
  skipped: PayRunMatch[];
}

/** What `importFiles` did, file by file, in the order the files were given. */
export interface ImportReport {
  files: FileReport[];
  addedCount: number;
  skippedCount: number;
  refusedCount: number;
}

/** A pay run whose nearby bank debits do not add up to its total. */
export interface AmountDifference {
  payRun: PayRun;

  /** The unmatched debits within the match window of the run's pay date. */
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

/** The pay runs of one calendar year, newest first, with their sums. */
export interface PayRunYear {
  year: number;
  payRuns: PayRun[];
  grossCents: number;
  employeeTaxesCents: number;
  employerTaxesCents: number;
  benefitsEmployerCents: number;
  deductionsCents: number;
  netPayCents: number;
  totalCents: number;
}

/** The attributes of `PayrollView`, as `payrollPage` returns them. */
export interface PayrollViewData {
  /** Where the app mounted the payroll router. */
  path: string;

  /** The names of the providers the app configured, for the drop area's hint. */
  providers: string[];

  /** What the last drop did. Undefined before a drop. */
  report?: ImportReport;
  years: PayRunYear[];
  unmatched: Unmatched;
}

/**
 * What a pay run costs that the provider does not take from the bank: gross
 * pay, employer taxes and employer benefits, less the run's total. The app
 * credits it to a liability account when it posts the run's journal entry.
 */
export function unpaidCents(payRun: PayRun | PayRunInput): number {
  return payRun.grossCents + payRun.employerTaxesCents + payRun.benefitsEmployerCents - payRun.totalCents;
}

const accountingDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  currencySign: "accounting",
});

/** Whole cents as dollars in accounting notation: a negative amount is in parentheses. */
export function money(cents: number): string {
  return accountingDollars.format(cents / 100);
}

/** The whole days from one calendar day to another. Negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}
