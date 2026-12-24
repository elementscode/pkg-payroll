import { ValidationError } from "@elements/app";
import { inflateRawSync } from "#zlib";

/*
 * Every refusal this file throws is a ValidationError: text written for
 * the person who dropped the file. `importFiles` shows the text of a
 * ValidationError and of no other error.
 */

/**
 * The most bytes one imported file has: 5 MB. `importFiles` and
 * `readWorkbook` refuse a longer file before they read it.
 */
export const MAX_FILE_BYTES = 5_000_000;

/**
 * The most bytes the parts of one .xlsx file unzip to, added up over every
 * part the reader unzips: 50 MB. A part is never unzipped past what is left
 * of this number.
 */
export const MAX_UNZIPPED_BYTES = 50_000_000;

/**
 * The most rows and cells the sheets of one .xlsx file hold, added up over
 * every sheet: 5,000,000, the same number as MAX_FILE_BYTES. A row or a
 * cell the file leaves out before one it names counts, because the reader
 * stores an empty one for it.
 */
export const MAX_CELLS = MAX_FILE_BYTES;

/* The two refusals of a file that is past a maximum. Each states the maximum. */
export const TOO_LARGE = "The file is larger than 5 MB.";
const TOO_MUCH_UNZIPPED = "The file is not read: its sheets unzip to more than 50 MB.";
const TOO_MANY_CELLS = "The file is not read: its sheets have more than 5,000,000 rows and cells.";

/**
 * One cell of a sheet. A string cell holds its text. A number cell holds its
 * number. A date cell holds a calendar day, "2026-12-15": a number cell whose
 * style is a date format, read as an Excel serial date. An empty cell is null.
 */
export type Cell =
  | { type: "string"; value: string }
  | { type: "number"; value: number }
  | { type: "date"; value: string }
  | null;

/**
 * A sheet as rows of cells. rows[0] is row 1 of the sheet and a row's [0] is
 * column A, so a row number and a column letter always find the same cell.
 * The rows are stored sparsely. A row the file leaves out is not in the
 * array: `rows[n]` is undefined for it, and `rows.length` is the number of
 * the sheet's last row. A cell the file leaves out is not in its row:
 * `row[n]` is undefined for it. `cellText`, `cellNumber`, `cellCents` and
 * `cellDay` read an undefined cell as an empty one. A loop over a sheet
 * visits the rows it has with `rows.forEach` or `Object.keys(rows)`, never
 * by counting to `rows.length`.
 */
export interface Sheet {
  name: string;
  rows: (Cell[] | undefined)[];
}

/** The sheets of an .xlsx file, in the order of the workbook's tabs. */
export interface Workbook {
  sheets: Sheet[];
}

/** The sheet with a name, or undefined when the workbook has none. */
export function sheetNamed(workbook: Workbook, name: string): Sheet | undefined {
  return workbook.sheets.find((sheet) => sheet.name === name);
}

/** The cell as text: a string as it is, a number or a date written out, "" when empty. */
export function cellText(cell: Cell | undefined): string {
  if (!cell) {
    return "";
  }

  return String(cell.value);
}

/*
 * The digits of an amount, with no sign and no "$": whole dollars written
 * plainly ("1250") or with a comma before each group of three digits
 * ("1,250"), then at most two decimals after a point ("1,250.5", "12."), or
 * a point and one or two decimals alone (".5"). Each character is read
 * once: the expression is anchored and no two parts of it can match the same
 * character.
 */
const AMOUNT_DIGITS = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{0,2})?$|^\.\d{1,2}$/;

/* The longest text read as an amount. A longer text is not an amount, and no expression runs on it. */
const MAX_AMOUNT_LENGTH = 40;

/*
 * The number an amount written as text holds, or undefined when the text is
 * not an amount written the one way this reads: a point before the cents
 * and commas between groups of three digits. "$1,250.00" is 1250,
 * "-1234.5" is -1234.5, and "(1,234.56)" is -1234.56, because accounting
 * notation writes a negative amount in parentheses. A "-" comes before or
 * after the "$". Any other text is refused and never read as some other
 * amount: "1.234,56" and "1 234,56", which write the cents after a comma,
 * a third decimal, a space between digits, and two signs at once.
 */
function amountOf(text: string): number | undefined {
  let digits = text.trim();
  let negative = false;

  if (digits.length > MAX_AMOUNT_LENGTH) {
    return undefined;
  }

  if (digits.startsWith("(") && digits.endsWith(")")) {
    digits = digits.slice(1, -1);
    negative = true;
  }
  else if (digits.startsWith("-")) {
    digits = digits.slice(1);
    negative = true;
  }

  if (digits.startsWith("$")) {
    digits = digits.slice(1);

    if (!negative && digits.startsWith("-")) {
      digits = digits.slice(1);
      negative = true;
    }
  }

  if (!AMOUNT_DIGITS.test(digits)) {
    return undefined;
  }

  const amount = Number(digits.replaceAll(",", ""));

  return negative ? -amount : amount;
}

/**
 * The number of a number cell, or of a string cell that holds an amount such
 * as "1,250.00" or "(1,250.00)", which is negative. An empty cell and a cell
 * of spaces are 0. It throws a ValidationError that names the text when a cell holds
 * anything else, so an amount that cannot be read is never counted as 0.
 */
export function cellNumber(cell: Cell | undefined): number {
  if (!cell) {
    return 0;
  }

  if (cell.type === "number") {
    return cell.value;
  }

  if (cell.type === "string" && cell.value.trim() === "") {
    return 0;
  }

  const amount = cell.type === "string" ? amountOf(cell.value) : undefined;

  if (amount === undefined) {
    throw new ValidationError(`The text "${cell.value}" is not an amount.`);
  }

  return amount;
}

/**
 * A cell that holds dollars, as whole cents. It throws as `cellNumber`
 * does, and also for a number cell that holds a part of a cent, such as
 * 12.345, so no amount is rounded to cents the file does not state.
 */
export function cellCents(cell: Cell | undefined): number {
  const cents = cellNumber(cell) * 100;
  const whole = Math.round(cents);

  /* A number cell is a binary fraction, so 0.07 times 100 is a hair off 7. A thousandth of a cent is far past that. */
  if (!(Math.abs(cents - whole) < 0.001)) {
    throw new ValidationError(`The text "${cellText(cell)}" is not an amount.`);
  }

  return whole === 0 ? 0 : whole;
}

/**
 * The calendar day of a date cell, or of a text cell that starts with a day
 * written year first ("2031-06-13", "2031/06/13") or month first
 * ("6/13/2031"). Undefined for any other cell.
 */
export function cellDay(cell: Cell | undefined): string | undefined {
  if (!cell) {
    return undefined;
  }

  if (cell.type === "date") {
    return cell.value;
  }

  const text = cellText(cell).trim();
  const yearFirst = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(text);

  if (yearFirst) {
    return `${yearFirst[1]}-${yearFirst[2]}-${yearFirst[3]}`;
  }

  const monthFirst = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);

  if (monthFirst) {
    return `${monthFirst[3]}-${monthFirst[1].padStart(2, "0")}-${monthFirst[2].padStart(2, "0")}`;
  }

  return undefined;
}

/** One row under the headings of a `SheetTable`. number is the row's number in the sheet, from 1. */
export interface SheetRow {
  number: number;
  cells: Cell[];
}

/**
 * A sheet read by its column headings. `title` names the sheet in an error,
 * as the start of a sentence: "The payrolls sheet of the Acme export".
 * `headerRow` is the position in `sheet.rows` of the row of headings.
 */
export class SheetTable {
  private columns = new Map<string, number>();

  constructor(private sheet: Sheet, private title: string, private headerRow: number = 0) {
    (sheet.rows[headerRow] ?? []).forEach((cell: Cell, column: number) => {
      const heading = cellText(cell).trim();

      if (heading !== "") {
        this.columns.set(heading, column);
      }
    });
  }

  /**
   * The table whose row of headings is the first of the sheet's first 30
   * rows that has every one of `headings`, or undefined when no row has.
   */
  static find(sheet: Sheet, title: string, headings: string[]): SheetTable | undefined {
    for (let row = 0; row < Math.min(sheet.rows.length, 30); row++) {
      const table = new SheetTable(sheet, title, row);

      if (headings.every((heading) => table.has(heading))) {
        return table;
      }
    }

    return undefined;
  }

  has(heading: string): boolean {
    return this.columns.has(heading);
  }

  /** The rows under the headings that have a cell in them, each with its row number in the sheet. */
  get rows(): SheetRow[] {
    const rows: SheetRow[] = [];

    /* The keys of the array are the places of the rows the sheet has, in order, so a row left out costs nothing. */
    for (const key of Object.keys(this.sheet.rows)) {
      const index = Number(key);
      const cells = this.sheet.rows[index];

      if (index > this.headerRow && cells && cells.some((cell) => cell !== null)) {
        rows.push({ number: index + 1, cells });
      }
    }

    return rows;
  }

  /** The cell of a row under a heading. It throws when the sheet has no such column. */
  cell(row: SheetRow, heading: string): Cell | undefined {
    const column = this.columns.get(heading);

    if (column === undefined) {
      throw new ValidationError(`${this.title} has no ${heading} column.`);
    }

    return row.cells[column];
  }

  text(row: SheetRow, heading: string): string {
    return cellText(this.cell(row, heading)).trim();
  }

  day(row: SheetRow, heading: string): string | undefined {
    return cellDay(this.cell(row, heading));
  }

  /**
   * The cell as whole cents. It throws a ValidationError that names the row, the
   * column and the text when the cell holds text that is not an amount.
   */
  cents(row: SheetRow, heading: string): number {
    const cell = this.cell(row, heading);

    try {
      return cellCents(cell);
    }
    catch {
      throw new ValidationError(
        `${this.title} has "${cellText(cell)}" in the ${heading} column of row ${row.number}, and that text is not an amount.`,
      );
    }
  }
}

/* A file inside the zip, as the central directory lists it. */
interface ZipEntry {
  method: number;
  compressedSize: number;
  headerOffset: number;
}

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;

/*
 * Reads the zip's central directory: the list at the end of the file that
 * names every file in it and where its bytes start.
 */
function readDirectory(view: DataView, bytes: Uint8Array): Map<string, ZipEntry> {
  let end = -1;

  /* The end record is the last 22 bytes, or earlier when the zip has a comment. */
  for (let at = bytes.length - 22; at >= 0; at--) {
    if (view.getUint32(at, true) === END_OF_DIRECTORY) {
      end = at;
      break;
    }
  }

  if (end < 0) {
    throw new ValidationError("The file is not an .xlsx file: it is not a zip archive.");
  }

  const count = view.getUint16(end + 10, true);
  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder();
  let at = view.getUint32(end + 16, true);

  for (let index = 0; index < count; index++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== DIRECTORY_ENTRY) {
      throw new ValidationError("The file is not an .xlsx file: its zip directory is damaged.");
    }

    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));

    entries.set(name, {
      method: view.getUint16(at + 10, true),
      compressedSize: view.getUint32(at + 20, true),
      headerOffset: view.getUint32(at + 42, true),
    });

    at += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

/*
 * The files of a zip archive, each unzipped to text when it is asked for.
 * The archive is read in memory only: a file is found by the exact name the
 * reader asks for, in a map, so a name in the archive is never a path on
 * disk and nothing is written. Every unzipped byte is taken from
 * MAX_UNZIPPED_BYTES, also when one file is asked for many times.
 */
class Zip {
  private view: DataView;
  private entries: Map<string, ZipEntry>;
  private unzippedLeft = MAX_UNZIPPED_BYTES;

  constructor(private bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.entries = readDirectory(this.view, bytes);
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  text(name: string): string {
    const entry = this.entries.get(name);

    if (!entry) {
      throw new ValidationError(`The file is not an .xlsx file: it has no ${name}.`);
    }

    const at = entry.headerOffset;

    if (at + 30 > this.bytes.length || this.view.getUint32(at, true) !== LOCAL_HEADER) {
      throw new ValidationError("The file is not an .xlsx file: its zip archive is damaged.");
    }

    /* The local header repeats the name and has its own extra field, then the data. */
    const start = at + 30 + this.view.getUint16(at + 26, true) + this.view.getUint16(at + 28, true);
    const data = this.bytes.subarray(start, start + entry.compressedSize);

    if (entry.method === 0) {
      return new TextDecoder().decode(this.counted(data));
    }

    if (entry.method !== 8) {
      throw new ValidationError(`The file is not an .xlsx file: ${name} uses a compression this reader does not know.`);
    }

    if (this.unzippedLeft <= 0) {
      throw new ValidationError(TOO_MUCH_UNZIPPED);
    }

    let inflated: Uint8Array;

    /* zlib stops and throws when the output would pass maxOutputLength, so no more than that is ever held. */
    try {
      inflated = inflateRawSync(data, { maxOutputLength: this.unzippedLeft });
    }
    catch (error) {
      if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
        throw new ValidationError(TOO_MUCH_UNZIPPED);
      }

      throw new ValidationError("The file is not an .xlsx file: its zip archive is damaged.");
    }

    return new TextDecoder().decode(this.counted(inflated));
  }

  /* Takes a part's unzipped bytes from what is left of MAX_UNZIPPED_BYTES, and throws when they pass it. */
  private counted(part: Uint8Array): Uint8Array {
    if (part.length > this.unzippedLeft) {
      throw new ValidationError(TOO_MUCH_UNZIPPED);
    }

    this.unzippedLeft -= part.length;

    return part;
  }
}

/* One tag of an XML document, or the text between two tags. */
interface XmlToken {
  kind: "open" | "close" | "text";

  /* The tag's name without a namespace prefix. For text, the decoded text. */
  name: string;
  attributes: string;
  selfClosing: boolean;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeEntities(text: string): string {
  if (!text.includes("&")) {
    return text;
  }

  /* A name is at most eight characters, so the expression reads no more than ten characters at one "&". */
  return text.replace(/&(#x[0-9a-fA-F]{1,8}|#[0-9]{1,8}|[a-z]{1,8});/g, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code = name.startsWith("#x") ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);

      /* A number past the last code point is left as it is written. */
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }

    /* Only a name the table itself holds: a name is text from the file. */
    return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : whole;
  });
}

/*
 * Walks an XML document tag by tag. Declarations and comments are skipped.
 * Each "<" and the ">" that ends its tag are found with indexOf, from the
 * end of the tag before, so every character of the document is read once.
 * A "<" with no ">" after it ends the walk.
 */
export function* tokens(xml: string): Generator<XmlToken> {
  let at = 0;

  while (at < xml.length) {
    const open = xml.indexOf("<", at);

    if (open !== at) {
      const text = open < 0 ? xml.slice(at) : xml.slice(at, open);

      yield { kind: "text", name: decodeEntities(text), attributes: "", selfClosing: false };
    }

    if (open < 0) {
      return;
    }

    const close = xml.indexOf(">", open + 1);

    if (close < 0) {
      return;
    }

    const tag = xml.slice(open + 1, close);

    at = close + 1;

    if (tag.startsWith("/")) {
      yield { kind: "close", name: localName(tag.slice(1)), attributes: "", selfClosing: false };
    }
    else if (!tag.startsWith("?") && !tag.startsWith("!")) {
      const selfClosing = tag.endsWith("/");
      const body = selfClosing ? tag.slice(0, -1) : tag;
      const space = body.search(/\s/);
      const name = space < 0 ? body : body.slice(0, space);

      yield {
        kind: "open",
        name: localName(name),
        attributes: space < 0 ? "" : body.slice(space),
        selfClosing,
      };
    }
  }
}

function localName(name: string): string {
  const colon = name.indexOf(":");

  return (colon < 0 ? name : name.slice(colon + 1)).trim();
}

/* The value of one attribute of a tag, or undefined. The name may carry a prefix, as in r:id. */
function attribute(attributes: string, name: string): string | undefined {
  let from = 0;

  /* Each turn starts after the name it found, so the text of the tag is read once for each quote character. */
  while (true) {
    const found = attributes.indexOf(name, from);

    if (found < 0) {
      return undefined;
    }

    from = found + name.length;

    /* The name starts the text or follows a space: "id" is not found inside "r:id". */
    if (found > 0 && !isXmlSpace(attributes[found - 1])) {
      continue;
    }

    let at = from;

    while (isXmlSpace(attributes[at])) {
      at++;
    }

    if (attributes[at] !== "=") {
      continue;
    }

    at++;

    while (isXmlSpace(attributes[at])) {
      at++;
    }

    const quote = attributes[at];

    if (quote !== '"' && quote !== "'") {
      continue;
    }

    const end = attributes.indexOf(quote, at + 1);

    if (end >= 0) {
      return decodeEntities(attributes.slice(at + 1, end));
    }
  }
}

/* The four characters XML counts as white space. */
function isXmlSpace(char: string | undefined): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\r";
}

/*
 * The text without each part that starts with `open` and ends with the next
 * `close`. A part is found with indexOf from the end of the part before, and
 * the walk ends at the first `open` that has no `close` after it, so the
 * text is read once.
 */
function withoutParts(text: string, open: string, close: string): string {
  let kept = "";
  let at = 0;

  while (at < text.length) {
    const start = text.indexOf(open, at);
    const end = start < 0 ? -1 : text.indexOf(close, start + 1);

    if (end < 0) {
      break;
    }

    kept += text.slice(at, start);
    at = end + 1;
  }

  return kept + text.slice(at);
}

/* xl/sharedStrings.xml: the strings that cells refer to by their position. */
function readSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  let current = "";
  let inText = false;
  let phonetic = 0;

  for (const token of tokens(xml)) {
    if (token.kind === "open") {
      if (token.name === "si") {
        current = "";

        if (token.selfClosing) {
          strings.push("");
        }
      }
      else if (token.name === "rPh" && !token.selfClosing) {
        /* A phonetic reading of the text, which is not part of the string. */
        phonetic++;
      }
      else if (token.name === "t" && !token.selfClosing) {
        inText = true;
      }
    }
    else if (token.kind === "close") {
      if (token.name === "si") {
        strings.push(current);
      }
      else if (token.name === "rPh") {
        phonetic--;
      }
      else if (token.name === "t") {
        inText = false;
      }
    }
    else if (inText && phonetic === 0) {
      current += token.name;
    }
  }

  return strings;
}

/* The number formats Excel builds in that show a date or a time. */
function isBuiltInDateFormat(id: number): boolean {
  return (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58);
}

/*
 * Whether a custom format code shows a date. Text in quotes, colours and
 * currency in brackets, and the characters after _ * and \ are not part of
 * the pattern, so they are taken out before looking for a date letter.
 */
function isDateFormatCode(code: string): boolean {
  const pattern = withoutParts(withoutParts(code, '"', '"'), "[", "]").replace(/[_*\\]./g, "");

  return /[dmyhs]/i.test(pattern);
}

/* xl/styles.xml: for each cell style, whether its number format is a date. */
function readDateStyles(xml: string): boolean[] {
  const customDates = new Map<number, boolean>();
  const styles: boolean[] = [];
  let inCellXfs = false;

  for (const token of tokens(xml)) {
    if (token.kind === "open" && token.name === "numFmt") {
      const id = Number(attribute(token.attributes, "numFmtId"));

      customDates.set(id, isDateFormatCode(attribute(token.attributes, "formatCode") ?? ""));
    }
    else if (token.kind === "open" && token.name === "cellXfs") {
      inCellXfs = !token.selfClosing;
    }
    else if (token.kind === "close" && token.name === "cellXfs") {
      inCellXfs = false;
    }
    else if (token.kind === "open" && token.name === "xf" && inCellXfs) {
      const id = Number(attribute(token.attributes, "numFmtId") ?? "0");

      styles.push(customDates.get(id) ?? isBuiltInDateFormat(id));
    }
  }

  return styles;
}

const DAY_MS = 86400000;

/**
 * The calendar day of an Excel serial date, as "2026-12-15". In the 1900
 * system day 1 is 1900-01-01 and day 60 is 1900-02-29, a day that never
 * existed, so every serial after it is one more than the true day count.
 * A workbook in the 1904 system counts days from 1904-01-01.
 */
export function serialToDay(serial: number, date1904: boolean = false): string {
  const whole = Math.floor(serial);

  if (date1904) {
    return new Date(Date.UTC(1904, 0, 1) + whole * DAY_MS).toISOString().slice(0, 10);
  }

  if (whole === 60) {
    return "1900-02-29";
  }

  const epoch = whole < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);

  return new Date(epoch + whole * DAY_MS).toISOString().slice(0, 10);
}

/* The column of a cell reference such as "AB12", counted from 0 for A. */
function columnIndex(reference: string): number {
  let column = 0;

  for (let at = 0; at < reference.length; at++) {
    const code = reference.charCodeAt(at) & ~32;

    if (code < 65 || code > 90) {
      break;
    }

    column = column * 26 + (code - 64);
  }

  return column - 1;
}

/*
 * The most places left out before a row or a cell that are counted with it:
 * 1,024. An array may keep room for a gap shorter than this, so the room is
 * counted. A longer gap is kept as no room at all.
 */
const MAX_GAP = 1024;

/* The most rows and columns the .xlsx format gives a sheet: row 1,048,576 and column XFD. */
const MAX_ROWS = 1048576;
const MAX_COLUMNS = 16384;

export interface SheetContext {
  sharedStrings: string[];
  dateStyles: boolean[];
  date1904: boolean;

  /*
   * How many more rows and cells the workbook's sheets may store, out of
   * MAX_CELLS. `readSheet` takes each row and cell it stores from it, and a
   * context without it starts at MAX_CELLS.
   */
  cellsLeft?: number;
}

/* The typed cell for a cell's type attribute, style and text. */
function toCell(type: string, style: number, text: string, context: SheetContext): Cell {
  if (type === "s") {
    return { type: "string", value: context.sharedStrings[Number(text)] ?? "" };
  }

  if (type === "inlineStr" || type === "str" || type === "e") {
    return { type: "string", value: text };
  }

  if (type === "b") {
    return { type: "string", value: text === "1" ? "TRUE" : "FALSE" };
  }

  if (type === "d") {
    return { type: "date", value: text.slice(0, 10) };
  }

  if (text === "") {
    return null;
  }

  const value = Number(text);

  if (Number.isNaN(value)) {
    return { type: "string", value: text };
  }

  if (context.dateStyles[style]) {
    return { type: "date", value: serialToDay(value, context.date1904) };
  }

  return { type: "number", value };
}

/*
 * One worksheet's XML as rows of typed cells. It throws when a row's number
 * or a cell's column is past the end of a sheet. It is exported for this
 * package's tests.
 *
 * The rows are stored sparsely: a row is put at its own place in the array,
 * and a cell at its own place in its row, and nothing is stored for the
 * rows and cells the file leaves out. So a sheet whose one cell is at row
 * 100,000 is read and holds one row, and a few characters that name the
 * last row or the last column of a sheet store one row or one cell.
 *
 * What is counted is what the XML has: one for each row element and one
 * for each cell element that is stored, and with it the places left out
 * just before it, up to MAX_GAP of them, because an array may keep room for
 * a short gap. The count is checked before anything is stored, and the
 * sheets of one workbook together count at most MAX_CELLS.
 */
export function readSheet(xml: string, context: SheetContext): (Cell[] | undefined)[] {
  const rows: (Cell[] | undefined)[] = [];
  let row: Cell[] = [];
  let rowNumber = 0;
  let column = -1;
  let type = "";
  let style = 0;
  let text = "";
  let inCell = false;

  /* v holds a cell's value and t the text of an inline string. */
  let inValue = false;

  /* Counts one row or cell about to be stored `gap` places past the end of its array, and throws when the workbook has no more left. */
  function take(gap: number): void {
    const count = 1 + Math.min(Math.max(gap, 0), MAX_GAP);
    const totalLeft = context.cellsLeft ?? MAX_CELLS;

    if (count > totalLeft) {
      throw new ValidationError(TOO_MANY_CELLS);
    }

    context.cellsLeft = totalLeft - count;
  }

  /* Puts the open row at its own place. The rows the file leaves out before it stay out of the array. */
  function storeRow(): void {
    if (rowNumber < 1) {
      return;
    }

    take(rowNumber - 1 - rows.length);
    rows[rowNumber - 1] = row;
  }

  for (const token of tokens(xml)) {
    if (token.kind === "open") {
      if (token.name === "row") {
        const r = Number(attribute(token.attributes, "r") ?? rowNumber + 1);

        /* A row's number is its place in the array, so it is checked first. */
        if (!Number.isInteger(r) || r <= rowNumber || r > MAX_ROWS) {
          throw new ValidationError(`The file is not an .xlsx file: a sheet has a row numbered ${attribute(token.attributes, "r")}.`);
        }

        rowNumber = r;
        row = [];
        column = -1;

        if (token.selfClosing) {
          storeRow();
        }
      }
      else if (token.name === "c") {
        const reference = attribute(token.attributes, "r");

        column = reference ? columnIndex(reference) : column + 1;

        /* A cell's column is its place in the row, so it is checked first. */
        if (column < 0 || column >= MAX_COLUMNS) {
          throw new ValidationError(`The file is not an .xlsx file: a sheet has a cell named ${reference}.`);
        }

        type = attribute(token.attributes, "t") ?? "";
        style = Number(attribute(token.attributes, "s") ?? "0");
        text = "";
        inCell = !token.selfClosing;
      }
      else if (inCell && (token.name === "v" || token.name === "t") && !token.selfClosing) {
        inValue = true;
      }
    }
    else if (token.kind === "close") {
      if (token.name === "row") {
        storeRow();
      }
      else if (token.name === "c") {
        /* A "</c>" with no cell before it names no column. */
        if (column < 0) {
          continue;
        }

        /* The cell is put at its own place. The cells the file leaves out before it stay out of the row. */
        take(column - row.length);
        row[column] = toCell(type, style, text, context);
        inCell = false;
      }
      else if (token.name === "v" || token.name === "t") {
        inValue = false;
      }
    }
    else if (inValue) {
      text += token.name;
    }
  }

  return rows;
}

/* The path inside the zip that a relationship target names, from the xl folder. */
function partPath(target: string): string {
  if (target.startsWith("/")) {
    return target.slice(1);
  }

  return `xl/${target}`;
}

/**
 * Reads an .xlsx file into its sheets. An .xlsx file is a zip archive of XML
 * files: the workbook lists the sheets, the shared strings hold the text of
 * string cells, and the styles say which number cells are dates. It is
 * unzipped with Node's zlib, so it runs on the server only.
 *
 * It throws a ValidationError that says what is wrong when the bytes are not an .xlsx
 * file.
 *
 * @server
 */
export function readWorkbook(bytes: Uint8Array): Workbook {
  if (bytes.length > MAX_FILE_BYTES) {
    throw new ValidationError(TOO_LARGE);
  }

  const zip = new Zip(bytes);
  const workbookXml = zip.text("xl/workbook.xml");
  const targets = new Map<string, string>();

  for (const token of tokens(zip.text("xl/_rels/workbook.xml.rels"))) {
    if (token.kind === "open" && token.name === "Relationship") {
      targets.set(attribute(token.attributes, "Id") ?? "", attribute(token.attributes, "Target") ?? "");
    }
  }

  const context: SheetContext = {
    sharedStrings: zip.has("xl/sharedStrings.xml") ? readSharedStrings(zip.text("xl/sharedStrings.xml")) : [],
    dateStyles: zip.has("xl/styles.xml") ? readDateStyles(zip.text("xl/styles.xml")) : [],
    date1904: false,
  };

  const listed: { name: string; target: string }[] = [];

  for (const token of tokens(workbookXml)) {
    if (token.kind !== "open") {
      continue;
    }

    if (token.name === "workbookPr") {
      const date1904 = attribute(token.attributes, "date1904");

      context.date1904 = date1904 === "1" || date1904 === "true";
    }
    else if (token.name === "sheet") {
      const target = targets.get(attribute(token.attributes, "r:id") ?? "");

      if (target) {
        listed.push({ name: attribute(token.attributes, "name") ?? "", target });
      }
    }
  }

  /*
   * A part is unzipped and read once. Sheets that name the same part share
   * its rows, so a workbook that lists one part many times costs one read.
   */
  const parts = new Map<string, (Cell[] | undefined)[]>();

  return {
    sheets: listed.map((sheet) => {
      const path = partPath(sheet.target);
      let rows = parts.get(path);

      if (!rows) {
        rows = readSheet(zip.text(path), context);
        parts.set(path, rows);
      }

      return { name: sheet.name, rows };
    }),
  };
}

/**
 * Reads CSV text into rows of fields. A field in double quotes may hold
 * commas, line breaks and a doubled quote for one quote. Lines end with a
 * line feed, with or without a carriage return before it. A blank line is
 * left out.
 */
export function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  function endRow(): void {
    row.push(field);
    field = "";

    if (row.length > 1 || row[0] !== "") {
      rows.push(row);
    }

    row = [];
  }

  for (; at < text.length; at++) {
    const char = text[at];

    if (quoted) {
      if (char !== '"') {
        field += char;
      }
      else if (text[at + 1] === '"') {
        field += '"';
        at++;
      }
      else {
        quoted = false;
      }
    }
    else if (char === '"') {
      quoted = true;
    }
    else if (char === ",") {
      row.push(field);
      field = "";
    }
    else if (char === "\n") {
      endRow();
    }
    else if (char !== "\r") {
      field += char;
    }
  }

  if (field !== "" || row.length > 0) {
    endRow();
  }

  return rows;
}
