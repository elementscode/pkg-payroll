import { File } from "@elements/app";
import { authorize } from "./configure";
import { PayrollAction, PayrollViewData } from "./models";
import { payrollData } from "./pages";
import { importFiles } from "./services";

/**
 * Imports the dropped files and returns the payroll page's data with what
 * was done per file.
 *
 * @rpc
 */
export async function importDropped(files: File[]): Promise<PayrollViewData> {
  authorize(PayrollAction.Import);

  const report = await importFiles(files.map((file) => {
    return { name: file.name, bytes: file.data };
  }));

  return payrollData(report);
}
