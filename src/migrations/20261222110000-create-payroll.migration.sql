-- create payroll
--
-- Payroll in its own schema.
--
-- payroll.files               one file imported from a payroll vendor
-- payroll.payRuns             one pay run, read from a file or recorded by the app
-- payroll.payRunLines         one earning, tax, deduction or benefit line of a pay run
-- payroll.payRunWithdrawals   one amount the vendor takes from the bank for a pay run
-- payroll.payRunNotes         one sentence about what the vendor's file does not say
-- payroll.debits              one bank debit the app reported as a payroll debit
--
-- A pay run is matched to the debit, or the set of debits, that paid it:
-- each of those debits names the pay run in payroll.debits.payRunId. Money is
-- whole cents in bigint, because an integer of cents stops at about $21
-- million.
--
-- Every statement can run twice without error, and names only the payroll
-- schema.

create schema if not exists payroll;

-- waiting: no bank debit yet. matched: paid by its debits. none: the vendor
-- takes nothing from the bank for this run.
do $$
begin
  create type payroll.payRunStatus as enum ('waiting', 'matched', 'none');
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create type payroll.lineCategory as enum (
    'earning',
    'employeeTax',
    'employerTax',
    'deduction',
    'employerBenefit'
  );
exception
  when duplicate_object then null;
end;
$$;

-- What one withdrawal from the bank pays. taxesAndDeductions is one debit
-- that holds taxes together with deductions and the employer's share of them.
do $$
begin
  create type payroll.withdrawalKind as enum ('netPay', 'taxes', 'taxesAndDeductions');
exception
  when duplicate_object then null;
end;
$$;

create or replace function payroll.touchUpdatedAt()
returns trigger
language plpgsql
as $$
begin
  new.updatedAt = now();
  return new;
end;
$$;

create table if not exists payroll.files (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  name text not null,

  -- The SHA-256 of the file's bytes, in hex. The same bytes are one file,
  -- whatever name they arrive under.
  sha256 text not null,

  -- The name of the vendor package that read the file, such as 'adp'.
  vendor text not null,

  -- The report the file is, as the vendor names it: 'Payroll Summary'.
  report text not null,

  constraint filesSha256 unique (sha256)
);

create index if not exists filesVendor on payroll.files (vendor);

create or replace trigger filesTouchUpdatedAt
  before update on payroll.files
  for each row execute function payroll.touchUpdatedAt();

create table if not exists payroll.payRuns (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The file the run was read from. Null for a run the app recorded with
  -- recordPayRun, which has no file.
  fileId uuid references payroll.files (id) on delete restrict,

  -- The vendor's name, such as 'acme', and its own id for the run. vendorId
  -- is null when the vendor gives a run no id.
  vendor text not null,
  vendorId text,

  -- The words a vendor that gives a run no id writes beside the pay day to
  -- tell apart two runs of one day, such as 'Bonus'. Null when it writes none.
  label text,
  paidOn date not null,
  periodStartsOn date,
  periodEndsOn date,

  -- The number of people paid in the run.
  employees integer not null,

  -- The seven totals are what the vendor's file states for the run. They are
  -- stored as the file gives them, and are not computed from payRunLines.
  grossCents bigint not null,
  employeeTaxesCents bigint not null,
  employerTaxesCents bigint not null,
  benefitsEmployerCents bigint not null,
  deductionsCents bigint not null,
  netPayCents bigint not null,

  -- What the vendor takes from the bank for this run.
  totalCents bigint not null,

  -- The instant the run's bank debits were matched to it.
  matchedAt timestamptz,

  status payroll.payRunStatus not null generated always as (
    case
      when totalCents = 0 then 'none'::payroll.payRunStatus
      when matchedAt is not null then 'matched'::payroll.payRunStatus
      else 'waiting'::payroll.payRunStatus
    end
  ) stored,

  constraint payRunsVendor check (vendor <> ''),
  constraint payRunsVendorId check (vendorId <> ''),
  constraint payRunsLabel check (label <> ''),
  constraint payRunsEmployees check (employees >= 0),
  constraint payRunsPeriod check (periodStartsOn <= periodEndsOn),

  -- A run the vendor takes nothing from the bank for is never matched.
  constraint payRunsNoneUnmatched check (totalCents <> 0 or matchedAt is null)
);

-- A pay run is stored once, whichever file it came from and whatever its
-- amounts are. A run the vendor gives an id is the run with that vendor and
-- id. A run with no vendor id is the run with that vendor, pay day and label,
-- and two null labels count as equal. A file that gives a stored run other
-- amounts changes that row, so one pay run is never two rows.
create unique index if not exists payRunsVendorVendorId
  on payroll.payRuns (vendor, vendorId)
  where vendorId is not null;

create unique index if not exists payRunsVendorPaidOnLabel
  on payroll.payRuns (vendor, paidOn, label) nulls not distinct
  where vendorId is null;

create index if not exists payRunsFileId on payroll.payRuns (fileId);

create index if not exists payRunsPaidOn on payroll.payRuns (paidOn);

create index if not exists payRunsStatus on payroll.payRuns (status);

create or replace trigger payRunsTouchUpdatedAt
  before update on payroll.payRuns
  for each row execute function payroll.touchUpdatedAt();

-- The unique constraint of each child table starts with payRunId, so its
-- index also serves the foreign key.
create table if not exists payroll.payRunLines (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  payRunId uuid not null references payroll.payRuns (id) on delete cascade,
  category payroll.lineCategory not null,

  -- The line's name in the vendor's file, such as 'Federal Income Tax'.
  name text not null,
  amountCents bigint not null,

  constraint payRunLinesName unique (payRunId, category, name),
  constraint payRunLinesNamed check (name <> '')
);

create or replace trigger payRunLinesTouchUpdatedAt
  before update on payroll.payRunLines
  for each row execute function payroll.touchUpdatedAt();

create table if not exists payroll.payRunWithdrawals (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  payRunId uuid not null references payroll.payRuns (id) on delete cascade,
  kind payroll.withdrawalKind not null,
  amountCents bigint not null,

  constraint payRunWithdrawalsKind unique (payRunId, kind)
);

create or replace trigger payRunWithdrawalsTouchUpdatedAt
  before update on payroll.payRunWithdrawals
  for each row execute function payroll.touchUpdatedAt();

create table if not exists payroll.payRunNotes (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  payRunId uuid not null references payroll.payRuns (id) on delete cascade,

  -- The note's place in the run's list of notes, from 0.
  position integer not null,
  note text not null,

  constraint payRunNotesPosition unique (payRunId, position),
  constraint payRunNotesPositive check (position >= 0),
  constraint payRunNotesWritten check (note <> '')
);

create or replace trigger payRunNotesTouchUpdatedAt
  before update on payroll.payRunNotes
  for each row execute function payroll.touchUpdatedAt();

-- The withdrawals of a pay run add up to its total, when the run has any.
-- The check runs when the transaction commits, so the rows of one run can be
-- written in any order.
create or replace function payroll.checkWithdrawals()
returns trigger
language plpgsql
as $$
declare
  run uuid;
  total bigint;
  taken bigint;
begin
  if tg_table_name = 'pay_runs' then
    run := new.id;
  elsif tg_op = 'DELETE' then
    run := old.payRunId;
  else
    run := new.payRunId;
  end if;

  select r.totalCents
  into total
  from payroll.payRuns r
  where r.id = run;

  -- The run was deleted in the same transaction, and its withdrawals with it.
  if not found then
    return null;
  end if;

  select sum(w.amountCents)
  into taken
  from payroll.payRunWithdrawals w
  where w.payRunId = run;

  if taken is not null and taken <> total then
    raise exception 'The withdrawals of pay run % add up to % cents, and its total is % cents.', run, taken, total
      using errcode = 'check_violation';
  end if;

  return null;
end;
$$;

do $$
begin
  create constraint trigger payRunWithdrawalsAddUp
    after insert or update or delete on payroll.payRunWithdrawals
    deferrable initially deferred
    for each row execute function payroll.checkWithdrawals();
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create constraint trigger payRunsWithdrawalsAddUp
    after update of totalCents on payroll.payRuns
    deferrable initially deferred
    for each row execute function payroll.checkWithdrawals();
exception
  when duplicate_object then null;
end;
$$;

create table if not exists payroll.debits (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The app's id for the bank transaction, such as a bankFeeds.transactions
  -- id. It points at a row of another package, so it has no foreign key.
  externalId uuid not null,
  postedOn date not null,

  -- Positive for money leaving the bank. Negative for a reversal.
  amountCents bigint not null,

  -- The bank's words for the debit. Null when the app passed none.
  description text,

  -- The pay run this debit paid, alone or with other debits. Null until the
  -- debit is matched.
  payRunId uuid references payroll.payRuns (id) on delete restrict,

  constraint debitsExternalId unique (externalId),
  constraint debitsAmount check (amountCents <> 0),
  constraint debitsDescription check (description <> '')
);

create index if not exists debitsPostedOn on payroll.debits (postedOn);

create index if not exists debitsPayRunId on payroll.debits (payRunId);

create or replace trigger debitsTouchUpdatedAt
  before update on payroll.debits
  for each row execute function payroll.touchUpdatedAt();
