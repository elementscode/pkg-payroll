import { createHash } from "#crypto";
import { ValidationError, db, sql } from "@elements/app";
import { payrollHooks, payrollOptions } from "./configure";
import {
  AmountDifference,
  Debit,
  DroppedFile,
  FileReport,
  ImportReport,
  NewDebit,
  PayRun,
  PayRunInput,
  PayRunMatch,
  PayRunYear,
  PayrollFile,
  PayrollProvider,
  Unmatched,
  daysBetween,
} from "./models";
import { readWorkbook } from "./xlsx";

/* The columns of a pay run, with each date as a calendar day in text. */
const PAY_RUN = sql`
  id,
  provider,
  reference,
  payDate::text as payDate,
  periodStart::text as periodStart,
  periodEnd::text as periodEnd,
  checkDate::text as checkDate,
  grossCents,
  employeeTaxesCents,
  employerTaxesCents,
  benefitsEmployerCents,
  deductionsCents,
  netPayCents,
  totalCents,
  details,
  fileName,
  matchedDebitId,
  matchedAt,
  status
`;

const DEBIT = sql`
  id,
  postedOn::text as postedOn,
  amountCents,
  description,
  matchedPayRunId
`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/* Pay runs */

/**
 * Every pay run, the newest pay date first.
 *
 * @server
 */
export function listPayRuns(): PayRun[] {
  return db.query<PayRun>`
    select ${PAY_RUN}
    from payroll.payRuns
    order by
      payDate desc,
      id desc
  `.all();
}

/**
 * The pay run with an id.
 *
 * @server
 */
export function findPayRun(id: string): PayRun {
  return db.query<PayRun>`
    select ${PAY_RUN}
    from payroll.payRuns
    where id = ${id}
  `.firstOrThrow(`No pay run has the id ${id}.`);
}

/**
 * The pay runs grouped by the calendar year of their pay date, the newest
 * year first, each year with the sums of its runs.
 *
 * @server
 */
export function payRunsByYear(): PayRunYear[] {
  const years: PayRunYear[] = [];

  for (const payRun of listPayRuns()) {
    const year = Number(payRun.payDate.slice(0, 4));
    let group = years[years.length - 1];

    if (!group || group.year !== year) {
      group = {
        year,
        payRuns: [],
        grossCents: 0,
        employeeTaxesCents: 0,
        employerTaxesCents: 0,
        benefitsEmployerCents: 0,
        deductionsCents: 0,
        netPayCents: 0,
        totalCents: 0,
      };

      years.push(group);
    }

    group.payRuns.push(payRun);
    group.grossCents += payRun.grossCents;
    group.employeeTaxesCents += payRun.employeeTaxesCents;
    group.employerTaxesCents += payRun.employerTaxesCents;
    group.benefitsEmployerCents += payRun.benefitsEmployerCents;
    group.deductionsCents += payRun.deductionsCents;
    group.netPayCents += payRun.netPayCents;
    group.totalCents += payRun.totalCents;
  }

  return years;
}

/* Debits */

/**
 * Every bank debit the app reported, the newest first.
 *
 * @server
 */
export function listDebits(): Debit[] {
  return db.query<Debit>`
    select ${DEBIT}
    from payroll.debits
    order by
      postedOn desc,
      id
  `.all();
}

/**
 * The bank debits matched to a pay run, the earliest first.
 *
 * @server
 */
export function debitsOf(payRunId: string): Debit[] {
  return db.query<Debit>`
    select ${DEBIT}
    from payroll.debits
    where matchedPayRunId = ${payRunId}
    order by
      postedOn,
      id
  `.all();
}

/**
 * A pay run with the bank debits matched to it.
 *
 * @server
 */
export function matchOf(payRunId: string): PayRunMatch {
  const payRun = findPayRun(payRunId);

  return {
    payRun,
    matched: payRun.status !== "waiting",
    debits: debitsOf(payRunId),
  };
}

/* Matching */

/*
 * The debits, out of the candidates, that pay a total: one debit of exactly
 * that amount, or else the smallest set of debits that add up to it. A
 * provider may take one run as several debits, such as net pay and taxes on
 * different days. Candidates are tried in the order given, so the caller
 * puts the debits nearest the pay date first.
 */
function debitsPaying(totalCents: number, candidates: Debit[]): Debit[] | null {
  const exact = candidates.find((debit) => debit.amountCents === totalCents);

  if (exact) {
    return [exact];
  }

  /* Only money leaving the bank adds up to a total. */
  const debits = candidates.filter((debit) => debit.amountCents > 0 && debit.amountCents < totalCents);

  function pick(from: number, count: number, needCents: number): Debit[] | null {
    if (count === 0) {
      return needCents === 0 ? [] : null;
    }

    for (let index = from; index <= debits.length - count; index++) {
      const debit = debits[index];

      if (debit.amountCents > needCents) {
        continue;
      }

      const rest = pick(index + 1, count - 1, needCents - debit.amountCents);

      if (rest) {
        return [debit, ...rest];
      }
    }

    return null;
  }

  for (let count = 2; count <= debits.length; count++) {
    const found = pick(0, count, totalCents);

    if (found) {
      return found;
    }
  }

  return null;
}

/* The unmatched debits posted within the match window of a calendar day, the nearest day first. */
function unmatchedDebitsNear(day: string): Debit[] {
  const window = payrollOptions().matchWindowDays;

  return db.query<Debit>`
    select ${DEBIT}
    from payroll.debits
    where matchedPayRunId is null
      and postedOn between ${day}::date - ${window}::int and ${day}::date + ${window}::int
    order by
      abs(postedOn - ${day}::date),
      postedOn,
      id
  `.all();
}

/*
 * Matches a waiting pay run to the unmatched debits that pay its total, when
 * they have all arrived. It records the match and reports it to the app's
 * onMatched hook, once for each debit. It returns the pay run as stored.
 */
async function matchPayRun(payRun: PayRun): Promise<PayRun> {
  if (payRun.status !== "waiting") {
    return payRun;
  }

  const debits = debitsPaying(payRun.totalCents, unmatchedDebitsNear(payRun.payDate));

  if (!debits) {
    return payRun;
  }

  for (const debit of debits) {
    db.query`
      update payroll.debits
      set matchedPayRunId = ${payRun.id}
      where id = ${debit.id}
    `;

    debit.matchedPayRunId = payRun.id;
  }

  const matched = db.query<PayRun>`
    update payroll.payRuns
    set
      status = 'matched',
      matchedDebitId = ${debits[0].id},
      matchedAt = now()
    where id = ${payRun.id}
    returning ${PAY_RUN}
  `.firstOrThrow();

  const hook = payrollHooks().onMatched;

  if (hook) {
    for (const debit of debits) {
      await hook(matched, debit);
    }
  }

  return matched;
}

/**
 * Records a bank debit the app says is a payroll debit, and matches it to
 * its pay run when the run is there. The app calls it from its bank feed for
 * each payroll debit. The debit and the pay run can arrive in either order.
 * Reporting the same id again changes nothing and returns the stored debit.
 *
 * A debit matches a pay run when its amount is the run's total and it posted
 * within `matchWindowDays` of the run's pay date. Several debits match one
 * run when they add up to its total within that window. It is an async
 * function, because it awaits the app's onMatched hook: `await reportDebit(debit)`.
 *
 * @server
 */
export async function reportDebit(debit: NewDebit): Promise<Debit> {
  if (!Number.isInteger(debit.amountCents)) {
    throw new ValidationError("A debit's amount must be a whole number of cents.");
  }

  if (!DAY.test(debit.postedOn)) {
    throw new ValidationError("A debit's postedOn must be a calendar day such as 2026-12-15.");
  }

  return await db.tx(async () => {
    const inserted = db.query<Debit>`
      insert into payroll.debits (
        id,
        postedOn,
        amountCents,
        description
      ) values (
        ${debit.id},
        ${debit.postedOn}::date,
        ${debit.amountCents},
        ${debit.description ?? ""}
      )
      on conflict (id) do nothing
      returning ${DEBIT}
    `.first();

    if (!inserted) {
      return findDebit(debit.id);
    }

    const window = payrollOptions().matchWindowDays;

    const waiting = db.query<PayRun>`
      select ${PAY_RUN}
      from payroll.payRuns
      where status = 'waiting'
        and payDate between ${debit.postedOn}::date - ${window}::int and ${debit.postedOn}::date + ${window}::int
      order by
        abs(payDate - ${debit.postedOn}::date),
        payDate,
        id
    `.all();

    for (const payRun of waiting) {
      await matchPayRun(payRun);

      const stored = findDebit(debit.id);

      if (stored.matchedPayRunId) {
        return stored;
      }
    }

    return inserted;
  });
}

/**
 * The bank debit with the id the app gave it.
 *
 * @server
 */
export function findDebit(id: string): Debit {
  return db.query<Debit>`
    select ${DEBIT}
    from payroll.debits
    where id = ${id}
  `.firstOrThrow(`No debit has the id ${id}.`);
}

/**
 * What is not matched, for the app's reconcile page: debits with no pay run,
 * pay runs with no debit, and pay runs whose nearby debits add up to a
 * different amount.
 *
 * @server
 */
export function unmatched(): Unmatched {
  const window = payrollOptions().matchWindowDays;

  const waiting = db.query<PayRun>`
    select ${PAY_RUN}
    from payroll.payRuns
    where status = 'waiting'
    order by
      payDate desc,
      id desc
  `.all();

  const debits = db.query<Debit>`
    select ${DEBIT}
    from payroll.debits
    where matchedPayRunId is null
    order by
      postedOn desc,
      id
  `.all();

  const near = new Set<string>();
  const payRunsWithoutDebit: PayRun[] = [];
  const amountDifferences: AmountDifference[] = [];

  for (const payRun of waiting) {
    const nearby = debits.filter((debit) => Math.abs(daysBetween(payRun.payDate, debit.postedOn)) <= window);

    if (nearby.length === 0) {
      payRunsWithoutDebit.push(payRun);
      continue;
    }

    let sumCents = 0;

    for (const debit of nearby) {
      near.add(debit.id);
      sumCents += debit.amountCents;
    }

    amountDifferences.push({ payRun, debits: nearby, differenceCents: sumCents - payRun.totalCents });
  }

  return {
    debitsWithoutPayRun: debits.filter((debit) => !near.has(debit.id)),
    payRunsWithoutDebit,
    amountDifferences,
  };
}

/* Import */

/* An .xlsx file is a zip archive, and a zip archive starts with the letters PK. */
function isZip(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

/* Why a provider's pay run cannot be stored, or "" when it can. */
function problemWith(input: PayRunInput): string {
  const amounts = [
    input.grossCents,
    input.employeeTaxesCents,
    input.employerTaxesCents,
    input.benefitsEmployerCents,
    input.deductionsCents,
    input.netPayCents,
    input.totalCents,
  ];

  if (!DAY.test(input.payDate) || !DAY.test(input.checkDate)) {
    return "A pay run in the file has no pay date.";
  }

  if (amounts.some((cents) => !Number.isInteger(cents))) {
    return `The pay run of ${input.payDate} has an amount that is not a whole number of cents.`;
  }

  return "";
}

/* The pay run already stored for a provider's run: the same provider, pay date, total and reference. */
function findImported(provider: string, input: PayRunInput): PayRun | undefined {
  return db.query<PayRun>`
    select ${PAY_RUN}
    from payroll.payRuns
    where provider = ${provider}
      and payDate = ${input.payDate}::date
      and totalCents = ${input.totalCents}
      and reference = ${input.reference ?? ""}
  `.first() ?? undefined;
}

function insertPayRun(provider: string, fileName: string, input: PayRunInput): PayRun {
  /* A run the provider takes nothing from the bank for waits for no debit. */
  const status = input.totalCents === 0 ? "none" : "waiting";

  return db.query<PayRun>`
    insert into payroll.payRuns (
      provider,
      reference,
      payDate,
      periodStart,
      periodEnd,
      checkDate,
      grossCents,
      employeeTaxesCents,
      employerTaxesCents,
      benefitsEmployerCents,
      deductionsCents,
      netPayCents,
      totalCents,
      details,
      fileName,
      status
    ) values (
      ${provider},
      ${input.reference ?? ""},
      ${input.payDate}::date,
      ${input.periodStart ?? null}::date,
      ${input.periodEnd ?? null}::date,
      ${input.checkDate}::date,
      ${input.grossCents},
      ${input.employeeTaxesCents},
      ${input.employerTaxesCents},
      ${input.benefitsEmployerCents},
      ${input.deductionsCents},
      ${input.netPayCents},
      ${input.totalCents},
      ${JSON.stringify(input.details)}::jsonb,
      ${fileName},
      ${status}
    )
    returning ${PAY_RUN}
  `.firstOrThrow();
}

/* The file as a provider is given it: its workbook when it is an .xlsx, its text when it is not. */
function toPayrollFile(file: DroppedFile): PayrollFile {
  if (isZip(file.bytes)) {
    return { name: file.name, bytes: file.bytes, workbook: readWorkbook(file.bytes) };
  }

  return { name: file.name, bytes: file.bytes, text: new TextDecoder().decode(file.bytes) };
}

function recognizerOf(file: PayrollFile, providers: PayrollProvider[]): PayrollProvider | undefined {
  return providers.find((provider) => {
    try {
      return provider.recognizes(file);
    }
    catch {
      return false;
    }
  });
}

function refused(name: string, reason: string, provider: string = "", report: string = ""): FileReport {
  return { name, imported: false, reason, provider, report, added: [], skipped: [] };
}

/* The ids of the pay runs one file added and the ones it found already imported. */
interface StoredFile {
  added: string[];
  skipped: string[];
}

/*
 * Stores one file's pay runs in one transaction. Each new run is inserted,
 * reported to the app's onPayRun hook, then matched to the bank debits that
 * are already there. A throw from the hook rolls back the whole file.
 */
async function storeFile(
  file: DroppedFile,
  provider: string,
  report: string,
  inputs: PayRunInput[],
): Promise<StoredFile> {
  return await db.tx(async () => {
    const stored: StoredFile = { added: [], skipped: [] };
    const hook = payrollHooks().onPayRun;

    for (const input of inputs) {
      const existing = findImported(provider, input);

      if (existing) {
        stored.skipped.push(existing.id);
        continue;
      }

      const payRun = insertPayRun(provider, file.name, input);

      if (hook) {
        await hook(payRun);
      }

      await matchPayRun(payRun);
      stored.added.push(payRun.id);
    }

    db.query`
      insert into payroll.files (
        name,
        sha256,
        provider,
        report
      ) values (
        ${file.name},
        ${createHash("sha256").update(file.bytes).digest("hex")},
        ${provider},
        ${report}
      )
    `;

    return stored;
  });
}

async function importFile(file: DroppedFile): Promise<FileReport> {
  const providers = payrollHooks().providers ?? [];

  if (providers.length === 0) {
    return refused(file.name, "No payroll provider is set up, so no file can be read.");
  }

  let payrollFile: PayrollFile;

  try {
    payrollFile = toPayrollFile(file);
  }
  catch (error) {
    return refused(file.name, messageOf(error));
  }

  const provider = recognizerOf(payrollFile, providers);

  if (!provider) {
    const names = providers.map((each) => each.name).join(", ");

    return refused(file.name, `The file is not a payroll export this app reads. It reads exports from: ${names}.`);
  }

  let inputs: PayRunInput[];

  try {
    inputs = provider.read(payrollFile);
  }
  catch (error) {
    return refused(file.name, messageOf(error), provider.name);
  }

  const report = inputs.length > 0 ? inputs[0].details.report : "";

  if (inputs.length === 0) {
    return refused(file.name, "The file has no pay runs.", provider.name);
  }

  for (const input of inputs) {
    const problem = problemWith(input);

    if (problem !== "") {
      return refused(file.name, problem, provider.name, report);
    }
  }

  let stored: StoredFile;

  try {
    stored = await storeFile(file, provider.name, report, inputs);
  }
  catch (error) {
    return refused(file.name, messageOf(error), provider.name, report);
  }

  const result: FileReport = {
    name: file.name,
    imported: true,
    reason: "",
    provider: provider.name,
    report,
    added: [],
    skipped: [],
  };

  for (const id of stored.added) {
    result.added.push(matchOf(id));
  }

  for (const id of stored.skipped) {
    result.skipped.push(matchOf(id));
  }

  return result;
}

/**
 * Imports files downloaded from payroll providers, as they were downloaded.
 * For each file it finds the configured provider that recognizes it and
 * stores the pay runs the provider reads from it. A pay run already imported
 * (the same provider, pay date and total) is skipped, so importing a file
 * twice, or two files that overlap, changes nothing. A file no provider
 * recognizes, or one its provider cannot read, is refused with the reason
 * and nothing from it is stored.
 *
 * Each file is stored in its own `db.tx()`. Call it outside a transaction:
 * inside one, a file that fails cannot be rolled back on its own. It is an
 * async function, because it awaits the app's hooks: `await importFiles(files)`.
 *
 * @server
 */
export async function importFiles(files: DroppedFile[]): Promise<ImportReport> {
  const report: ImportReport = { files: [], addedCount: 0, skippedCount: 0, refusedCount: 0 };

  for (const file of files) {
    const result = await importFile(file);

    report.files.push(result);
    report.addedCount += result.added.length;
    report.skippedCount += result.skipped.length;
    report.refusedCount += result.imported ? 0 : 1;
  }

  return report;
}
