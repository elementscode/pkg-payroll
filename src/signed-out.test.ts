import { File, AuthError, Request, Response, test, equal, session } from "@elements/app";
import { configure } from "./configure";
import load from "./pages/payroll";
import * as rpc from "./rpc";
import { listPayRuns } from "./services";
import { acme, acmeFile } from "./testing";

/* A pay run dated in 2039, which no other test file uses. */
const MARCH_14 = "2039-03-14,800000,150000,50000,500000";

/** Whether the call throws an AuthError, the error a missing sign-in gives. */
async function needsSignIn(call: () => unknown): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return error instanceof AuthError;
  }

  return false;
}

function droppedFile(): File {
  const file = acmeFile("march.csv", [MARCH_14]);

  return { name: file.name, data: file.bytes } as File;
}

function payRunsOf2039(): number {
  return listPayRuns().filter((payRun) => payRun.paidOn.startsWith("2039")).length;
}

test("nobody signed in", () => {
  test("with a hook that allows everything, the page and the rpc function refuse and nothing is written", async () => {
    let asked = 0;

    configure({}, {
      providers: [acme],
      authorize: () => {
        asked++;

        return true;
      },
    });

    equal(session.isLoggedIn(), false);

    /* One row for the page's load. */
    const pages: Record<string, () => unknown> = {
      payroll: () => load({ query: {} } as Request, {} as Response),
    };

    /* One row for each function src/rpc.ts exports. The names are compared with the module's below. */
    const calls: Record<string, () => unknown> = {
      importDropped: () => rpc.importDropped([droppedFile()], 2039),
    };

    equal(Object.keys(calls).sort(), Object.keys(rpc).sort());

    for (const [name, call] of [...Object.entries(pages), ...Object.entries(calls)]) {
      equal([name, await needsSignIn(call)], [name, true]);
    }

    equal(asked, 0);
    equal(payRunsOf2039(), 0);
  });

  test("the same page is allowed once a user is signed in", async () => {
    configure({}, { providers: [acme], authorize: () => true });
    session.login("00000000-0000-4000-8000-0000000000aa");

    equal(await needsSignIn(() => load({ query: {} } as Request, {} as Response)), false);
  });
});
