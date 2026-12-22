import { Request, Response, test, equal } from "@elements/app";
import { configure } from "./configure";
import { PayrollAction } from "./models";
import load from "./pages/payroll";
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
  test("the payroll page and the rpc function refuse when the app passed no authorize", async () => {
    configure({}, { providers: [acme] });

    equal((await errorOf(() => load({} as Request, {} as Response))).includes("authorize"), true);
    equal((await errorOf(() => importDropped([]))).includes("authorize"), true);
  });

  test("a hook that refuses PayrollAction.Read refuses the payroll page and allows importDropped", async () => {
    configure({}, { providers: [acme], authorize: refuse(PayrollAction.Read) });

    equal(await errorOf(() => load({} as Request, {} as Response)), "refused");
    equal(await errorOf(() => importDropped([])), "");
  });

  test("a hook that refuses PayrollAction.Import refuses importDropped and allows the payroll page", async () => {
    configure({}, { providers: [acme], authorize: refuse(PayrollAction.Import) });

    equal(await errorOf(() => importDropped([])), "refused");
    equal(await errorOf(() => load({} as Request, {} as Response)), "");
  });
});
