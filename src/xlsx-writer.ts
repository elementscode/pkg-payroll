import { deflateRawSync } from "#zlib";
import { Cell } from "./xlsx";

/** A sheet to write. With inlineStrings, each string is written in its cell and not in the shared strings. */
export interface NewSheet {
  name: string;
  rows: Cell[][];
  inlineStrings?: boolean;
}

const DAY_MS = 86400000;

/** The Excel serial date, in the 1900 system, of a calendar day such as "2026-12-15". */
export function dayToSerial(day: string): number {
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / DAY_MS);

  /* Before March 1900 the serial is one less, because Excel counts a 1900-02-29. */
  if (days <= 60) {
    return days - 1;
  }

  return days;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* The letters of a column counted from 0: 0 is A, 26 is AA. */
function columnName(index: number): string {
  let name = "";
  let rest = index + 1;

  while (rest > 0) {
    const letter = (rest - 1) % 26;

    name = String.fromCharCode(65 + letter) + name;
    rest = Math.floor((rest - 1 - letter) / 26);
  }

  return name;
}

let crcTable: Uint32Array | undefined;

/* The CRC-32 checksum a zip archive stores for each file. */
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);

    for (let index = 0; index < 256; index++) {
      let value = index;

      for (let bit = 0; bit < 8; bit++) {
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      }

      crcTable[index] = value >>> 0;
    }
  }

  let crc = 0xffffffff;

  for (let at = 0; at < bytes.length; at++) {
    crc = crcTable[(crc ^ bytes[at]) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

/* A zip archive of text files, each deflated. It is exported for this package's tests. */
export function zip(files: { name: string; text: string }[]): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const raw = encoder.encode(file.text);
    const data = new Uint8Array(deflateRawSync(raw));
    const crc = crc32(raw);
    const local = new Uint8Array(30 + name.length);
    const localView = new DataView(local.buffer);

    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(8, 8, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, raw.length, true);
    localView.setUint16(26, name.length, true);
    local.set(name, 30);

    const entry = new Uint8Array(46 + name.length);
    const entryView = new DataView(entry.buffer);

    entryView.setUint32(0, 0x02014b50, true);
    entryView.setUint16(4, 20, true);
    entryView.setUint16(6, 20, true);
    entryView.setUint16(10, 8, true);
    entryView.setUint32(16, crc, true);
    entryView.setUint32(20, data.length, true);
    entryView.setUint32(24, raw.length, true);
    entryView.setUint16(28, name.length, true);
    entryView.setUint32(42, offset, true);
    entry.set(name, 46);

    parts.push(local, data);
    directory.push(entry);
    offset += local.length + data.length;
  }

  const directorySize = directory.reduce((sum, entry) => sum + entry.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);

  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, offset, true);

  const all = [...parts, ...directory, end];
  const bytes = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;

  for (const part of all) {
    bytes.set(part, at);
    at += part.length;
  }

  return bytes;
}

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/**
 * Writes sheets to the bytes of an .xlsx file that `readWorkbook` and a
 * spreadsheet program read. A date cell is written as a serial number with a
 * date style. Tests use it to build an export file in a provider's layout
 * with invented rows.
 *
 * @server
 */
export function writeWorkbook(sheets: NewSheet[]): Uint8Array {
  const shared: string[] = [];
  const sharedIndex = new Map<string, number>();

  function sharedString(text: string): number {
    let index = sharedIndex.get(text);

    if (index === undefined) {
      index = shared.length;
      shared.push(text);
      sharedIndex.set(text, index);
    }

    return index;
  }

  function cellXml(cell: Cell, reference: string, inline: boolean): string {
    if (!cell) {
      return "";
    }

    if (cell.type === "number") {
      return `<c r="${reference}"><v>${cell.value}</v></c>`;
    }

    if (cell.type === "date") {
      return `<c r="${reference}" s="1"><v>${dayToSerial(cell.value)}</v></c>`;
    }

    if (inline) {
      return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.value)}</t></is></c>`;
    }

    return `<c r="${reference}" t="s"><v>${sharedString(cell.value)}</v></c>`;
  }

  const files = sheets.map((sheet, index) => {
    const rows = sheet.rows.map((row, rowIndex) => {
      const cells = row.map((cell, column) => {
        return cellXml(cell, `${columnName(column)}${rowIndex + 1}`, sheet.inlineStrings === true);
      });

      /* A row with no cells is left out of the file, as spreadsheet programs do. */
      if (cells.join("") === "") {
        return "";
      }

      return `<row r="${rowIndex + 1}">${cells.join("")}</row>`;
    });

    return {
      name: `xl/worksheets/sheet${index + 1}.xml`,
      text: `${XML}<worksheet xmlns="${MAIN}"><sheetData>${rows.join("")}</sheetData></worksheet>`,
    };
  });

  const sheetTags = sheets.map((sheet, index) => {
    return `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`;
  });

  const sheetRels = sheets.map((sheet, index) => {
    return `<Relationship Id="rId${index + 1}" Type="${RELS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`;
  });

  const sheetTypes = sheets.map((sheet, index) => {
    return `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`;
  });

  const strings = shared.map((text) => `<si><t xml:space="preserve">${escapeXml(text)}</t></si>`);

  return zip([
    {
      name: "[Content_Types].xml",
      text: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
        + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        + `${sheetTypes.join("")}</Types>`,
    },
    {
      name: "_rels/.rels",
      text: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + `<Relationship Id="rId1" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      text: `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><sheets>${sheetTags.join("")}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      text: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + sheetRels.join("")
        + `<Relationship Id="rId${sheets.length + 1}" Type="${RELS}/styles" Target="styles.xml"/>`
        + `<Relationship Id="rId${sheets.length + 2}" Type="${RELS}/sharedStrings" Target="sharedStrings.xml"/>`
        + "</Relationships>",
    },
    {
      name: "xl/styles.xml",
      text: `${XML}<styleSheet xmlns="${MAIN}">`
        + '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>'
        + '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>'
        + '<borders count="1"><border/></borders>'
        + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        + '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>'
        + "</styleSheet>",
    },
    {
      name: "xl/sharedStrings.xml",
      text: `${XML}<sst xmlns="${MAIN}" count="${shared.length}" uniqueCount="${shared.length}">${strings.join("")}</sst>`,
    },
    ...files,
  ]);
}
