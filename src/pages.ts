import { Request } from "@elements/app";
import { authorize, payrollHooks, payrollOptions } from "./configure";
import { ImportReport, PayrollAction, PayrollViewData } from "./models";
import { payRunsByYear, unmatched } from "./services";

/**
 * The data of the payroll page: the pay runs by year and the unmatched
 * lists. `report` is what the last drop did, and is left out when the page
 * is first opened.
 *
 * @server
 */
export function payrollData(report?: ImportReport): PayrollViewData {
  return {
    path: payrollOptions().path,
    providers: (payrollHooks().providers ?? []).map((provider) => provider.name),
    report,
    years: payRunsByYear(),
    unmatched: unmatched(),
  };
}

/**
 * The attributes of `PayrollView` for a request to the payroll page. It
 * calls `authorize(PayrollAction.Read)` first.
 *
 * @server
 */
export function payrollPage(req: Request): PayrollViewData {
  authorize(PayrollAction.Read);

  return payrollData();
}
