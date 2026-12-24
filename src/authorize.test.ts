import { File, ForbiddenError, Request, Response, test, equal, session } from "@elements/app";
import { configure } from "./configure";
import { PayrollAction } from "./models";
import load from "./pages/payroll";
import { importDropped } from "./rpc";
import { PayRun } from "./models";
import { listPayRuns as everyPayRun } from "./services";
import { acme, acmeFile } from "./testing";

/* The id of the user each test signs in as: the package refuses every page and rpc function for nobody. */
const SIGNED_IN = "00000000-0000-4000-8000-0000000000aa";

/*
 * A pay run dated in 2037, which no other test file uses. Test files run at
 * the same time, each in its own open database transaction, and two files
 * that store the same pay run wait for each other.
 */
const MARCH_14 = "2037-03-14,800000,150000,50000,500000";

function listPayRuns(): PayRun[] {
  return everyPayRun().filter((payRun) => payRun.paidOn.startsWith("2037"));
}

/** An authorize hook that throws for one action and allows the others by returning true. */
function refuse(action: PayrollAction): (asked: PayrollAction) => boolean {
  return (asked) => {
    if (asked === action) {
      throw new Error("refused");
    }

    return true;
  };
}

/** The file an `@rpc` call is given for the Acme run of 2037-03-14. */
function droppedFile(): File {
  const file = acmeFile("march.csv", [MARCH_14]);

  return { name: file.name, data: file.bytes } as File;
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

/** Whether the call throws a ForbiddenError. */
async function forbidden(call: () => unknown): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return error instanceof ForbiddenError;
  }

  return false;
}

test("authorize", () => {
  test("the payroll page and the rpc function refuse when the app passed no authorize", async () => {
    session.login(SIGNED_IN);

    configure({}, { providers: [acme] });

    equal(await forbidden(() => load({} as Request, {} as Response)), true);
    equal(await forbidden(() => importDropped([])), true);
  });

  test("a hook that refuses PayrollAction.Read refuses the payroll page and importDropped, which returns the page's data, and no file is stored", async () => {
    session.login(SIGNED_IN);

    configure({}, { providers: [acme], authorize: refuse(PayrollAction.Read) });

    equal(await errorOf(() => load({} as Request, {} as Response)), "refused");

    /* With no file the function used to return every pay run of the year to a person who may only import. */
    equal(await errorOf(() => importDropped([], 2037)), "refused");
    equal(await errorOf(() => importDropped([droppedFile()], 2037)), "refused");
    equal(listPayRuns().length, 0);
  });

  test("a hook that refuses PayrollAction.Import refuses importDropped and allows the payroll page", async () => {
    session.login(SIGNED_IN);

    configure({}, { providers: [acme], authorize: refuse(PayrollAction.Import) });

    equal(await errorOf(() => importDropped([])), "refused");
    equal(await errorOf(() => load({} as Request, {} as Response)), "");
  });

  test("an async hook that refuses after a wait refuses the payroll page and importDropped, and no file is stored", async () => {
    session.login(SIGNED_IN);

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

    equal(listPayRuns().length, 0);
  });

  test("a hook that returns nothing is refused, and no file is stored", async () => {
    session.login(SIGNED_IN);

    // The hook is typed to return a boolean. One written in JavaScript, or cast, can return nothing.
    configure({}, { providers: [acme], authorize: (() => {}) as unknown as () => boolean });

    equal(await forbidden(() => load({} as Request, {} as Response)), true);
    equal(await forbidden(() => importDropped([droppedFile()])), true);
    equal(listPayRuns().length, 0);
  });

  test("an async hook that returns true allows the payroll page and importDropped", async () => {
    session.login(SIGNED_IN);

    configure({}, {
      providers: [acme],
      authorize: async () => {
        await Promise.resolve();

        return true;
      },
    });

    equal(await errorOf(() => load({} as Request, {} as Response)), "");
    equal(await errorOf(() => importDropped([droppedFile()])), "");
    equal(listPayRuns().length, 1);
  });

  test("an async hook that returns false is refused, and no file is stored", async () => {
    session.login(SIGNED_IN);

    configure({}, {
      providers: [acme],
      authorize: async () => {
        await Promise.resolve();

        return false;
      },
    });

    equal(await forbidden(() => load({} as Request, {} as Response)), true);
    equal(await forbidden(() => importDropped([droppedFile()])), true);
    equal(listPayRuns().length, 0);
  });
});
