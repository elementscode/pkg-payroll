import { test, equal } from "@elements/app";
import { Cell, cellCents, cellText, readCsv, readWorkbook, serialToDay, sheetNamed } from "./xlsx";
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
    equal(runs.rows[0][1], text("Gross <pay> & \"tips\""));
    equal(runs.rows[1], []);
    equal(runs.rows[2], [day("2031-03-14"), number(1250.5), null, text("after an empty cell")]);
    equal(cellCents(runs.rows[2][1]), 125050);

    const people = sheetNamed(workbook, "People")!;

    equal(people.rows[1], [text("Ada Example"), day("1999-12-31")]);
    equal(cellText(people.rows[1][1]), "1999-12-31");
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
