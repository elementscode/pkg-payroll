import { test, equal } from "@elements/app";
import { Cell, Sheet, SheetTable, cellCents, cellText, readCsv, readSheet, readWorkbook, serialToDay, sheetNamed } from "./xlsx";
import { dayToSerial, writeWorkbook } from "./xlsx-writer";

function text(value: string): Cell {
  return { type: "string", value };
}

function number(value: number): Cell {
  return { type: "number", value };
}

function day(value: string): Cell {
  return { type: "date", value };
}

/* The message of the error a function throws, or "" when it throws nothing. */
function refusal(run: () => number): string {
  try {
    run();
  }
  catch (error) {
    return (error as Error).message;
  }

  return "";
}

test("xlsx", () => {
  test("readWorkbook reads shared strings, numbers, dates and empty cells from two sheets", () => {
    const bytes = writeWorkbook([
      {
        name: "Runs",
        rows: [
          [text("Check date"), text("Gross <pay> & \"tips\""), text("Note")],
          [],
          [day("2031-03-14"), number(1250.5), null, text("after an empty cell")],
        ],
      },
      {
        name: "People",
        inlineStrings: true,
        rows: [
          [text("Name"), text("Hired")],
          [text("Ada Example"), day("1999-12-31")],
        ],
      },
    ]);

    const workbook = readWorkbook(bytes);

    equal(workbook.sheets.map((sheet) => sheet.name), ["Runs", "People"]);

    const runs = sheetNamed(workbook, "Runs")!;

    equal(runs.rows.length, 3);
    equal(runs.rows[0]![1], text("Gross <pay> & \"tips\""));

    /* The file leaves the empty row 2 out, so the sheet has no row at that place. */
    equal([runs.rows[1], Object.keys(runs.rows)], [undefined, ["0", "2"]]);

    /* The cell the file leaves out is not in the row: it reads as undefined, and as an empty cell. */
    equal(Array.from(runs.rows[2]!, (cell) => cell ?? "left out"), [day("2031-03-14"), number(1250.5), "left out", text("after an empty cell")]);
    equal([cellText(runs.rows[2]![2]), cellCents(runs.rows[2]![2])], ["", 0]);
    equal(cellCents(runs.rows[2]![1]), 125050);

    const people = sheetNamed(workbook, "People")!;

    equal(people.rows[1], [text("Ada Example"), day("1999-12-31")]);
    equal(cellText(people.rows[1]![1]), "1999-12-31");
  });

  test("serial dates follow Excel's 1900 calendar, with its day 60", () => {
    equal(serialToDay(1), "1900-01-01");
    equal(serialToDay(59), "1900-02-28");
    equal(serialToDay(61), "1900-03-01");
    equal(serialToDay(44939), "2023-01-13");
    equal(serialToDay(44939.75), "2023-01-13");
    equal(serialToDay(0, true), "1904-01-01");
    equal(dayToSerial("2023-01-13"), 44939);
    equal(dayToSerial("1900-01-01"), 1);
  });

  test("cellCents reads an amount written as text, and a negative in parentheses", () => {
    equal(cellCents(text("1,250.00")), 125000);
    equal(cellCents(text("$1,250.5")), 125050);
    equal(cellCents(text("-12.34")), -1234);
    equal(cellCents(text("(1,234.56)")), -123456);
    equal(cellCents(text("($0.07)")), -7);
    equal(cellCents(text("  ")), 0);
    equal(cellCents(null), 0);
    equal(cellCents(undefined), 0);
  });

  test("an amount is read one way, and text written any other way is refused, never read as another amount", () => {
    equal(cellCents(text("1,234.56")), 123456);
    equal(cellCents(text("1,234,567.89")), 123456789);
    equal(cellCents(text("(1,234.56)")), -123456);
    equal(cellCents(text("-1234.5")), -123450);
    equal(cellCents(text("-$5")), -500);
    equal(cellCents(text("$-5.25")), -525);
    equal(cellCents(text(".5")), 50);
    equal(cellCents(text("12.")), 1200);
    equal(cellCents(text("(0.00)")), 0);
    equal(cellCents(text("")), 0);
    equal(cellCents(null), 0);

    /* The cents after a comma, as in Germany and France: 1.234,56 is not 1 dollar and 23 cents. */
    equal(refusal(() => cellCents(text("1.234,56"))), 'The text "1.234,56" is not an amount.');
    equal(refusal(() => cellCents(text("1 234,56"))), 'The text "1 234,56" is not an amount.');
    equal(refusal(() => cellCents(text("1234,56"))), 'The text "1234,56" is not an amount.');
    equal(refusal(() => cellCents(text("12,34.56"))), 'The text "12,34.56" is not an amount.');
    equal(refusal(() => cellCents(text("1.234"))), 'The text "1.234" is not an amount.');
    equal(refusal(() => cellCents(text("1 234.56"))), 'The text "1 234.56" is not an amount.');
    equal(refusal(() => cellCents(text("(-5)"))), 'The text "(-5)" is not an amount.');
    equal(refusal(() => cellCents(text("--5"))), 'The text "--5" is not an amount.');
    equal(refusal(() => cellCents(text("1e3"))), 'The text "1e3" is not an amount.');

    /* A number cell holds what Excel holds. A part of a cent is refused, and the hair a binary fraction is off is not. */
    equal(cellCents(number(0.07)), 7);
    equal(cellCents(number(1250.5)), 125050);
    equal(cellCents(number(-19.99)), -1999);
    equal(refusal(() => cellCents(number(12.345))), 'The text "12.345" is not an amount.');

    /* A text of 200,000 digits is refused by its length, before any expression runs on it. */
    equal(refusal(() => cellCents(text("1".repeat(200_000)))).endsWith("is not an amount."), true);
  });

  test("cellCents refuses text that is not an amount, and names the text", () => {
    equal(refusal(() => cellCents(text("n/a"))), 'The text "n/a" is not an amount.');
    equal(refusal(() => cellCents(text("12.3.4"))), 'The text "12.3.4" is not an amount.');
    equal(refusal(() => cellCents(text("(12"))), 'The text "(12" is not an amount.');
    equal(refusal(() => cellCents(day("2031-03-14"))), 'The text "2031-03-14" is not an amount.');
  });

  test("a SheetTable reads cells by heading and names the row, the column and the text it cannot read", () => {
    const sheet: Sheet = {
      name: "runs",
      rows: [
        [text("Acme register")],
        [text("Pay day"), text(" Net pay "), text("Paid")],
        [],
        [text("3/14/2031 - Bonus"), text("(1,000.00)"), number(12.5)],
        [day("2031-03-31"), text("about 500"), null],
      ],
    };

    const table = SheetTable.find(sheet, "The runs sheet of the Acme export", ["Pay day", "Net pay"])!;
    const [first, second] = table.rows;

    equal(table.rows.map((row) => row.number), [4, 5]);
    equal(table.day(first, "Pay day"), "2031-03-14");
    equal(table.day(second, "Pay day"), "2031-03-31");
    equal(table.text(first, "Pay day"), "3/14/2031 - Bonus");
    equal(table.cents(first, "Net pay"), -100000);
    equal(table.cents(first, "Paid"), 1250);
    equal(table.cents(second, "Paid"), 0);

    equal(
      refusal(() => table.cents(second, "Net pay")),
      'The runs sheet of the Acme export has "about 500" in the Net pay column of row 5, and that text is not an amount.',
    );

    equal(refusal(() => table.cents(first, "Gross")), "The runs sheet of the Acme export has no Gross column.");
    equal(SheetTable.find(sheet, "The runs sheet", ["Pay day", "Gross"]), undefined);
  });

  test("a sheet refuses a row or a cell past the end of a sheet, before it pushes empty rows for it", () => {
    const context = { sharedStrings: [], dateStyles: [], date1904: false };

    const sparse = readSheet('<row r="2"><c r="B2"><v>7</v></c></row>', context);

    /* Row 1 and cell A2 are left out of the file, and are not in the arrays. */
    equal([sparse.length, Object.keys(sparse), Object.keys(sparse[1]!)], [2, ["1"], ["1"]]);
    equal([sparse[0], sparse[1]![0], sparse[1]![1]], [undefined, undefined, number(7)]);

    equal(
      refusal(() => readSheet('<row r="1048577"><c r="A1048577"><v>7</v></c></row>', context).length),
      "The file is not an .xlsx file: a sheet has a row numbered 1048577.",
    );

    equal(
      refusal(() => readSheet('<row r="1"><c r="XFE1"><v>7</v></c></row>', context).length),
      "The file is not an .xlsx file: a sheet has a cell named XFE1.",
    );
  });

  test("readWorkbook refuses bytes that are not a zip archive", () => {
    let message = "";

    try {
      readWorkbook(new TextEncoder().encode("Check date,Gross\n2031-03-14,10\n"));
    }
    catch (error) {
      message = (error as Error).message;
    }

    equal(message, "The file is not an .xlsx file: it is not a zip archive.");
  });

  test("readCsv reads quoted fields, doubled quotes and both line endings", () => {
    const rows = readCsv('\ufeffName,Amount\r\n"Example, Ada","1,250.00"\n"She said ""hi""",3\n\n');

    equal(rows, [
      ["Name", "Amount"],
      ["Example, Ada", "1,250.00"],
      ['She said "hi"', "3"],
    ]);
  });
});
