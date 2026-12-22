-- create payroll
--
-- Payroll in its own schema. A row of payroll.payRuns is one pay run read
-- from a provider's export file. A row of payroll.debits is one bank debit
-- the app reported as a payroll debit. A pay run is matched to the debit, or
-- the set of debits, that paid it. payroll.files lists the files imported.
-- Money is whole cents.
--
-- Every statement can run twice without error, and names only the payroll
-- schema.

create schema if not exists payroll;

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
  sha256 text not null,
  provider text not null,
  report text not null default '',
  importedAt timestamptz not null default now()
);

create index if not exists filesSha256 on payroll.files (sha256);

create or replace trigger filesTouchUpdatedAt
  before update on payroll.files
  for each row execute function payroll.touchUpdatedAt();

create table if not exists payroll.payRuns (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The provider's name, such as 'adp', and its own id for the run when the
  -- file has one. reference is '' when it does not.
  provider text not null,
  reference text not null default '',
  payDate date not null,
  periodStart date,
  periodEnd date,
  checkDate date not null,

  -- bigint, because an integer of cents stops at about $21 million.
  grossCents bigint not null default 0,
  employeeTaxesCents bigint not null default 0,
  employerTaxesCents bigint not null default 0,
  benefitsEmployerCents bigint not null default 0,
  deductionsCents bigint not null default 0,
  netPayCents bigint not null default 0,

  -- What the provider takes from the bank for this run.
  totalCents bigint not null default 0,

  -- The breakdown by category, and the separate withdrawals the file reports.
  details jsonb not null default '{}',
  fileName text not null default '',

  -- The id the app gave the bank debit that paid the run. When a set of
  -- debits paid it, this is the first of them and payroll.debits has them all.
  matchedDebitId text,
  matchedAt timestamptz,

  -- waiting: no bank debit yet. matched: paid by its debits. none: the
  -- provider takes nothing from the bank for this run.
  status text not null default 'waiting' check (status in ('waiting', 'matched', 'none'))
);

-- A pay run is imported once: the same provider, pay date and total is the
-- same run, whichever file it came from.
create unique index if not exists payRunsOnce
  on payroll.payRuns (provider, payDate, totalCents, reference);

create index if not exists payRunsPayDate on payroll.payRuns (payDate);

create index if not exists payRunsStatus on payroll.payRuns (status);

create or replace trigger payRunsTouchUpdatedAt
  before update on payroll.payRuns
  for each row execute function payroll.touchUpdatedAt();

create table if not exists payroll.debits (
  -- The id the app gives the debit, such as its bank transaction id.
  id text primary key,
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  postedOn date not null,
  amountCents bigint not null,
  description text not null default '',
  matchedPayRunId uuid references payroll.payRuns (id) on delete set null
);

create index if not exists debitsPostedOn on payroll.debits (postedOn);

create index if not exists debitsMatchedPayRunId on payroll.debits (matchedPayRunId);

create or replace trigger debitsTouchUpdatedAt
  before update on payroll.debits
  for each row execute function payroll.touchUpdatedAt();
