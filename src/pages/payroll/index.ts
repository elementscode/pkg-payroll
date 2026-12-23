import { Request, Response } from "@elements/app";
import { authorize, payrollHooks, payrollOptions } from "../../configure";
import { ImportReport, PayRunYear, PayrollAction, Unmatched } from "../../models";
import { payRunsByYear, unmatched } from "../../services";

/** What the payroll page shows. */
export interface PayrollData {
  /** The page's title, for the app's <title>. */
  title: string;

  /** The path the app routes the payroll page at. */
  path: string;

  /** The vendors of the providers the app configured, for the drop area's hint. */
  vendors: string[];

  /** What the last drop did. Undefined before a drop. */
  report?: ImportReport;
  years: PayRunYear[];
  unmatched: Unmatched;
}

/**
 * The data of the payroll page: the pay runs by year and the unmatched
 * lists. `report` is what the last drop did, and is left out when the page
 * is first opened. It calls no `authorize`: `load` and `importDropped` do.
 *
 * @server
 */
export function payrollData(report?: ImportReport): PayrollData {
  return {
    title: "Pay runs",
    path: payrollOptions().path,
    vendors: (payrollHooks().providers ?? []).map((provider) => provider.vendor),
    report,
    years: payRunsByYear(),
    unmatched: unmatched(),
  };
}

/**
 * Loads the payroll page. It calls `authorize(PayrollAction.Read)` first. It
 * has a route's signature, so it can call redirect(), throw a not-found
 * error, or set a status, cookie or header.
 */
export default function load(req: Request, res: Response): PayrollData {
  authorize(PayrollAction.Read);

  return payrollData();
}
