import { AuthError, ForbiddenError, session } from "@elements/app";
import { Debit, PayRun, PayrollAction, PayrollProvider } from "./models";

/**
 * Plain values from the app's config.jsoc, passed as `config.payroll`.
 */
export interface PayrollOptions {
  /**
   * A bank debit matches a pay run when it posted within this many days of
   * the day the run was paid, before or after.
   */
  matchWindowDays?: number;
}

/**
 * Values and functions the app passes to payroll. `providers` is the list of
 * provider readers: they are values with functions, so they are passed here
 * and not in the options, which stay plain config values. A name starting
 * with `on` is an event payroll reports. A plain verb is a function the app
 * supplies.
 */
export interface PayrollHooks {
  /**
   * The provider readers, each exported by a provider package:
   * `providers: [acme.provider]`. A dropped file goes to the
   * first one whose `recognizes` returns true.
   */
  providers?: PayrollProvider[];

  /**
   * Called once for each pay run ever stored, by `importFiles` or by
   * `recordPayRun`, inside the `db.tx()` that inserts it, so what the app
   * writes for the run is in the same transaction. A throw rolls back the
   * pay run, and for an imported file the file and every other run of it.
   */
  onPayRun?: (payRun: PayRun) => void | Promise<void>;

  /**
   * Called when a file, or `recordPayRun`, gives a pay run that is already
   * stored other amounts, such as a corrected export. Payroll changes the
   * stored row to the new amounts and keeps its id, so the run is never
   * stored twice. `payRun` is the run as it is stored now and `previous` is
   * the run as it was, with the same id. It is called inside the `db.tx()`
   * that changes the row, so the app replaces what `onPayRun` recorded for
   * the run in the same transaction, and a throw undoes the change.
   *
   * An app that passes `onPayRun` passes this too. With `onPayRun` and no
   * `onPayRunChanged`, payroll refuses a file that changes a stored run,
   * because the app could not correct what it recorded.
   */
  onPayRunChanged?: (payRun: PayRun, previous: PayRun) => void | Promise<void>;

  /**
   * Called when a pay run is matched, once for each bank debit of the match,
   * inside the `db.tx()` that records it.
   */
  onMatched?: (payRun: PayRun, debit: Debit) => void | Promise<void>;

  /**
   * Decides whether the current session may take an action in payroll. It
   * is given the action and returns `true` to allow it. Any other return
   * value refuses, and so does a throw. Every page function and every `@rpc`
   * function of payroll calls it first. With no `authorize` passed, they
   * refuse.
   */
  authorize?: (action: PayrollAction) => boolean | Promise<boolean>;
}

const DEFAULTS: Required<PayrollOptions> = {
  matchWindowDays: 5,
};

let options: Required<PayrollOptions> = DEFAULTS;

let hooks: PayrollHooks = {};

/**
 * Sets payroll's options and hooks. Call it in the app's setup/packages.ts, which the web
 * server, the job worker and tests all run.
 *
 * @server
 */
export function configure(opts?: PayrollOptions, fns?: PayrollHooks): void {
  options = { ...DEFAULTS, ...opts };
  hooks = { ...fns };
}

/** @server */
export function payrollOptions(): Required<PayrollOptions> {
  return options;
}

/** @server */
export function payrollHooks(): PayrollHooks {
  return hooks;
}

/**
 * Throws unless the app's `authorize` hook returns `true` for the action.
 * No hook, a hook that returns nothing, `false` or any other value, and a
 * hook that throws all refuse. A call of `authorize(action)` runs
 * authorizeAsync, which the build awaits, so a hook that reads the user's
 * roles from the database refuses before anything is loaded or written. An
 * error the hook throws, such as an `AuthError` that sends a signed-out
 * person to sign in, passes through unchanged.
 *
 * @server
 * @redirect to=authorizeAsync
 */
export function authorize(action: PayrollAction): void {
  throw new Error("@elements/payroll: authorize() is called through authorizeAsync().");
}

/*
 * The actions a person who is not signed in may ask the app's hook for. The
 * package has none: the payroll page and its `@rpc` function read and write
 * the business's pay runs, so each one needs a signed-in user.
 */
const PUBLIC_ACTIONS: PayrollAction[] = [];

/**
 * Waits for the app's `authorize` hook and throws unless it returned true.
 * With nobody signed in, an action that is not in PUBLIC_ACTIONS is refused
 * here with an AuthError, status 401, before the app's hook is called, so a
 * hook that answers `true` for every caller still allows nothing to a
 * visitor, and an app that sends a 401 to its sign-in page still does.
 *
 * @server
 */
export async function authorizeAsync(action: PayrollAction): Promise<void> {
  if (!session.isLoggedIn() && !PUBLIC_ACTIONS.includes(action)) {
    throw new AuthError();
  }

  // The one message kept says what an app with no hook has to do.
  if (!hooks.authorize) {
    throw new ForbiddenError("@elements/payroll: pass an authorize function to payroll.configure() to allow access.");
  }

  if ((await hooks.authorize(action)) !== true) {
    throw new ForbiddenError();
  }
}
