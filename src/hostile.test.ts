import { test, equal, db } from "@elements/app";
import { configure } from "./configure";
import { Debit } from "./models";
import { MAX_FILE_NAME_LENGTH, MAX_MATCH_STEPS, debitsPaying, fileNameOf, findPayRun, importFiles, recordPayRun } from "./services";
import { acme, acmeFile } from "./testing";
import { MAX_CELLS, MAX_FILE_BYTES, MAX_UNZIPPED_BYTES, SheetContext, SheetTable, readSheet, readWorkbook, tokens } from "./xlsx";
import { zip } from "./xlsx-writer";

/*
 * Files and lists a person could send to stall or fill the server. Each
 * test finishes inside the normal run of the tests, or counts its steps:
 * none compares a time with a clock.
 */

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/* The message of the error a function throws, or "" when it throws nothing. */
function refusal(run: () => object): string {
  try {
    run();
  }
  catch (error) {
    return (error as Error).message;
  }

  return "";
}

/* An .xlsx file whose sheets are the given parts, each with its XML. `more` holds other files of the archive. */
function workbookOf(
  sheets: { name: string; target: string }[],
  parts: { name: string; text: string }[],
  more: { name: string; text: string }[] = [],
): Uint8Array {
  const listed = sheets.map((sheet, at) => `<sheet name="${sheet.name}" sheetId="${at + 1}" r:id="rId${at + 1}"/>`);
  const relations = sheets.map((sheet, at) => `<Relationship Id="rId${at + 1}" Target="${sheet.target}"/>`);

  return zip([
    { name: "xl/workbook.xml", text: `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><sheets>${listed.join("")}</sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", text: `${XML}<Relationships>${relations.join("")}</Relationships>` },
    ...parts,
    ...more,
  ]);
}

function sheetXml(rows: string): string {
  return `${XML}<worksheet xmlns="${MAIN}"><sheetData>${rows}</sheetData></worksheet>`;
}

const ONE_CELL = sheetXml('<row r="1"><c r="A1"><v>7</v></c></row>');

function debit(n: number, amountCents: number): Debit {
  return { id: `d${n}`, externalId: `e${n}`, postedOn: "2040-03-14", amountCents, description: null, payRunId: null };
}

/* The search this package had before: it tries every set of debits, the smallest sets first. */
function everySetPaying(totalCents: number, candidates: Debit[]): Debit[] | null {
  const exact = candidates.find((each) => each.amountCents === totalCents);

  if (exact) {
    return [exact];
  }

  const debits = candidates.filter((each) => each.amountCents > 0 && each.amountCents < totalCents);

  function pick(from: number, count: number, needCents: number): Debit[] | null {
    if (count === 0) {
      return needCents === 0 ? [] : null;
    }

    for (let index = from; index <= debits.length - count; index++) {
      if (debits[index].amountCents > needCents) {
        continue;
      }

      const rest = pick(index + 1, count - 1, needCents - debits[index].amountCents);

      if (rest) {
        return [debits[index], ...rest];
      }
    }

    return null;
  }

  for (let count = 2; count <= debits.length; count++) {
    const found = pick(0, count, totalCents);

    if (found) {
      return found;
    }
  }

  return null;
}

test("hostile input", () => {
  test("a file of more than 5 MB is refused before it is read", async () => {
    const bytes = new Uint8Array(MAX_FILE_BYTES + 1);

    /* The first bytes are a zip archive's, so the file would go to the .xlsx reader. */
    bytes.set([0x50, 0x4b, 0x03, 0x04]);

    equal(MAX_FILE_BYTES, 5_000_000);
    equal(refusal(() => readWorkbook(bytes)), "The file is larger than 5 MB.");

    configure({}, { providers: [acme] });

    const report = await importFiles([{ name: "large.xlsx", bytes }, { name: "large.csv", bytes: new Uint8Array(MAX_FILE_BYTES + 1) }]);

    equal(report.files.map((file) => [file.imported, file.reason]), [
      [false, "The file is larger than 5 MB."],
      [false, "The file is larger than 5 MB."],
    ]);
  });

  test("an .xlsx file whose sheets unzip to more than 50 MB is refused, and no more than 50 MB is unzipped", () => {
    /* Eleven sheets of 5 MB of spaces each: 55 MB in a file of a few thousand bytes. */
    const large = sheetXml(" ".repeat(5_000_000));
    const names = Array.from({ length: 11 }, (unused, at) => `sheet${at + 1}`);

    const bytes = workbookOf(
      names.map((name) => ({ name, target: `worksheets/${name}.xml` })),
      names.map((name) => ({ name: `xl/worksheets/${name}.xml`, text: large })),
    );

    equal(MAX_UNZIPPED_BYTES, 50_000_000);
    equal(bytes.length < 100_000, true);
    equal(refusal(() => readWorkbook(bytes)), "The file is not read: its sheets unzip to more than 50 MB.");

    /* One sheet that unzips to 51 MB on its own is stopped by zlib at what is left of the 50 MB. */
    const one = workbookOf(
      [{ name: "Runs", target: "worksheets/sheet1.xml" }],
      [{ name: "xl/worksheets/sheet1.xml", text: sheetXml(" ".repeat(51_000_000)) }],
    );

    equal(refusal(() => readWorkbook(one)), "The file is not read: its sheets unzip to more than 50 MB.");
  });

  test("a workbook that lists one part 20,000 times unzips and reads the part once", () => {
    const sheets = Array.from({ length: 20_000 }, (unused, at) => ({ name: `s${at}`, target: "worksheets/sheet1.xml" }));
    const workbook = readWorkbook(workbookOf(sheets, [{ name: "xl/worksheets/sheet1.xml", text: sheetXml(" ".repeat(5_000_000)) }]));

    /* 20,000 reads of 5 MB would pass 50 MB and be refused. */
    equal(workbook.sheets.length, 20_000);
    equal(workbook.sheets[0].rows === workbook.sheets[19_999].rows, true);
  });

  test("200,000 characters of '<' with no '>' are walked once", () => {
    const hostile = "<".repeat(200_000);

    equal([...tokens(hostile)], []);
    equal([...tokens(`<a>${hostile}`)].map((token) => token.name), ["a"]);
    equal(readSheet(`<row r="1"><c r="A1"><v>7</v></c></row>${hostile}`, { sharedStrings: [], dateStyles: [], date1904: false }), [
      [{ type: "number", value: 7 }],
    ]);
  });

  test("a tag of 200,000 attribute names with no value, and one of 200,000 quotes, are read once", () => {
    const context = { sharedStrings: [], dateStyles: [], date1904: false };

    equal(readSheet(`<row${" r".repeat(200_000)}><c><v>7</v></c></row>`, context), [[{ type: "number", value: 7 }]]);
    equal(
      refusal(() => readSheet(`<row${" r='".repeat(100_000)}><c><v>7</v></c></row>`, context)),
      "The file is not an .xlsx file: a sheet has a row numbered  r=.",
    );

    equal(readSheet(`<row${" r=".repeat(100_000)} r="1"><c><v>7</v></c></row>`, context).length, 1);
  });

  test("a number format of 200,000 '[' with no ']' is read once", () => {
    const styles = `${XML}<styleSheet xmlns="${MAIN}"><numFmts>`
      + `<numFmt numFmtId="164" formatCode="${"[".repeat(200_000)}"/>`
      + `<numFmt numFmtId="165" formatCode="${"&quot;".repeat(100_001)}"/>`
      + `<numFmt numFmtId="166" formatCode="[$-409]m/d/yy"/>`
      + `<numFmt numFmtId="167" formatCode="&quot;day&quot;0.00[Red]"/>`
      + '</numFmts><cellXfs><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/><xf numFmtId="167"/></cellXfs></styleSheet>';

    const sheet = sheetXml('<row r="1"><c r="A1" s="0"><v>1</v></c><c r="B1" s="1"><v>1</v></c><c r="C1" s="2"><v>1</v></c><c r="D1" s="3"><v>1</v></c></row>');

    const workbook = readWorkbook(workbookOf(
      [{ name: "Runs", target: "worksheets/sheet1.xml" }],
      [{ name: "xl/worksheets/sheet1.xml", text: sheet }],
      [{ name: "xl/styles.xml", text: styles }],
    ));

    equal(workbook.sheets[0].rows[0]!.map((cell) => cell?.type), ["number", "number", "date", "number"]);
  });

  test("a character reference past the last code point is kept as text", () => {
    const context = { sharedStrings: [], dateStyles: [], date1904: false };

    equal(
      readSheet('<row r="1"><c r="A1" t="str"><v>&#x41;&#99999999;&#xFFFFFFFF;&amp;</v></c></row>', context),
      [[{ type: "string", value: "A&#99999999;&#xFFFFFFFF;&" }]],
    );
  });

  test("a few characters that name the last row or the last column of a sheet store one row or one cell, and nothing for the ones left out", () => {
    const context: SheetContext = { sharedStrings: [], dateStyles: [], date1904: false };

    /* The last row of a sheet, in 20 characters: one row is stored, at its own place. */
    const lastRow = readSheet('<row r="1048576"/>', context);

    equal([lastRow.length, Object.keys(lastRow)], [1048576, ["1048575"]]);

    const lastRowCell = readSheet('<row r="1048576"><c r="A1048576"><v>7</v></c></row>', context);

    equal([Object.keys(lastRowCell), lastRowCell[1048575]], [["1048575"], [{ type: "number", value: 7 }]]);

    /* The last column: one cell is stored, at its own place. */
    const lastColumn = readSheet('<row r="1"><c r="XFD1"><v>7</v></c></row>', context);

    equal([lastColumn[0]!.length, Object.keys(lastColumn[0]!)], [16384, ["16383"]]);

    /* Of the five rows and cells stored, three were far past the end: each counted as itself and 1,024 places left out before it. */
    equal(MAX_CELLS - context.cellsLeft!, 3 * 1025 + 2);

    /* 20,000 sheets of the last row, each read on its own: 20,000 rows are held, not 20,000 times 1,048,576. */
    let held = 0;

    for (let at = 0; at < 20_000; at++) {
      held += Object.keys(readSheet('<row r="1048576"/>', { sharedStrings: [], dateStyles: [], date1904: false })).length;
    }

    equal(held, 20_000);
  });

  test("a sheet whose only cell is at row 100,000 is read, by the reader and by a table of its headings", () => {
    const sheet = sheetXml('<row r="99999"><c r="A99999" t="str"><v>Net pay</v></c><c r="ZZ99999" t="str"><v>Note</v></c></row><row r="100000"><c r="A100000"><v>1250.5</v></c></row>');

    const workbook = readWorkbook(workbookOf(
      [{ name: "Runs", target: "worksheets/sheet1.xml" }],
      [{ name: "xl/worksheets/sheet1.xml", text: sheet }],
    ));

    const rows = workbook.sheets[0].rows;

    equal([rows.length, Object.keys(rows)], [100000, ["99998", "99999"]]);
    equal(rows[99999], [{ type: "number", value: 1250.5 }]);
    equal(rows[5], undefined);

    /* A provider reads the sheet by its headings: the table has the one row under them. */
    const table = new SheetTable(workbook.sheets[0], "The runs sheet", 99998);

    equal(table.rows.map((row) => [row.number, table.cents(row, "Net pay"), table.text(row, "Note")]), [[100000, 125050, ""]]);
    equal(SheetTable.find(workbook.sheets[0], "The runs sheet", ["Net pay"]), undefined);
  });

  test("the sheets of one workbook store at most 5,000,000 rows and cells together", () => {
    const context = { sharedStrings: [], dateStyles: [], date1904: false, cellsLeft: 5 };
    const sheet = '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row>';

    equal(MAX_CELLS, 5_000_000);
    equal(readSheet(sheet, context).length, 1);
    equal(context.cellsLeft, 2);

    /* The second sheet needs a row and two cells, and two are left. */
    equal(refusal(() => readSheet(sheet, context)), "The file is not read: its sheets have more than 5,000,000 rows and cells.");

    /* A row or a cell far past the end counts as itself and 1,024 places, so 5,000 of them are past the 5,000,000. */
    const far = Array.from({ length: 5_000 }, (unused, at) => `<row r="${(at + 1) * 200}"><c r="XFD${(at + 1) * 200}"><v>1</v></c></row>`).join("");

    equal(readSheet(far.slice(0, far.indexOf('<row r="400000"')), { sharedStrings: [], dateStyles: [], date1904: false }).length, 399800);
    equal(refusal(() => readSheet(far, { sharedStrings: [], dateStyles: [], date1904: false })), "The file is not read: its sheets have more than 5,000,000 rows and cells.");
  });

  test("a name in the archive is never a path: files named like paths, twice, and 5,000 files more are only names", () => {
    const more = [
      { name: "../../x", text: "outside" },
      { name: "/tmp/elements-payroll-absolute", text: "absolute" },
      { name: "xl/../../../x", text: "outside" },
      { name: "xl/worksheets/sheet1.xml", text: ONE_CELL },
      ...Array.from({ length: 5_000 }, (unused, at) => ({ name: `xl/extra/${at}.xml`, text: "" })),
    ];

    /* The archive has xl/worksheets/sheet1.xml twice. The later one is read. */
    const workbook = readWorkbook(workbookOf(
      [{ name: "Runs", target: "worksheets/sheet1.xml" }],
      [{ name: "xl/worksheets/sheet1.xml", text: sheetXml('<row r="1"><c r="A1"><v>1</v></c></row>') }],
      more,
    ));

    equal(workbook.sheets.map((sheet) => [sheet.name, sheet.rows]), [["Runs", [[{ type: "number", value: 7 }]]]]);

    /* A sheet whose target climbs out of the archive's xl folder names no file of the archive. */
    const climbing = workbookOf([{ name: "Runs", target: "../../../etc/hosts" }], [], more);

    equal(refusal(() => readWorkbook(climbing)), "The file is not an .xlsx file: it has no xl/../../../etc/hosts.");

    const absolute = workbookOf([{ name: "Runs", target: "/etc/hosts" }], [], more);

    equal(refusal(() => readWorkbook(absolute)), "The file is not an .xlsx file: it has no etc/hosts.");
  });

  test("a file's name is stored and shown as text of at most 255 characters, with no control character and no path separator", async () => {
    configure({}, { providers: [acme] });

    equal(MAX_FILE_NAME_LENGTH, 255);
    equal(fileNameOf("../../etc/cron.d/x"), "....etccron.dx");
    equal(fileNameOf("C:\\Windows\\system32\\x.csv"), "C:Windowssystem32x.csv");
    equal(fileNameOf("/tmp/elements-payroll-absolute"), "tmpelements-payroll-absolute");
    equal(fileNameOf("march\r\nSet-Cookie: a=b\u0000\u001b[2J\u007f\u0085.csv"), "marchSet-Cookie: a=b[2J.csv");
    equal(fileNameOf("Löhne März 2043.csv"), "Löhne März 2043.csv");
    equal(fileNameOf("a".repeat(200_000)).length, 255);
    equal(fileNameOf("/".repeat(200_000)), "");
    equal(fileNameOf(undefined as unknown as string), "");

    /* The name of an imported file is cleaned before the file's row is written, and the report shows the same text. */
    const file = acmeFile(`../../etc/x\n${"n".repeat(400)}.csv`, ["2043-03-14,800000,150000,50000,500000"]);
    const report = await importFiles([file]);
    const name = `....etcx${"n".repeat(247)}`;

    equal(report.files.map((each) => [each.imported, each.name]), [[true, name]]);

    const stored = db.query<{ name: string }>`
      select f.name
      from payroll.files f
      join payroll.payRuns r on r.fileId = f.id
      where r.paidOn = '2043-03-14'
    `.all();

    equal(stored.map((row) => row.name), [name]);

    /* A refused file's name is cleaned too. */
    const refusedReport = await importFiles([{ name: "..\\..\\notes\u0007.txt", bytes: new TextEncoder().encode("hello") }]);

    equal(refusedReport.files.map((each) => [each.imported, each.name]), [[false, "....notes.txt"]]);
  });

  test("a line named __proto__ or constructor is stored and read back as a line like any other", async () => {
    configure({}, { providers: [acme] });

    const recorded = await recordPayRun({
      vendor: "acme",
      vendorId: "line-names-2042",
      paidOn: "2042-03-14",
      grossCents: 300,
      employeeTaxesCents: 0,
      employerTaxesCents: 0,
      benefitsEmployerCents: 0,
      deductionsCents: 0,
      netPayCents: 300,
      totalCents: 300,
      details: {
        employees: 1,
        earnings: Object.fromEntries([["__proto__", 100], ["constructor", 200]]),
        employeeTaxes: {},
        employerTaxes: {},
        deductions: {},
        employerBenefits: {},
        withdrawals: [],
        notes: [],
      },
    });

    const earnings = findPayRun(recorded.payRun.id).details.earnings;

    equal(Object.entries(earnings).toSorted(([a], [b]) => a.localeCompare(b)), [["__proto__", 100], ["constructor", 200]]);

    /* An entity whose name is a member of every object is not a known entity, and stays as written. */
    equal(
      readSheet('<row r="1"><c r="A1" t="str"><v>&valueof;&constructor;&amp;</v></c></row>', { sharedStrings: [], dateStyles: [], date1904: false }),
      [[{ type: "string", value: "&valueof;&constructor;&" }]],
    );
  });

  test("40 debits that no set of adds up to the total are answered within the step count", () => {
    /* Forty even amounts, each twice the one before, and an odd total: every set has another sum, and none is the total. */
    const hostile = Array.from({ length: 40 }, (unused, at) => debit(at, 2 ** (at + 1)));
    const totalCents = 2 ** 41 + 2 ** 39 + 1;
    const steps = { count: 0 };

    equal(debitsPaying(totalCents, [], hostile, steps), null);
    equal(steps.count > MAX_MATCH_STEPS, true);
    equal(steps.count < MAX_MATCH_STEPS * 4, true);

    /* With so many debits, a run is matched to one debit of exactly each amount its file says is withdrawn. */
    const netPay = debit(100, 2 ** 41);
    const taxes = debit(101, 2 ** 39 + 1);
    const again = { count: 0 };

    equal(debitsPaying(totalCents, [2 ** 41, 2 ** 39 + 1], [...hostile, taxes, netPay], again), [netPay, taxes]);
    equal(again.count < MAX_MATCH_STEPS * 4, true);

    /* A withdrawal with no debit of its amount leaves the run waiting. */
    equal(debitsPaying(totalCents, [2 ** 41, 2 ** 39 + 1], [...hostile, netPay], { count: 0 }), null);
  });

  test("up to 12 debits, the answer is the one the search of every set gave", () => {
    /* A fixed sequence of numbers, so every run of the test has the same lists. */
    let seed = 20401224;

    function next(below: number): number {
      seed = (seed * 1103515245 + 12345) % 2147483648;

      /* The high bits: the low bits of this sequence repeat after a few numbers. */
      return Math.floor(seed / 65536) % below;
    }

    let withSet = 0;

    for (let round = 0; round < 400; round++) {
      const debits = Array.from({ length: 1 + next(12) }, (unused, at) => debit(at, (1 + next(9)) * 100 - (next(4) === 0 ? 1000 : 0)));

      /* Half the totals are the sum of some of the debits, so a set exists. */
      const some = debits.filter((each) => each.amountCents > 0 && next(2) === 0);
      const totalCents = next(2) === 0 && some.length > 0 ? some.reduce((sum, each) => sum + each.amountCents, 0) : 100 + next(4000);
      const steps = { count: 0 };
      const found = debitsPaying(totalCents, [], debits, steps);
      const before = everySetPaying(totalCents, debits);

      equal([round, found?.map((each) => each.id) ?? null], [round, before?.map((each) => each.id) ?? null]);
      equal(steps.count <= MAX_MATCH_STEPS, true);

      withSet += found && found.length > 1 ? 1 : 0;
    }

    /* The lists are not all of the easy kind: many have a set of two debits or more. */
    equal(withSet > 50, true);
  });
});
