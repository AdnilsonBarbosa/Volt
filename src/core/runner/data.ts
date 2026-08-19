/**
 * The data file that drives a run.
 *
 * One row, one iteration: each column becomes a variable for that pass, so a
 * single "create user" request can be run against fifty rows of a spreadsheet
 * without fifty copies of the request. This is what a collection runner is
 * for, and it is the piece Fogo was missing.
 *
 * Pure and synchronous. Reading the file is the caller's business; everything
 * that can go wrong with the *contents* is decided here, where it can be
 * tested without a filesystem.
 */

export interface DataSet {
  /** Column names, in file order. These are the variable names. */
  columns: string[];
  /** One entry per iteration. Every row has a value for every column. */
  rows: Record<string, string>[];
  /** What the file was called, for the report and the panel. */
  name: string;
}

export class DataError extends Error {
  readonly hint: string;

  constructor(message: string, hint = "") {
    super(message);
    this.name = "DataError";
    this.hint = hint;
  }
}

/** The most rows a run will take from one file. */
export const MAX_ROWS = 10_000;

/**
 * Reads a data file.
 *
 * The format is decided by the contents rather than the extension: a `.txt`
 * holding JSON is still JSON, and a file renamed by a download is still what
 * it always was.
 */
export function parseDataFile(text: string, name = "data"): DataSet {
  const trimmed = stripBom(text).trim();
  if (trimmed === "") {
    throw new DataError("The data file is empty.", "It needs a header row and at least one row of values.");
  }

  const rows = trimmed.startsWith("[") || trimmed.startsWith("{")
    ? parseJsonRows(trimmed)
    : parseCsvRows(trimmed);

  if (rows.length === 0) {
    throw new DataError(
      "The data file has no rows.",
      "A CSV needs a header row and at least one row beneath it.",
    );
  }
  if (rows.length > MAX_ROWS) {
    throw new DataError(
      `The data file has ${rows.length} rows; the limit is ${MAX_ROWS}.`,
      "Split it, or filter it down to the rows you need.",
    );
  }

  // Every row is given every column, so a request never sees a variable that
  // exists on one iteration and not the next — which would fail as
  // "unresolved" halfway through a run for no visible reason.
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }

  const filled = rows.map((row) => {
    const complete: Record<string, string> = {};
    for (const column of columns) complete[column] = row[column] ?? "";
    return complete;
  });

  return { columns, rows: filled, name };
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** A JSON array of objects, or a single object treated as one row. */
function parseJsonRows(text: string): Record<string, string>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new DataError(
      "The data file is not valid JSON.",
      "It should be an array of objects, one per iteration.",
    );
  }

  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new DataError(
        `Row ${index + 1} of the data file is not an object.`,
        "Each entry needs named fields, for example {\"email\": \"a@b.c\"}.",
      );
    }

    const row: Record<string, string> = {};
    for (const [key, value] of Object.entries(entry as Record<string, unknown>)) {
      row[key] = stringify(value);
    }
    return row;
  });
}

/**
 * Values reach a request as text, because that is what `{{name}}` substitutes.
 *
 * Objects and arrays are re-encoded rather than stringified loosely, so a
 * nested value can still be dropped into a JSON body and be valid there.
 */
function stringify(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/**
 * RFC 4180 CSV: quoted fields may contain commas, newlines and doubled quotes.
 *
 * Written out rather than split on commas, because a spreadsheet export with
 * an address column in it breaks the naive version immediately.
 */
export function parseCsvRows(text: string): Record<string, string>[] {
  const table = parseCsv(text);
  if (table.length === 0) return [];

  const header = table[0].map((cell, index) => {
    const name = cell.trim();
    // A blank header still needs a name, or its column silently vanishes.
    return name === "" ? `column${index + 1}` : name;
  });

  const rows: Record<string, string>[] = [];
  for (const line of table.slice(1)) {
    // A trailing newline produces one empty cell; that is not a row.
    if (line.length === 1 && line[0].trim() === "") continue;

    const row: Record<string, string> = {};
    header.forEach((name, index) => {
      row[name] = line[index] ?? "";
    });
    rows.push(row);
  }

  return rows;
}

/** The grid of cells, before any interpretation. */
function parseCsv(text: string): string[][] {
  const delimiter = detectDelimiter(text);
  const table: string[][] = [];

  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;

  const endCell = () => {
    row.push(quoted ? cell : cell.trim());
    cell = "";
    quoted = false;
  };
  const endRow = () => {
    endCell();
    table.push(row);
    row = [];
  };

  while (i < text.length) {
    const char = text[i];

    if (char === '"') {
      quoted = true;
      i += 1;
      while (i < text.length) {
        if (text[i] === '"') {
          // A doubled quote is one literal quote; a single one ends the field.
          if (text[i + 1] === '"') {
            cell += '"';
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        cell += text[i];
        i += 1;
      }
      continue;
    }

    if (char === delimiter) {
      endCell();
      i += 1;
      continue;
    }

    if (char === "\n") {
      endRow();
      i += 1;
      continue;
    }

    if (char === "\r") {
      // CRLF, which is what a Windows spreadsheet writes.
      if (text[i + 1] === "\n") i += 1;
      endRow();
      i += 1;
      continue;
    }

    cell += char;
    i += 1;
  }

  if (cell !== "" || row.length > 0) endRow();
  return table;
}

/**
 * Comma, semicolon or tab.
 *
 * A spreadsheet saved in a locale that uses the comma as a decimal separator
 * writes semicolons, and pasting from a spreadsheet gives tabs. Guessing from
 * the header line is reliable because the header is one plain row.
 */
function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map((candidate) => ({
    candidate,
    count: firstLine.split(candidate).length - 1,
  }));

  const best = counts.reduce((a, b) => (b.count > a.count ? b : a));
  return best.count > 0 ? best.candidate : ",";
}

/** A short description of the file, for the panel. */
export function describeDataSet(data: DataSet): string {
  const rows = `${data.rows.length} row${data.rows.length === 1 ? "" : "s"}`;
  const columns = data.columns.slice(0, 4).join(", ");
  const more = data.columns.length > 4 ? `, +${data.columns.length - 4} more` : "";
  return `${rows} — ${columns}${more}`;
}
