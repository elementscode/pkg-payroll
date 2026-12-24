import { File } from "@elements/app";
import { authorize } from "./configure";
import { PayrollAction } from "./models";
import { PayrollData, payrollData } from "./pages/payroll";
import { importFiles } from "./services";

/**
 * Imports the dropped files and returns the payroll page's data with what
 * was done per file. `year` is the year the page shows, so the data that
 * comes back shows the same year. It returns the page's data, so it asks
 * for PayrollAction.Read as well as PayrollAction.Import before it reads a
 * file: a person who may import and may not read gets neither the import
 * nor the pay runs.
 *
 * @rpc
 */
export async function importDropped(files: File[], year?: number): Promise<PayrollData> {
  authorize(PayrollAction.Import);
  authorize(PayrollAction.Read);

  const report = await importFiles(files.map((file) => {
    return { name: file.name, bytes: file.data };
  }));

  return payrollData(report, year);
}
