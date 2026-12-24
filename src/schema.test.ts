import { test, equal, db } from "@elements/app";
import { configure } from "./configure";
import { LineCategory, PayRun, PayRunInput, PayRunStatus, WithdrawalKind } from "./models";
import { findDebitByExternalId, findPayRun, recordPayRun, reportDebit } from "./services";
import { bankId } from "./testing";

/* A pay run of an invented vendor, paid in 2033, which no other test file uses. */
function input(changes: Partial<PayRunInput> = {}): PayRunInput {
  return {
    vendor: "acme",
    paidOn: "2033-05-14",
    periodStartsOn: "2033-05-01",
    periodEndsOn: "2033-05-14",
    grossCents: 800000,
    employeeTaxesCents: 150000,
    employerTaxesCents: 50000,
    benefitsEmployerCents: 20000,
    deductionsCents: 30000,
    netPayCents: 620000,
    totalCents: 820000,
    details: {
      employees: 3,
      earnings: { Regular: 700000, Bonus: 100000 },
      employeeTaxes: { "Federal Income Tax": 150000 },
      employerTaxes: { "Social Security": 50000 },
      deductions: { "Retirement Plan": 30000 },
      employerBenefits: { "Retirement Plan": 20000 },
      withdrawals: [
        { kind: WithdrawalKind.NetPay, amountCents: 620000 },
        { kind: WithdrawalKind.Taxes, amountCents: 200000 },
      ],
      notes: ["The first note.", "The second note."],
    },
    ...changes,
  };
}

/** The message of the error the call throws, or "" when it throws none. */
async function errorOf(call: () => unknown): Promise<string> {
  try {
    await call();
  }
  catch (error) {
    return (error as Error).message;
  }

  return "";
}

/* The id of a stored pay run with no lines, withdrawals or notes. */
async function bareRun(): Promise<string> {
  const details = { ...input().details, earnings: {}, employeeTaxes: {}, employerTaxes: {}, deductions: {}, employerBenefits: {}, withdrawals: [], notes: [] };

  return (await recordPayRun(input({ details }))).payRun.id;
}

/* Inserts a pay run of the vendor acme with no lines, straight into the table. */
function insertRun(vendorId: string | null, label: string | null, paidOn: string, totalCents: number): void {
  db.query`
    insert into payroll.payRuns (
      vendor,
      vendorId,
      label,
      paidOn,
      employees,
      grossCents,
      employeeTaxesCents,
      employerTaxesCents,
      benefitsEmployerCents,
      deductionsCents,
      netPayCents,
      totalCents
    ) values (
      'acme',
      ${vendorId}::text,
      ${label}::text,
      ${paidOn}::date,
      1,
      0,
      0,
      0,
      0,
      0,
      0,
      ${totalCents}
    )
  `;
}

/*
 * Each column that holds one of a list of values: the column, its check
 * constraint under the name Postgres stores, which is the migration's name
 * in snake_case, and the TypeScript enum that is the list.
 */
const VALUE_COLUMNS = [
  {
    column: "payroll.payRuns.status",
    constraint: "pay_runs_status_check",
    values: Object.values(PayRunStatus) as string[],
  },
  {
    column: "payroll.payRunLines.category",
    constraint: "pay_run_lines_category_check",
    values: Object.values(LineCategory) as string[],
  },
  {
    column: "payroll.payRunWithdrawals.kind",
    constraint: "pay_run_withdrawals_kind_check",
    values: Object.values(WithdrawalKind) as string[],
  },
];

/*
 * The values each check constraint of the package's tables allows, by the
 * constraint's stored name, in the order the migration lists them. The
 * tables are named in the query, because Elements converts a name written
 * in the SQL and passes a ${} value as it is.
 */
function allowedValues(): Record<string, string[]> {
  const rows = db.query<{ name: string; definition: string }>`
    select
      held.conname as name,
      pg_get_constraintdef(held.oid) as definition
    from pg_constraint as held
    where
      held.contype = 'c'
      and held.conrelid in (
        'payroll.payRuns'::regclass,
        'payroll.payRunLines'::regclass,
        'payroll.payRunWithdrawals'::regclass
      )
  `.all();

  const allowed: Record<string, string[]> = {};

  for (const row of rows) {
    allowed[row.name] = [...row.definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((found) => found[1]);
  }

  return allowed;
}

test("payroll schema", () => {
  test("each check constraint allows exactly the values of its TypeScript enum", () => {
    const constraints = allowedValues();

    for (const each of VALUE_COLUMNS) {
      const allowed = constraints[each.constraint] ?? [];
      const where = `${each.column} (${each.constraint})`;

      for (const value of each.values) {
        equal(allowed.includes(value), true, `${where} does not allow "${value}", a value of the enum`);
      }

      for (const value of allowed) {
        equal(each.values.includes(value), true, `${where} allows "${value}", which the enum does not have`);
      }

      equal(allowed, each.values, `${where} lists its values in another order than the enum`);
    }
  });

  test("recordPayRun stores a pay run with no file and reads its details from the child tables", async () => {
    const seen: PayRun[] = [];

    configure({}, { onPayRun: (payRun) => { seen.push(payRun); } });

    const { payRun, isNew } = await recordPayRun(input({ vendorId: "run-7" }));

    equal(isNew, true);
    equal(payRun.fileId, null);
    equal(payRun.vendor, "acme");
    equal(payRun.vendorId, "run-7");
    equal(payRun.paidOn, "2033-05-14");
    equal(payRun.periodStartsOn, "2033-05-01");
    equal(payRun.periodEndsOn, "2033-05-14");
    equal(payRun.status, PayRunStatus.Waiting);
    equal(payRun.details, input().details);
    equal(findPayRun(payRun.id).details, input().details);
    equal(seen.map((each) => each.id), [payRun.id]);
    equal(seen[0].details.notes, ["The first note.", "The second note."]);
  });

  test("recordPayRun returns the stored pay run the second time and calls onPayRun once", async () => {
    let calls = 0;

    configure({}, { onPayRun: () => { calls++; } });

    const first = await recordPayRun(input());
    const again = await recordPayRun(input());
    const other = await recordPayRun(input({ vendorId: "run-8" }));

    equal(first.isNew, true);
    equal(first.payRun.vendorId, null);
    equal(again.isNew, false);
    equal(again.payRun.id, first.payRun.id);
    equal(other.isNew, true);
    equal(calls, 2);
  });

  test("recordPayRun matches the run to a debit reported before it", async () => {
    configure({}, {});

    await reportDebit({ externalId: bankId(31), postedOn: "2033-05-15", amountCents: 820000 });

    const { payRun } = await recordPayRun(input());

    equal(payRun.status, PayRunStatus.Matched);
    equal(findDebitByExternalId(bankId(31)).payRunId, payRun.id);
    equal(findDebitByExternalId(bankId(31)).description, null);
  });

  test("recordPayRun refuses withdrawals that do not add up to the total", async () => {
    configure({}, {});

    const details = { ...input().details, withdrawals: [{ kind: WithdrawalKind.NetPay, amountCents: 1 }] };

    equal(await errorOf(() => recordPayRun(input({ details }))), "The withdrawals of the pay run of 2033-05-14 do not add up to its total.");
    equal(await errorOf(() => recordPayRun(input({ paidOn: "5/14/2033" }))), "A pay run has no pay date.");
    equal(await errorOf(() => recordPayRun(input({ vendor: "" }))), "A pay run has no vendor.");
  });

  test("the status of a pay run is waiting, matched or none, from its total and its matchedAt", async () => {
    configure({}, {});

    const zero = { ...input().details, withdrawals: [] };
    const none = await recordPayRun(input({ label: "Correction", totalCents: 0, details: zero }));
    const waiting = await recordPayRun(input());

    equal(none.payRun.status, PayRunStatus.None);
    equal(waiting.payRun.status, PayRunStatus.Waiting);

    await reportDebit({ externalId: bankId(32), postedOn: "2033-05-14", amountCents: 820000, description: "ACME PAYROLL" });

    equal(findPayRun(waiting.payRun.id).status, PayRunStatus.Matched);

    const counts = db.query<{ status: PayRunStatus; n: number }>`
      select
        status,
        count(*)::int as n
      from payroll.payRuns
      where paidOn = '2033-05-14'
      group by status
      order by arrayPosition(${Object.values(PayRunStatus)}::text[], status)
    `.all();

    equal(counts, [
      { status: PayRunStatus.Matched, n: 1 },
      { status: PayRunStatus.None, n: 1 },
    ]);
  });

  test("each line category and each withdrawal kind is stored and read as its enum member", async () => {
    configure({}, {});

    const id = await bareRun();

    for (const category of Object.values(LineCategory)) {
      db.query`
        insert into payroll.payRunLines (
          payRunId,
          category,
          name,
          amountCents
        ) values (
          ${id},
          ${category},
          'A line',
          1
        )
      `;
    }

    for (const kind of Object.values(WithdrawalKind)) {
      db.query`
        insert into payroll.payRunWithdrawals (
          payRunId,
          kind,
          amountCents
        ) values (
          ${id},
          ${kind},
          0
        )
      `;
    }

    const categories = db.query<{ category: LineCategory }>`
      select category
      from payroll.payRunLines
      where payRunId = ${id}
      order by arrayPosition(${Object.values(LineCategory)}::text[], category)
    `.all();

    const details = findPayRun(id).details;

    equal(categories.map((each) => each.category), Object.values(LineCategory));
    equal(details.withdrawals.map((each) => each.kind), Object.values(WithdrawalKind));
    equal(details.earnings, { "A line": 1 });
    equal(details.employerBenefits, { "A line": 1 });
  });

  test("Postgres refuses a line category outside the list", async () => {
    configure({}, {});

    const id = await bareRun();

    const message = await errorOf(() => {
      db.query`
        insert into payroll.payRunLines (
          payRunId,
          category,
          name,
          amountCents
        ) values (
          ${id},
          'bonus',
          'A line',
          1
        )
      `;
    });

    equal(message.includes("pay_run_lines_category_check"), true);
  });

  test("Postgres refuses a withdrawal kind outside the list", async () => {
    configure({}, {});

    const id = await bareRun();

    const message = await errorOf(() => {
      db.query`
        insert into payroll.payRunWithdrawals (
          payRunId,
          kind,
          amountCents
        ) values (
          ${id},
          'fees',
          0
        )
      `;
    });

    equal(message.includes("pay_run_withdrawals_kind_check"), true);
  });

  test("Postgres refuses a write to a pay run's status, which is generated", async () => {
    configure({}, {});

    const id = await bareRun();

    const message = await errorOf(() => {
      db.query`
        update payroll.payRuns
        set status = 'matched'
        where id = ${id}
      `;
    });

    equal(message.includes("status"), true);
  });

  test("Postgres refuses a matchedAt on a pay run with a total of 0", async () => {
    configure({}, {});

    const { payRun } = await recordPayRun(input({ totalCents: 0, details: { ...input().details, withdrawals: [] } }));

    const message = await errorOf(() => {
      db.query`
        update payroll.payRuns
        set matchedAt = now()
        where id = ${payRun.id}
      `;
    });

    equal(message.includes("pay_runs_none_unmatched"), true);
  });

  test("Postgres refuses a second pay run with the same vendor, pay day and label and no vendor id, whatever its total", async () => {
    configure({}, {});

    await bareRun();

    equal((await errorOf(() => insertRun(null, null, "2033-05-14", 1))).includes("pay_runs_vendor_paid_on_label"), true);
  });

  test("Postgres stores two pay runs of one day with different labels, and refuses the same label twice", async () => {
    configure({}, {});

    await bareRun();

    equal(await errorOf(() => insertRun(null, "Bonus", "2033-05-14", 1)), "");
    equal((await errorOf(() => insertRun(null, "Bonus", "2033-05-14", 2))).includes("pay_runs_vendor_paid_on_label"), true);
  });

  test("Postgres refuses an empty label", async () => {
    equal((await errorOf(() => insertRun(null, "", "2033-05-15", 1))).includes("pay_runs_label"), true);
  });

  test("Postgres refuses a second pay run with the same vendor and vendor id, whatever its pay day and total", async () => {
    configure({}, {});

    equal(await errorOf(() => insertRun("run-9", null, "2033-05-14", 1)), "");
    equal((await errorOf(() => insertRun("run-9", null, "2033-06-14", 2))).includes("pay_runs_vendor_vendor_id"), true);
  });

  test("Postgres refuses a period that ends before it starts", async () => {
    configure({}, {});

    const message = await errorOf(() => recordPayRun(input({ periodStartsOn: "2033-05-14", periodEndsOn: "2033-05-01" })));

    equal(message.includes("pay_runs_period"), true);
  });

  test("Postgres refuses two lines of one category with the same name", async () => {
    configure({}, {});

    const { payRun } = await recordPayRun(input());

    const message = await errorOf(() => {
      db.query`
        insert into payroll.payRunLines (
          payRunId,
          category,
          name,
          amountCents
        ) values (
          ${payRun.id},
          ${LineCategory.Earning},
          'Regular',
          1
        )
      `;
    });

    equal(message.includes("pay_run_lines_name"), true);
  });

  test("Postgres refuses withdrawals that do not add up to the pay run's total when the transaction commits", async () => {
    configure({}, {});

    const id = await bareRun();

    db.query`
      insert into payroll.payRunWithdrawals (
        payRunId,
        kind,
        amountCents
      ) values (
        ${id},
        ${WithdrawalKind.NetPay},
        819999
      )
    `;

    /* The check is deferred to the commit. This runs it now, as the commit would. */
    const message = await errorOf(() => {
      db.query`set constraints all immediate`;
    });

    equal(message.includes("add up to 819999 cents, and its total is 820000 cents."), true);
  });

  test("Postgres refuses a line, a withdrawal or a note of a pay run that does not exist", async () => {
    const message = await errorOf(() => {
      db.query`
        insert into payroll.payRunNotes (
          payRunId,
          position,
          note
        ) values (
          ${bankId(99)},
          0,
          'A note'
        )
      `;
    });

    equal(message.includes("pay_run_notes"), true);
  });

  test("deleting a pay run deletes its lines, withdrawals and notes", async () => {
    configure({}, {});

    const { payRun } = await recordPayRun(input());

    db.query`
      delete from payroll.payRuns
      where id = ${payRun.id}
    `;

    const left = db.query<{ n: number }>`
      select
        (select count(*) from payroll.payRunLines where payRunId = ${payRun.id})::int
        + (select count(*) from payroll.payRunWithdrawals where payRunId = ${payRun.id})::int
        + (select count(*) from payroll.payRunNotes where payRunId = ${payRun.id})::int as n
    `.firstOrThrow().n;

    equal(left, 0);
  });

  test("Postgres refuses deleting a pay run that a debit is matched to", async () => {
    configure({}, {});

    const { payRun } = await recordPayRun(input());

    await reportDebit({ externalId: bankId(33), postedOn: "2033-05-14", amountCents: 820000 });

    const message = await errorOf(() => {
      db.query`
        delete from payroll.payRuns
        where id = ${payRun.id}
      `;
    });

    equal(message.includes("debits"), true);
  });

  test("reportDebit refuses an externalId that is not a uuid and an amount of 0, and Postgres refuses a second debit with the same externalId", async () => {
    configure({}, {});

    await reportDebit({ externalId: bankId(34), postedOn: "2033-05-14", amountCents: 5 });

    equal(await errorOf(() => reportDebit({ externalId: bankId(35), postedOn: "2033-05-14", amountCents: 0 })), "A debit's amount must be a whole number of cents other than 0.");
    equal(await errorOf(() => reportDebit({ externalId: "bank-1", postedOn: "2033-05-14", amountCents: 5 })), "externalId must be the bank transaction's id, a UUID.");

    const message = await errorOf(() => {
      db.query`
        insert into payroll.debits (
          externalId,
          postedOn,
          amountCents
        ) values (
          ${bankId(34)}::uuid,
          '2033-05-14',
          5
        )
      `;
    });

    equal(message.includes("debits_external_id"), true);
  });

  test("Postgres refuses a debit of 0 cents", () => {
    let message = "";

    try {
      db.query`
        insert into payroll.debits (
          externalId,
          postedOn,
          amountCents
        ) values (
          ${bankId(36)}::uuid,
          '2033-05-14',
          0
        )
      `;
    }
    catch (error) {
      message = (error as Error).message;
    }

    equal(message.includes("debits_amount"), true);
  });
});
