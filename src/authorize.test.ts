import { Request, test, equal } from "@elements/app";
import { configure } from "./configure";
import { PayrollAction } from "./models";
import { payrollPage } from "./pages";
import { importDropped } from "./rpc";
import { acme } from "./testing";

/** An authorize hook that throws for one action and allows the others. */
function refuse(action: PayrollAction): (asked: PayrollAction) => void {
  return (asked) => {
    if (asked === action) {
      throw new Error("refused");
    }
  };
}

/** The message of the error the call throws, or "" when it throws none. */
async function errorOf(call: () => unknown): Promise<string> {
  try {
    await call();
  } catch (error) {
    return (error as Error).message;
  }

  return "";
}

test("authorize", () => {
  test("the page function and the rpc function refuse when the app passed no authorize", async () => {
    configure({}, { providers: [acme] });

    equal((await errorOf(() => payrollPage({} as Request))).includes("authorize"), true);
    equal((await errorOf(() => importDropped([]))).includes("authorize"), true);
  });

  test("a hook that refuses PayrollAction.Read refuses payrollPage and allows importDropped", async () => {
    configure({}, { providers: [acme], authorize: refuse(PayrollAction.Read) });

    equal(await errorOf(() => payrollPage({} as Request)), "refused");
    equal(await errorOf(() => importDropped([])), "");
  });

  test("a hook that refuses PayrollAction.Import refuses importDropped and allows payrollPage", async () => {
    configure({}, { providers: [acme], authorize: refuse(PayrollAction.Import) });

    equal(await errorOf(() => importDropped([])), "refused");
    equal(await errorOf(() => payrollPage({} as Request)), "");
  });
});
