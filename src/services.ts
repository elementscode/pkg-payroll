import { createHash } from "#crypto";
import { ValidationError, db, sql } from "@elements/app";
import { payrollHooks, payrollOptions } from "./configure";
import {
  AmountDifference,
  Debit,
  DroppedFile,
  FileReport,
  ImportReport,
  ImportedFile,
  LineCategory,
  NewDebit,
  PayRun,
  PayRunInput,
  PayRunMatch,
  PayRunStatus,
  PayRunYear,
  PayrollFile,
  PayrollProvider,
  PayrollReport,
  Unmatched,
  daysBetween,
} from "./models";
import { readWorkbook } from "./xlsx";

/*
 * The columns of a pay run from payroll.payRuns as r, with each date as a
 * calendar day in text. details is built from the run's rows in
 * payroll.payRunLines, payroll.payRunWithdrawals and payroll.payRunNotes: one
 * map of name to cents for each line category, the withdrawals in the order
 * of their kinds, and the notes in their order.
 */
const PAY_RUN = sql`
  r.id,
  r.fileId,
  r.vendor,
  r.vendorId,
  r.paidOn::text as paidOn,
  r.periodStartsOn::text as periodStartsOn,
  r.periodEndsOn::text as periodEndsOn,
  r.grossCents,
  r.employeeTaxesCents,
  r.employerTaxesCents,
  r.benefitsEmployerCents,
  r.deductionsCents,
  r.netPayCents,
  r.totalCents,
  jsonb_build_object(
    'employees',
    r.employees,
    'earnings',
    (
      select coalesce(jsonb_object_agg(l.name, l.amountCents), '{}'::jsonb)
      from payroll.payRunLines l
      where l.payRunId = r.id
        and l.category = 'earning'
    ),
    'employeeTaxes',
    (
      select coalesce(jsonb_object_agg(l.name, l.amountCents), '{}'::jsonb)
      from payroll.payRunLines l
      where l.payRunId = r.id
        and l.category = 'employee_tax'
    ),
    'employerTaxes',
    (
      select coalesce(jsonb_object_agg(l.name, l.amountCents), '{}'::jsonb)
      from payroll.payRunLines l
      where l.payRunId = r.id
        and l.category = 'employer_tax'
    ),
    'deductions',
    (
      select coalesce(jsonb_object_agg(l.name, l.amountCents), '{}'::jsonb)
      from payroll.payRunLines l
      where l.payRunId = r.id
        and l.category = 'deduction'
    ),
    'employerBenefits',
    (
      select coalesce(jsonb_object_agg(l.name, l.amountCents), '{}'::jsonb)
      from payroll.payRunLines l
      where l.payRunId = r.id
        and l.category = 'employer_benefit'
    ),
    'withdrawals',
    (
      select coalesce(
        jsonb_agg(jsonb_build_object('kind', w.kind, 'amountCents', w.amountCents) order by w.kind),
        '[]'::jsonb
      )
      from payroll.payRunWithdrawals w
      where w.payRunId = r.id
    ),
    'notes',
    (
      select coalesce(jsonb_agg(n.note order by n.position), '[]'::jsonb)
      from payroll.payRunNotes n
      where n.payRunId = r.id
    )
  ) as details,
  r.matchedAt,
  r.status
`;

const DEBIT = sql`
  id,
  externalId,
  postedOn::text as postedOn,
  amountCents,
  description,
  payRunId
`;

const FILE = sql`
  id,
  name,
  sha256,
  vendor,
  report,
  createdAt
`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Pay runs */

/**
 * Every pay run, the newest pay day first.
 *
 * @server
 */
export function listPayRuns(): PayRun[] {
  return db.query<PayRun>`
    select ${PAY_RUN}
    from payroll.payRuns r
    order by
      r.paidOn desc,
      r.id desc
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
    from payroll.payRuns r
    where r.id = ${id}
  `.firstOrThrow(`No pay run has the id ${id}.`);
}

/**
 * The pay runs grouped by the calendar year they were paid in, the newest
 * year first, each year with the sums of its runs.
 *
 * @server
 */
export function payRunsByYear(): PayRunYear[] {
  const years: PayRunYear[] = [];

  for (const payRun of listPayRuns()) {
    const year = Number(payRun.paidOn.slice(0, 4));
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
    where payRunId = ${payRunId}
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
    matched: payRun.status !== PayRunStatus.Waiting,
    debits: debitsOf(payRunId),
  };
}

/* Matching */

/*
 * The debits, out of the candidates, that pay a total: one debit of exactly
 * that amount, or else the smallest set of debits that add up to it. A
 * provider may take one run as several debits, such as net pay and taxes on
 * different days. Candidates are tried in the order given, so the caller
 * puts the debits nearest the pay day first.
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
    where payRunId is null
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
  if (payRun.status !== PayRunStatus.Waiting) {
    return payRun;
  }

  const debits = debitsPaying(payRun.totalCents, unmatchedDebitsNear(payRun.paidOn));

  if (!debits) {
    return payRun;
  }

  for (const debit of debits) {
    db.query`
      update payroll.debits
      set payRunId = ${payRun.id}
      where id = ${debit.id}
    `;

    debit.payRunId = payRun.id;
  }

  /* status is a generated column: a run with a matchedAt is matched. */
  const matched = db.query<PayRun>`
    update payroll.payRuns r
    set matchedAt = now()
    where r.id = ${payRun.id}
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
 * `externalId` is the app's id for the bank transaction, a uuid. Reporting
 * the same `externalId` again changes nothing and returns the stored debit.
 *
 * A debit matches a pay run when its amount is the run's total and it posted
 * within `matchWindowDays` of the day the run was paid. Several debits match
 * one run when they add up to its total within that window. It is an async
 * function, because it awaits the app's onMatched hook: `await reportDebit(debit)`.
 *
 * @server
 */
export async function reportDebit(debit: NewDebit): Promise<Debit> {
  if (!UUID.test(debit.externalId)) {
    throw new ValidationError("A debit's externalId must be a uuid.");
  }

  if (!Number.isInteger(debit.amountCents) || debit.amountCents === 0) {
    throw new ValidationError("A debit's amount must be a whole number of cents other than 0.");
  }

  if (!DAY.test(debit.postedOn)) {
    throw new ValidationError("A debit's postedOn must be a calendar day such as 2026-12-15.");
  }

  return await db.tx(async () => {
    const inserted = db.query<Debit>`
      insert into payroll.debits (
        externalId,
        postedOn,
        amountCents,
        description
      ) values (
        ${debit.externalId}::uuid,
        ${debit.postedOn}::date,
        ${debit.amountCents},
        ${debit.description || null}::text
      )
      on conflict (externalId) do nothing
      returning ${DEBIT}
    `.first();

    if (!inserted) {
      return findDebitByExternalId(debit.externalId);
    }

    const window = payrollOptions().matchWindowDays;

    const waiting = db.query<PayRun>`
      select ${PAY_RUN}
      from payroll.payRuns r
      where r.status = ${PayRunStatus.Waiting}
        and r.paidOn between ${debit.postedOn}::date - ${window}::int and ${debit.postedOn}::date + ${window}::int
      order by
        abs(r.paidOn - ${debit.postedOn}::date),
        r.paidOn,
        r.id
    `.all();

    for (const payRun of waiting) {
      await matchPayRun(payRun);

      const stored = findDebit(inserted.id);

      if (stored.payRunId) {
        return stored;
      }
    }

    return inserted;
  });
}

/**
 * The bank debit with payroll's own id for it.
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
 * The bank debit with the id the app gave it in `reportDebit`.
 *
 * @server
 */
export function findDebitByExternalId(externalId: string): Debit {
  return db.query<Debit>`
    select ${DEBIT}
    from payroll.debits
    where externalId = ${externalId}::uuid
  `.firstOrThrow(`No debit has the external id ${externalId}.`);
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
    from payroll.payRuns r
    where r.status = ${PayRunStatus.Waiting}
    order by
      r.paidOn desc,
      r.id desc
  `.all();

  const debits = db.query<Debit>`
    select ${DEBIT}
    from payroll.debits
    where payRunId is null
    order by
      postedOn desc,
      id
  `.all();

  const near = new Set<string>();
  const payRunsWithoutDebit: PayRun[] = [];
  const amountDifferences: AmountDifference[] = [];

  for (const payRun of waiting) {
    const nearby = debits.filter((debit) => Math.abs(daysBetween(payRun.paidOn, debit.postedOn)) <= window);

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

/* The five maps of a pay run's details, each with the category its lines are stored under. */
function lineMaps(input: PayRunInput): [LineCategory, Record<string, number>][] {
  return [
    [LineCategory.Earning, input.details.earnings],
    [LineCategory.EmployeeTax, input.details.employeeTaxes],
    [LineCategory.EmployerTax, input.details.employerTaxes],
    [LineCategory.Deduction, input.details.deductions],
    [LineCategory.EmployerBenefit, input.details.employerBenefits],
  ];
}

/* Why a pay run cannot be stored, or null when it can. */
function problemWith(input: PayRunInput): string | null {
  const amounts = [
    input.grossCents,
    input.employeeTaxesCents,
    input.employerTaxesCents,
    input.benefitsEmployerCents,
    input.deductionsCents,
    input.netPayCents,
    input.totalCents,
  ];

  if (input.vendor === "") {
    return "A pay run has no vendor.";
  }

  if (!DAY.test(input.paidOn)) {
    return "A pay run has no pay date.";
  }

  for (const [, lines] of lineMaps(input)) {
    amounts.push(...Object.values(lines));
  }

  const withdrawals = input.details.withdrawals;
  let withdrawnCents = 0;

  for (const withdrawal of withdrawals) {
    amounts.push(withdrawal.amountCents);
    withdrawnCents += withdrawal.amountCents;
  }

  if (amounts.some((cents) => !Number.isInteger(cents))) {
    return `The pay run of ${input.paidOn} has an amount that is not a whole number of cents.`;
  }

  if (new Set(withdrawals.map((withdrawal) => withdrawal.kind)).size !== withdrawals.length) {
    return `The pay run of ${input.paidOn} has two withdrawals of the same kind.`;
  }

  if (withdrawals.length > 0 && withdrawnCents !== input.totalCents) {
    return `The withdrawals of the pay run of ${input.paidOn} do not add up to its total.`;
  }

  return null;
}

/* The pay run already stored for an input: the same vendor, pay day, total and vendor id. */
function findRecorded(input: PayRunInput): PayRun {
  return db.query<PayRun>`
    select ${PAY_RUN}
    from payroll.payRuns r
    where r.vendor = ${input.vendor}
      and r.paidOn = ${input.paidOn}::date
      and r.totalCents = ${input.totalCents}
      and r.vendorId is not distinct from ${input.vendorId || null}::text
  `.firstOrThrow();
}

/* What storing one pay run did. isNew is false when the run was already stored. */
interface Recorded {
  payRun: PayRun;
  isNew: boolean;
}

/*
 * Stores a pay run with its lines, withdrawals and notes, reports it to the
 * app's onPayRun hook, then matches it to the bank debits that are already
 * there. A run already stored is returned as it is and nothing is written.
 * The caller holds the transaction.
 */
async function storePayRun(input: PayRunInput, fileId: string | null): Promise<Recorded> {
  const inserted = db.query<{ id: string }>`
    insert into payroll.payRuns (
      fileId,
      vendor,
      vendorId,
      paidOn,
      periodStartsOn,
      periodEndsOn,
      employees,
      grossCents,
      employeeTaxesCents,
      employerTaxesCents,
      benefitsEmployerCents,
      deductionsCents,
      netPayCents,
      totalCents
    ) values (
      ${fileId}::uuid,
      ${input.vendor},
      ${input.vendorId || null}::text,
      ${input.paidOn}::date,
      ${input.periodStartsOn ?? null}::date,
      ${input.periodEndsOn ?? null}::date,
      ${input.details.employees},
      ${input.grossCents},
      ${input.employeeTaxesCents},
      ${input.employerTaxesCents},
      ${input.benefitsEmployerCents},
      ${input.deductionsCents},
      ${input.netPayCents},
      ${input.totalCents}
    )
    on conflict (vendor, paidOn, totalCents, vendorId) do nothing
    returning id
  `.first();

  if (!inserted) {
    return { payRun: findRecorded(input), isNew: false };
  }

  for (const [category, lines] of lineMaps(input)) {
    for (const [name, amountCents] of Object.entries(lines)) {
      db.query`
        insert into payroll.payRunLines (
          payRunId,
          category,
          name,
          amountCents
        ) values (
          ${inserted.id},
          ${category},
          ${name},
          ${amountCents}
        )
      `;
    }
  }

  for (const withdrawal of input.details.withdrawals) {
    db.query`
      insert into payroll.payRunWithdrawals (
        payRunId,
        kind,
        amountCents
      ) values (
        ${inserted.id},
        ${withdrawal.kind},
        ${withdrawal.amountCents}
      )
    `;
  }

  input.details.notes.forEach((note, position) => {
    db.query`
      insert into payroll.payRunNotes (
        payRunId,
        position,
        note
      ) values (
        ${inserted.id},
        ${position},
        ${note}
      )
    `;
  });

  const payRun = findPayRun(inserted.id);
  const hook = payrollHooks().onPayRun;

  if (hook) {
    await hook(payRun);
  }

  return { payRun: await matchPayRun(payRun), isNew: true };
}

/**
 * Records a pay run that comes from no file, such as one the app builds for
 * its demo data. It stores the run with its lines, withdrawals and notes,
 * calls the app's onPayRun hook inside the same `db.tx()`, and matches the
 * run to the bank debits already reported. A run already recorded (the same
 * vendor, pay day, total and vendor id) is returned as it is stored with
 * `isNew` false, and the hook is not called again. `importFiles` stores each
 * run of a file the same way.
 *
 * It throws a ValidationError when the run cannot be stored. It is an async
 * function, because it awaits the app's hooks: `await recordPayRun(input)`.
 *
 * @server
 */
export async function recordPayRun(input: PayRunInput): Promise<{ payRun: PayRun; isNew: boolean }> {
  const problem = problemWith(input);

  if (problem !== null) {
    throw new ValidationError(problem);
  }

  return await db.tx(async () => {
    return await storePayRun(input, null);
  });
}

/* Files */

/**
 * Every imported file, the newest first.
 *
 * @server
 */
export function listFiles(): ImportedFile[] {
  return db.query<ImportedFile>`
    select ${FILE}
    from payroll.files
    order by
      createdAt desc,
      id desc
  `.all();
}

/**
 * The imported file with an id, such as a pay run's `fileId`.
 *
 * @server
 */
export function findFile(id: string): ImportedFile {
  return db.query<ImportedFile>`
    select ${FILE}
    from payroll.files
    where id = ${id}
  `.firstOrThrow(`No file has the id ${id}.`);
}

/*
 * The id of the stored file with these bytes. The file is inserted the first
 * time its bytes are imported. The same bytes again are the same row.
 */
function fileIdOf(file: DroppedFile, vendor: string, report: string): string {
  const sha256 = createHash("sha256").update(file.bytes).digest("hex");

  const inserted = db.query<{ id: string }>`
    insert into payroll.files (
      name,
      sha256,
      vendor,
      report
    ) values (
      ${file.name},
      ${sha256},
      ${vendor},
      ${report}
    )
    on conflict (sha256) do nothing
    returning id
  `.first();

  if (inserted) {
    return inserted.id;
  }

  return db.query<{ id: string }>`
    select id
    from payroll.files
    where sha256 = ${sha256}
  `.firstOrThrow().id;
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

function refused(name: string, reason: string, vendor: string | null = null, report: string | null = null): FileReport {
  return { name, imported: false, reason, vendor, report, added: [], skipped: [] };
}

/* The ids of the pay runs one file added and the ones it found already imported. */
interface StoredFile {
  added: string[];
  skipped: string[];
}

/*
 * Stores one file and its pay runs in one transaction. The file's row is
 * written first, so each new run names it. A throw from the app's onPayRun
 * hook rolls back the file and every run of it.
 */
async function storeFile(file: DroppedFile, vendor: string, read: PayrollReport): Promise<StoredFile> {
  return await db.tx(async () => {
    const stored: StoredFile = { added: [], skipped: [] };
    const fileId = fileIdOf(file, vendor, read.report);

    for (const input of read.payRuns) {
      const recorded = await storePayRun(input, fileId);

      if (recorded.isNew) {
        stored.added.push(recorded.payRun.id);
      }
      else {
        stored.skipped.push(recorded.payRun.id);
      }
    }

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
    const names = providers.map((each) => each.vendor).join(", ");

    return refused(file.name, `The file is not a payroll export this app reads. It reads exports from: ${names}.`);
  }

  let read: PayrollReport;

  try {
    read = provider.read(payrollFile);
  }
  catch (error) {
    return refused(file.name, messageOf(error), provider.vendor);
  }

  if (read.payRuns.length === 0) {
    return refused(file.name, "The file has no pay runs.", provider.vendor, read.report);
  }

  for (const input of read.payRuns) {
    const problem = problemWith(input);

    if (problem !== null) {
      return refused(file.name, problem, provider.vendor, read.report);
    }
  }

  let stored: StoredFile;

  try {
    stored = await storeFile(file, provider.vendor, read);
  }
  catch (error) {
    return refused(file.name, messageOf(error), provider.vendor, read.report);
  }

  const result: FileReport = {
    name: file.name,
    imported: true,
    reason: null,
    vendor: provider.vendor,
    report: read.report,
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
 * (the same vendor, pay day, total and vendor id) is skipped, so importing a file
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
