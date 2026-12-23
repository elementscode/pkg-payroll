import { File, Request, Response, test, equal } from "@elements/app";
import { configure } from "./configure";
import { PayrollAction } from "./models";
import load from "./pages/payroll";
import { importDropped } from "./rpc";
import { listFiles, listPayRuns } from "./services";
import { MARCH_14, acme, acmeFile } from "./testing";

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

  test("an async hook that refuses after a wait refuses the payroll page and importDropped, and no file is stored", async () => {
    // A hook that reads the user's roles from the database answers late.
    configure({}, {
      providers: [acme],
      authorize: async () => {
        await Promise.resolve();

        throw new Error("refused after a wait");
      },
    });

    const file = acmeFile("march.csv", [MARCH_14]);

    equal(await errorOf(() => load({} as Request, {} as Response)), "refused after a wait");

    equal(
      await errorOf(() => importDropped([{ name: file.name, data: file.bytes } as File])),
      "refused after a wait",
    );

    equal(listFiles().length, 0);
    equal(listPayRuns().length, 0);
  });
});
