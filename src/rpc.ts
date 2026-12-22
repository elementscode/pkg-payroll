import { File } from "@elements/app";
import { authorize } from "./configure";
import { PayrollAction } from "./models";
import { PayrollData, payrollData } from "./pages/payroll";
import { importFiles } from "./services";

/**
 * Imports the dropped files and returns the payroll page's data with what
 * was done per file.
 *
 * @rpc
 */
export async function importDropped(files: File[]): Promise<PayrollData> {
  authorize(PayrollAction.Import);

  const report = await importFiles(files.map((file) => {
    return { name: file.name, bytes: file.data };
  }));

  return payrollData(report);
}
