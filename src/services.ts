import { createHash } from "#crypto";
import { Sql, ValidationError, db, sql } from "@elements/app";
import { payrollHooks, payrollOptions } from "./configure";
import {
  AmountDifference,
  Debit,
  DroppedFile,
  FileReport,
  ImportReport,
  LineCategory,
  NewDebit,
  PayRun,
  PayRunInput,
  PayRunMatch,
  PayRunStatus,
  PayRunSummary,
  PayRunYear,
  PayrollFile,
  PayrollProvider,
  PayrollReport,
  Unmatched,
  WithdrawalKind,
  money,
} from "./models";
import { MAX_FILE_BYTES, TOO_LARGE, readWorkbook } from "./xlsx";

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
  r.label,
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
        and l.category = 'employeeTax'
    ),
    'employerTaxes',
    (
      select coalesce(jsonb_object_agg(l.name, l.amountCents), '{}'::jsonb)
      from payroll.payRunLines l
      where l.payRunId = r.id
        and l.category = 'employerTax'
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
        and l.category = 'employerBenefit'
    ),
    'withdrawals',
    (
      select coalesce(
        jsonb_agg(
          jsonb_build_object('kind', w.kind, 'amountCents', w.amountCents)
          order by arrayPosition(${Object.values(WithdrawalKind)}::text[], w.kind)
        ),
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

/*
 * The one rule for "within the match window": a calendar day is at most
 * matchWindowDays before or after another. day and other are each a date
 * column or a date value.
 */
function withinWindow(day: Sql, other: Sql): Sql {
  const window = payrollOptions().matchWindowDays;

  return sql`${day} between ${other} - ${window}::int and ${other} + ${window}::int`;
}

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
 * The number of stored pay runs.
 *
 * @server
 */
export function countPayRuns(): number {
  return db.query<{ n: number }>`
    select count(*)::int as n
    from payroll.payRuns
  `.firstOrThrow().n;
}

/**
 * The calendar years that have a pay run, the newest first.
 *
 * @server
 */
export function payRunYears(): number[] {
  return db.query<{ year: number }>`
    select distinct extract(year from paidOn)::int as year
    from payroll.payRuns
    order by year desc
  `.all().map((row) => row.year);
}

/**
 * The pay runs paid in one calendar year, the newest pay day first, with the
 * sums of the year. Each run has its totals and notes, and no lines.
 *
 * @server
 */
export function payRunYear(year: number): PayRunYear {
  const payRuns = db.query<PayRunSummary>`
    select
      r.id,
      r.vendor,
      r.paidOn::text as paidOn,
      r.grossCents,
      r.employeeTaxesCents,
      r.employerTaxesCents,
      r.benefitsEmployerCents,
      r.deductionsCents,
      r.netPayCents,
      r.totalCents,
      (
        select coalesce(jsonb_agg(n.note order by n.position), '[]'::jsonb)
        from payroll.payRunNotes n
        where n.payRunId = r.id
      ) as notes,
      r.status
    from payroll.payRuns r
    where r.paidOn >= make_date(${year}::int, 1, 1)
      and r.paidOn < make_date(${year}::int + 1, 1, 1)
    order by
      r.paidOn desc,
      r.id desc
  `.all();

  const sums: PayRunYear = {
    year,
    payRuns,
    grossCents: 0,
    employeeTaxesCents: 0,
    employerTaxesCents: 0,
    benefitsEmployerCents: 0,
    deductionsCents: 0,
    netPayCents: 0,
    totalCents: 0,
  };

  for (const payRun of payRuns) {
    sums.grossCents += payRun.grossCents;
    sums.employeeTaxesCents += payRun.employeeTaxesCents;
    sums.employerTaxesCents += payRun.employerTaxesCents;
    sums.benefitsEmployerCents += payRun.benefitsEmployerCents;
    sums.deductionsCents += payRun.deductionsCents;
    sums.netPayCents += payRun.netPayCents;
    sums.totalCents += payRun.totalCents;
  }

  return sums;
}

/* Debits */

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

/**
 * The most sums `debitsPaying` works out before it stops looking for a set
 * of debits that adds up to a total. Every set of 17 debits or fewer is
 * within it.
 */
export const MAX_MATCH_STEPS = 500_000;

/*
 * The smallest set of debits that adds up to a total, or null when no set
 * does, or undefined when finding out takes more than MAX_MATCH_STEPS sums.
 * Of two sets of the same size it is the one whose first debit comes first
 * in `debits`.
 *
 * It tries no set. It walks the debits from the last to the first, and for
 * each one keeps a map from every amount the debits after it can add up to,
 * no larger than the total, to the fewest debits that make the amount. Two
 * sets with the same amount are one entry, so the work is the number of
 * amounts, never the number of sets, and each entry written is one step.
 */
function smallestSetPaying(totalCents: number, debits: Debit[], steps: { count: number }): Debit[] | null | undefined {
  /* fewest[i] maps an amount to the fewest of the debits from i on that add up to it. */
  const fewest: Map<number, number>[] = new Array(debits.length + 1);

  fewest[debits.length] = new Map([[0, 0]]);

  for (let index = debits.length - 1; index >= 0; index--) {
    const after = fewest[index + 1];
    const amounts = new Map(after);
    const amountCents = debits[index].amountCents;

    steps.count += after.size;

    for (const [sumCents, count] of after) {
      const withDebit = sumCents + amountCents;

      if (withDebit > totalCents) {
        continue;
      }

      const known = amounts.get(withDebit);

      if (known === undefined || count + 1 < known) {
        amounts.set(withDebit, count + 1);
        steps.count++;
      }
    }

    if (steps.count > MAX_MATCH_STEPS) {
      return undefined;
    }

    fewest[index] = amounts;
  }

  if (!fewest[0].has(totalCents)) {
    return null;
  }

  /* The set is read from the first debit on: a debit is in it when the debits after it make up the rest with one debit fewer. */
  const found: Debit[] = [];
  let needCents = totalCents;

  for (let index = 0; index < debits.length && needCents > 0; index++) {
    const count = fewest[index].get(needCents)!;
    const rest = fewest[index + 1].get(needCents - debits[index].amountCents);

    if (rest !== undefined && rest + 1 === count) {
      found.push(debits[index]);
      needCents -= debits[index].amountCents;
    }
  }

  return found;
}

/*
 * One debit for each withdrawal of a pay run, of exactly the withdrawal's
 * amount, or null when a withdrawal has no such debit. Each withdrawal takes
 * the first debit of its amount that no withdrawal before it took.
 */
function debitsOfWithdrawals(withdrawalCents: number[], debits: Debit[]): Debit[] | null {
  const byAmount = new Map<number, Debit[]>();

  for (const debit of debits) {
    const same = byAmount.get(debit.amountCents);

    if (same) {
      same.push(debit);
    }
    else {
      byAmount.set(debit.amountCents, [debit]);
    }
  }

  const found: Debit[] = [];

  for (const amountCents of withdrawalCents) {
    const debit = byAmount.get(amountCents)?.shift();

    if (!debit) {
      return null;
    }

    found.push(debit);
  }

  return found;
}

/**
 * The debits, out of the candidates, that pay a total: one debit of exactly
 * that amount, or else the smallest set of debits that add up to it. A
 * provider may take one run as several debits, such as net pay and taxes on
 * different days. Candidates are tried in the order given, so the caller
 * puts the debits nearest the pay day first.
 *
 * `withdrawalCents` holds the amounts the provider's file says it takes
 * from the bank for the run. When the candidates are so many that the
 * smallest set is not found within MAX_MATCH_STEPS, the answer is one debit
 * of exactly each of those amounts, or null when one of them has no debit.
 * `steps` counts the work done, for a test. It is exported for this
 * package's tests.
 *
 * @server
 */
export function debitsPaying(
  totalCents: number,
  withdrawalCents: number[],
  candidates: Debit[],
  steps: { count: number } = { count: 0 },
): Debit[] | null {
  const exact = candidates.find((debit) => debit.amountCents === totalCents);

  if (exact) {
    return [exact];
  }

  /* Only money leaving the bank adds up to a total. */
  const debits = candidates.filter((debit) => debit.amountCents > 0 && debit.amountCents < totalCents);
  const smallest = smallestSetPaying(totalCents, debits, steps);

  if (smallest !== undefined) {
    return smallest;
  }

  if (withdrawalCents.length < 2) {
    return null;
  }

  return debitsOfWithdrawals(withdrawalCents, debits);
}

/* The unmatched debits posted within the match window of a calendar day, the nearest day first. */
function unmatchedDebitsNear(day: string): Debit[] {
  return db.query<Debit>`
    select ${DEBIT}
    from payroll.debits
    where payRunId is null
      and ${withinWindow(sql`postedOn`, sql`${day}::date`)}
    order by
      abs(postedOn - ${day}::date),
      postedOn,
      id
  `.all();
}

/*
 * Makes the transactions that store pay runs and debits run one after
 * another: the lock is held until the transaction ends. A match reads the
 * waiting pay runs and the unmatched debits and then writes both, so two
 * transactions matching at once go wrong three ways. A pay run and its debit
 * stored at once do not see each other, and both wait for good. Two pay runs
 * with one total both take the one debit. One holds a pay run and needs a
 * debit while the other holds the debit and needs the pay run, and Postgres
 * stops one with "deadlock detected". Every transaction that writes a pay
 * run or a debit calls this first, before it holds any row.
 */
function lockMatching(): void {
  db.query`select pg_advisory_xact_lock(hashtextextended('payroll.matching', 0))`;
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

  const debits = debitsPaying(
    payRun.totalCents,
    payRun.details.withdrawals.map((withdrawal) => withdrawal.amountCents),
    unmatchedDebitsNear(payRun.paidOn),
  );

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
    throw new ValidationError("externalId must be the bank transaction's id, a UUID.");
  }

  if (!Number.isInteger(debit.amountCents) || debit.amountCents === 0) {
    throw new ValidationError("A debit's amount must be a whole number of cents other than 0.");
  }

  if (!DAY.test(debit.postedOn)) {
    throw new ValidationError("A debit's postedOn must be a calendar day such as 2026-12-15.");
  }

  return await db.tx(async () => {
    lockMatching();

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

    const waiting = db.query<PayRun>`
      select ${PAY_RUN}
      from payroll.payRuns r
      where r.status = ${PayRunStatus.Waiting}
        and ${withinWindow(sql`r.paidOn`, sql`${debit.postedOn}::date`)}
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

  /* Each waiting pay run with each unmatched debit posted within the match window of its pay day. */
  const pairs = db.query<{ payRunId: string; debitId: string }>`
    select
      r.id as payRunId,
      d.id as debitId
    from payroll.payRuns r
    join payroll.debits d on d.payRunId is null
      and ${withinWindow(sql`d.postedOn`, sql`r.paidOn`)}
    where r.status = ${PayRunStatus.Waiting}
  `.all();

  /*
   * The debits near each pay run, found by id in two maps. The pairs are
   * walked once and each debit is looked up once, so the work is the number
   * of pairs, not pay runs times debits. The debits of one pay run are put
   * in the order of `debits`.
   */
  const debitById = new Map(debits.map((debit, at): [string, { debit: Debit; at: number }] => [debit.id, { debit, at }]));
  const nearbyOf = new Map<string, { debit: Debit; at: number }[]>();

  for (const pair of pairs) {
    const found = debitById.get(pair.debitId);

    if (!found) {
      continue;
    }

    const list = nearbyOf.get(pair.payRunId);

    if (list) {
      list.push(found);
    }
    else {
      nearbyOf.set(pair.payRunId, [found]);
    }
  }

  const near = new Set<string>();
  const payRunsWithoutDebit: PayRun[] = [];
  const amountDifferences: AmountDifference[] = [];

  for (const payRun of waiting) {
    const nearby = (nearbyOf.get(payRun.id) ?? []).toSorted((a, b) => a.at - b.at).map((each) => each.debit);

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

/*
 * The reason a file is refused for an error thrown while it was read or
 * stored: the text of a ValidationError, which its author wrote for the
 * person who dropped the file. Any other error is thrown on and no word of
 * it is put in the report: a database error, or an error in a provider or in
 * the app's hook, can name tables, queries and values no browser should see.
 */
function reasonOf(error: unknown): string {
  if (error instanceof ValidationError) {
    return error.message;
  }

  throw error;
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

/*
 * The stored pay run an input is, locked until the transaction ends. A run
 * the vendor gives an id is the run with that vendor and id. A run with no
 * vendor id is the run with that vendor, pay day and label. The amounts are
 * not part of it, so a corrected file finds the run it corrects.
 */
function findStored(input: PayRunInput): PayRun {
  const vendorId = input.vendorId || null;

  return db.query<PayRun>`
    select ${PAY_RUN}
    from payroll.payRuns r
    where r.vendor = ${input.vendor}
      and (
        r.vendorId = ${vendorId}::text
        or (
          r.vendorId is null
          and ${vendorId}::text is null
          and r.paidOn = ${input.paidOn}::date
          and r.label is not distinct from ${input.label || null}::text
        )
      )
    for update of r
  `.firstOrThrow();
}

/* A map of line names to cents with its names in order, so two maps with the same lines compare equal. */
function sorted(lines: Record<string, number>): [string, number][] {
  return Object.entries(lines).toSorted(([a], [b]) => a.localeCompare(b));
}

/*
 * Everything a file states about a pay run, as one text. A stored run and an
 * input with the same text are the same run with the same amounts.
 */
function contentOf(payRun: PayRun | PayRunInput): string {
  const details = payRun.details;

  return JSON.stringify([
    payRun.paidOn,
    payRun.periodStartsOn ?? null,
    payRun.periodEndsOn ?? null,
    payRun.grossCents,
    payRun.employeeTaxesCents,
    payRun.employerTaxesCents,
    payRun.benefitsEmployerCents,
    payRun.deductionsCents,
    payRun.netPayCents,
    payRun.totalCents,
    details.employees,
    sorted(details.earnings),
    sorted(details.employeeTaxes),
    sorted(details.employerTaxes),
    sorted(details.deductions),
    sorted(details.employerBenefits),
    details.withdrawals
      .map((withdrawal): [string, number] => [withdrawal.kind, withdrawal.amountCents])
      .toSorted(([a], [b]) => a.localeCompare(b)),
    details.notes,
  ]);
}

/* Writes the lines, withdrawals and notes of a pay run, one insert for each table. */
function insertDetails(payRunId: string, input: PayRunInput): void {
  const categories: LineCategory[] = [];
  const names: string[] = [];
  const amounts: number[] = [];

  for (const [category, lines] of lineMaps(input)) {
    for (const [name, amountCents] of Object.entries(lines)) {
      categories.push(category);
      names.push(name);
      amounts.push(amountCents);
    }
  }

  db.query`
    insert into payroll.payRunLines (
      payRunId,
      category,
      name,
      amountCents
    )
    select
      ${payRunId}::uuid,
      line.category,
      line.name,
      line.amountCents
    from unnest(
      ${categories}::text[],
      ${names}::text[],
      ${amounts}::bigint[]
    ) as line (category, name, amountCents)
  `;

  const withdrawals = input.details.withdrawals;

  db.query`
    insert into payroll.payRunWithdrawals (
      payRunId,
      kind,
      amountCents
    )
    select
      ${payRunId}::uuid,
      withdrawal.kind,
      withdrawal.amountCents
    from unnest(
      ${withdrawals.map((withdrawal) => withdrawal.kind)}::text[],
      ${withdrawals.map((withdrawal) => withdrawal.amountCents)}::bigint[]
    ) as withdrawal (kind, amountCents)
  `;

  db.query`
    insert into payroll.payRunNotes (
      payRunId,
      position,
      note
    )
    select
      ${payRunId}::uuid,
      note.position - 1,
      note.note
    from unnest(${input.details.notes}::text[]) with ordinality as note (note, position)
  `;
}

/*
 * Changes a stored pay run to the amounts an input gives it, and reports the
 * change to the app's onPayRunChanged hook. The row keeps its id. It throws
 * when the change cannot be made without leaving the app's records wrong.
 */
async function changePayRun(stored: PayRun, input: PayRunInput, fileId: string | null): Promise<PayRun> {
  const hooks = payrollHooks();

  if (stored.status === PayRunStatus.Matched && stored.totalCents !== input.totalCents) {
    throw new ValidationError(
      `The pay run of ${stored.paidOn} is matched to bank debits of ${money(stored.totalCents)}, and the file gives it a total of ${money(input.totalCents)}.`,
    );
  }

  if (hooks.onPayRun && !hooks.onPayRunChanged) {
    throw new ValidationError(
      `@elements/payroll: the file changes the pay run of ${stored.paidOn}, which is already imported. Pass an onPayRunChanged function to payroll.configure() so the app can correct what it recorded for the run.`,
    );
  }

  db.query`
    update payroll.payRuns
    set
      fileId = ${fileId}::uuid,
      paidOn = ${input.paidOn}::date,
      periodStartsOn = ${input.periodStartsOn ?? null}::date,
      periodEndsOn = ${input.periodEndsOn ?? null}::date,
      employees = ${input.details.employees},
      grossCents = ${input.grossCents},
      employeeTaxesCents = ${input.employeeTaxesCents},
      employerTaxesCents = ${input.employerTaxesCents},
      benefitsEmployerCents = ${input.benefitsEmployerCents},
      deductionsCents = ${input.deductionsCents},
      netPayCents = ${input.netPayCents},
      totalCents = ${input.totalCents}
    where id = ${stored.id}
  `;

  db.query`
    delete from payroll.payRunLines
    where payRunId = ${stored.id}
  `;

  db.query`
    delete from payroll.payRunWithdrawals
    where payRunId = ${stored.id}
  `;

  db.query`
    delete from payroll.payRunNotes
    where payRunId = ${stored.id}
  `;

  insertDetails(stored.id, input);

  const payRun = findPayRun(stored.id);

  if (hooks.onPayRunChanged) {
    await hooks.onPayRunChanged(payRun, stored);
  }

  return await matchPayRun(payRun);
}

/*
 * What storing one pay run did. isNew is true when the run was not stored
 * before. isChanged is true when it was stored with other amounts, which
 * this call replaced. Both are false when it was stored with the same amounts.
 */
interface Recorded {
  payRun: PayRun;
  isNew: boolean;
  isChanged: boolean;
}

/*
 * Stores a pay run with its lines, withdrawals and notes, reports it to the
 * app's onPayRun hook, then matches it to the bank debits that are already
 * there. A run already stored with the same amounts is returned as it is and
 * nothing is written. A run already stored with other amounts is changed to
 * the input's. written holds the ids of the runs the caller's file has
 * given so far: a file that gives one run two sets of amounts is refused.
 * The caller holds the transaction.
 */
async function storePayRun(input: PayRunInput, fileId: string | null, written: Set<string>): Promise<Recorded> {
  const inserted = db.query<{ id: string }>`
    insert into payroll.payRuns (
      fileId,
      vendor,
      vendorId,
      label,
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
      ${input.label || null}::text,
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
    on conflict do nothing
    returning id
  `.first();

  if (!inserted) {
    const stored = findStored(input);

    if (contentOf(stored) === contentOf(input)) {
      written.add(stored.id);

      return { payRun: stored, isNew: false, isChanged: false };
    }

    if (written.has(stored.id)) {
      throw new ValidationError(`The file has the pay run of ${input.paidOn} twice, with different amounts.`);
    }

    written.add(stored.id);

    return { payRun: await changePayRun(stored, input, fileId), isNew: false, isChanged: true };
  }

  written.add(inserted.id);
  insertDetails(inserted.id, input);

  const payRun = findPayRun(inserted.id);
  const hook = payrollHooks().onPayRun;

  if (hook) {
    await hook(payRun);
  }

  return { payRun: await matchPayRun(payRun), isNew: true, isChanged: false };
}

/**
 * Records a pay run that comes from no file, such as one the app builds for
 * its demo data. It stores the run with its lines, withdrawals and notes,
 * calls the app's onPayRun hook inside the same `db.tx()`, and matches the
 * run to the bank debits already reported. `importFiles` stores each run of
 * a file the same way.
 *
 * A pay run is stored once. A run with a `vendorId` is the stored run with
 * that vendor and id. A run with none is the stored run with that vendor,
 * pay day and label. A run already stored with the same amounts is returned
 * with `isNew` and `isChanged` false, and no hook is called. A run already
 * stored with other amounts is changed to the new amounts under the same
 * id, the app's onPayRunChanged hook is called inside the same `db.tx()`,
 * and `isChanged` is true.
 *
 * It throws a ValidationError when the run cannot be stored, and when the
 * stored run is matched to bank debits and the new total differs. It throws
 * a ValidationError too when the amounts differ and the app passed `onPayRun` with no
 * `onPayRunChanged`. It is an async function, because it awaits the app's
 * hooks: `await recordPayRun(input)`.
 *
 * @server
 */
export async function recordPayRun(
  input: PayRunInput,
): Promise<{ payRun: PayRun; isNew: boolean; isChanged: boolean }> {
  const problem = problemWith(input);

  if (problem !== null) {
    throw new ValidationError(problem);
  }

  return await db.tx(async () => {
    lockMatching();

    return await storePayRun(input, null, new Set<string>());
  });
}

/* Files */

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
  return { name, imported: false, reason, vendor, report, added: [], changed: [], skipped: [] };
}

/* The ids of the pay runs one file added, the ones it changed and the ones it found already imported. */
interface StoredFile {
  added: string[];
  changed: string[];
  skipped: string[];
}

/*
 * The text the pay runs of a file are ordered by when they are stored: the
 * columns of the unique index of payroll.payRuns the run is found by. A run
 * the vendor gives an id has its vendor and that id. A run with none has its
 * vendor, pay day and label.
 */
function storeKeyOf(input: PayRunInput): string {
  if (input.vendorId) {
    return JSON.stringify([input.vendor, input.vendorId, "", ""]);
  }

  return JSON.stringify([input.vendor, "", input.paidOn, input.label || ""]);
}

/*
 * Stores one file and its pay runs in one transaction. The file's row is
 * written first, so each new run names it. A throw from the app's onPayRun
 * or onPayRunChanged hook rolls back the file and every run of it.
 *
 * The runs are stored in the order of their keys, not of the file's lines.
 * Storing a run locks it until the transaction ends, so two files with the
 * same runs in different orders, stored at the same time in the order of
 * their lines, would each wait for a run the other holds. The ids are
 * returned in the order of the file's lines.
 */
async function storeFile(file: DroppedFile, vendor: string, read: PayrollReport): Promise<StoredFile> {
  return await db.tx(async () => {
    lockMatching();

    const stored: StoredFile = { added: [], changed: [], skipped: [] };
    const fileId = fileIdOf(file, vendor, read.report);
    const written = new Set<string>();
    const results: Recorded[] = [];

    const order = read.payRuns
      .map((input, at) => ({ at, key: storeKeyOf(input) }))
      .toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.at - b.at));

    for (const { at } of order) {
      results[at] = await storePayRun(read.payRuns[at], fileId, written);
    }

    for (const recorded of results) {
      if (recorded.isNew) {
        stored.added.push(recorded.payRun.id);
      }
      else if (recorded.isChanged) {
        stored.changed.push(recorded.payRun.id);
      }
      else {
        stored.skipped.push(recorded.payRun.id);
      }
    }

    return stored;
  });
}

/* Each pay run of a list of ids with the bank debits matched to it, in the order of the ids. */
function matchesOf(payRunIds: string[]): PayRunMatch[] {
  if (payRunIds.length === 0) {
    return [];
  }

  const payRuns = db.query<PayRun>`
    select ${PAY_RUN}
    from payroll.payRuns r
    where r.id = any(${payRunIds}::uuid[])
  `.all();

  const debits = db.query<Debit>`
    select ${DEBIT}
    from payroll.debits
    where payRunId = any(${payRunIds}::uuid[])
    order by
      postedOn,
      id
  `.all();

  /* Each pay run and its debits are found by id in a map, so the work is the number of rows read. */
  const payRunById = new Map(payRuns.map((payRun): [string, PayRun] => [payRun.id, payRun]));
  const debitsOfRun = new Map<string, Debit[]>();

  for (const debit of debits) {
    const list = debitsOfRun.get(debit.payRunId!);

    if (list) {
      list.push(debit);
    }
    else {
      debitsOfRun.set(debit.payRunId!, [debit]);
    }
  }

  return payRunIds.map((id) => {
    const payRun = payRunById.get(id)!;

    return {
      payRun,
      matched: payRun.status !== PayRunStatus.Waiting,
      debits: debitsOfRun.get(id) ?? [],
    };
  });
}

/** The most characters of a file's name that are stored in payroll.files.name and shown in a report: 255. */
export const MAX_FILE_NAME_LENGTH = 255;

/**
 * A file's name as it is stored and shown. The name comes from the browser
 * and is only ever text: it is never a path, and no file is opened or
 * written under it. Control characters and the path separators "/" and "\"
 * are left out, and the name ends at MAX_FILE_NAME_LENGTH characters. Each
 * character of the name is read once, and the walk stops when 255 are kept.
 * A value that is not text is the empty name.
 *
 * @server
 */
export function fileNameOf(name: string): string {
  let kept = "";

  if (typeof name !== "string") {
    return kept;
  }

  for (let at = 0; at < name.length && kept.length < MAX_FILE_NAME_LENGTH; at++) {
    const code = name.charCodeAt(at);

    /* The control characters are below the space, and from DEL through the end of the second control block. */
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || name[at] === "/" || name[at] === "\\") {
      continue;
    }

    kept += name[at];
  }

  return kept;
}

async function importFile(file: DroppedFile): Promise<FileReport> {
  const providers = payrollHooks().providers ?? [];

  if (providers.length === 0) {
    return refused(file.name, "No payroll provider is set up, so no file can be read.");
  }

  /* The length is checked before a byte of the file is read. */
  if (file.bytes.length > MAX_FILE_BYTES) {
    return refused(file.name, TOO_LARGE);
  }

  let payrollFile: PayrollFile;

  try {
    payrollFile = toPayrollFile(file);
  }
  catch (error) {
    return refused(file.name, reasonOf(error));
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
    return refused(file.name, reasonOf(error), provider.vendor);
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
    return refused(file.name, reasonOf(error), provider.vendor, read.report);
  }

  return {
    name: file.name,
    imported: true,
    reason: null,
    vendor: provider.vendor,
    report: read.report,
    added: matchesOf(stored.added),
    changed: matchesOf(stored.changed),
    skipped: matchesOf(stored.skipped),
  };
}

/**
 * Imports files downloaded from payroll providers, as they were downloaded.
 * For each file it finds the configured provider that recognizes it and
 * stores the pay runs the provider reads from it. A pay run already imported
 * with the same amounts is skipped, so importing a file twice, or two files
 * that overlap, changes nothing. A pay run already imported with other
 * amounts, as in a corrected export, is changed to the file's amounts under
 * the same id and reported to the app's onPayRunChanged hook, so a pay run
 * is never stored twice. `recordPayRun` says how a stored run is found. A
 * file no provider recognizes, one its provider cannot read, or one whose
 * change cannot be made is refused with the reason and nothing from it is
 * stored.
 *
 * Each file is stored in its own `db.tx()`. Call it outside a transaction:
 * inside one, a file that fails cannot be rolled back on its own. It is an
 * async function, because it awaits the app's hooks: `await importFiles(files)`.
 *
 * @server
 */
export async function importFiles(files: DroppedFile[]): Promise<ImportReport> {
  const report: ImportReport = { files: [], addedCount: 0, changedCount: 0, skippedCount: 0, refusedCount: 0 };

  for (const file of files) {
    /* The name the browser sent is cleaned once, here, so the stored row, the provider and the report all have the same text. */
    const result = await importFile({ name: fileNameOf(file.name), bytes: file.bytes });

    report.files.push(result);
    report.addedCount += result.added.length;
    report.changedCount += result.changed.length;
    report.skippedCount += result.skipped.length;
    report.refusedCount += result.imported ? 0 : 1;
  }

  return report;
}
