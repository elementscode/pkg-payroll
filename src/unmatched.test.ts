import { test, equal } from "@elements/app";
import { configure } from "./configure";
import { importFiles, reportDebit, unmatched } from "./services";
import { acme, acmeFile, bankId } from "./testing";

/*
 * Pay runs and debits dated in 2041, which no other test file uses. The
 * lists are read for 2041 only, because another test file commits rows for
 * a moment while it runs.
 */
const MARCH_14 = "2041-03-14,800000,150000,50000,500000";
const MARCH_17 = "2041-03-17,800000,155000,50000,505000";

test("the unmatched lists", () => {
  test("each waiting pay run has the nearby debits in the order of the debit list, and a debit near no pay run is listed alone", async () => {
    configure({}, { providers: [acme] });

    await importFiles([acmeFile("march-2041.csv", [MARCH_14, MARCH_17])]);

    /* Three debits within five days of both pay days, no set of which adds up to either total, and one far from both. */
    await reportDebit({ externalId: bankId(4101), postedOn: "2041-03-13", amountCents: 100 });
    await reportDebit({ externalId: bankId(4102), postedOn: "2041-03-16", amountCents: 300 });
    await reportDebit({ externalId: bankId(4103), postedOn: "2041-03-15", amountCents: 200 });
    await reportDebit({ externalId: bankId(4104), postedOn: "2041-06-01", amountCents: 900 });

    const lists = unmatched();
    const differences = lists.amountDifferences.filter((each) => each.payRun.paidOn.startsWith("2041"));

    equal(differences.map((each) => [each.payRun.paidOn, each.differenceCents, each.debits.map((debit) => debit.postedOn)]), [
      ["2041-03-17", 600 - 710000, ["2041-03-16", "2041-03-15", "2041-03-13"]],
      ["2041-03-14", 600 - 700000, ["2041-03-16", "2041-03-15", "2041-03-13"]],
    ]);

    equal(lists.debitsWithoutPayRun.filter((debit) => debit.postedOn.startsWith("2041")).map((debit) => debit.postedOn), ["2041-06-01"]);
    equal(lists.payRunsWithoutDebit.filter((payRun) => payRun.paidOn.startsWith("2041")).length, 0);
  });
});
