import { Request, Response } from "@elements/app";
import { authorize, payrollOptions } from "../../configure";
import { ImportReport, PayRunYear, PayrollAction, Unmatched } from "../../models";
import { payRunYear, payRunYears, unmatched } from "../../services";

/** What the payroll page shows. */
export interface PayrollData {
  /** The page's title, for the app's <title>. */
  title: string;

  /** The path the app routes the payroll page at. The link of each year starts with it. */
  path: string;

  /** What the last drop did. Undefined before a drop. */
  report?: ImportReport;

  /** The calendar years that have a pay run, the newest first. */
  years: number[];

  /** The pay runs of the year the page shows, with the year's sums. Null when no pay run is stored. */
  year: PayRunYear | null;
  unmatched: Unmatched;

  /**
   * Set by an app that links each pay run to a record of its own, such as
   * its journal entry: the address for each pay run, by the pay run's id.
   * The pay date of a pay run that has one is a link to it. load leaves it
   * out, and no pay date is a link.
   */
  links?: Record<string, string>;
}

/**
 * The data of the payroll page: the years that have pay runs, the pay runs
 * of one year and the unmatched lists. `year` is the year to show. The page
 * shows the newest year when `year` is left out or has no pay run. `report`
 * is what the last drop did, and is left out when the page is first opened.
 * It calls no `authorize`: `load` and `importDropped` do.
 *
 * @server
 */
export function payrollData(report?: ImportReport, year?: number): PayrollData {
  const years = payRunYears();
  const shown = years.find((each) => each === year) ?? years[0];

  return {
    title: "Pay runs",
    path: payrollOptions().path,
    report,
    years,
    year: shown === undefined ? null : payRunYear(shown),
    unmatched: unmatched(),
  };
}

/* The first value of a query field, or "" when the query has none. */
function one(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/**
 * Loads the payroll page. It calls `authorize(PayrollAction.Read)` first.
 * The query's `year` is the year whose pay runs the page shows. It has a
 * route's signature, so it can call redirect(), throw a not-found error, or
 * set a status, cookie or header.
 */
export default function load(req: Request, res: Response): PayrollData {
  authorize(PayrollAction.Read);

  const year = Number(one((req.query ?? {}).year));

  return payrollData(undefined, Number.isInteger(year) ? year : undefined);
}
