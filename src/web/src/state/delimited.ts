/**
 * A CSV or TSV file's text as rows of cells, for the table a shown file is drawn as (ShownFilePane). RFC 4180 as files
 * are really written: a field in double quotes may hold the delimiter, line breaks and a doubled quote for one quote;
 * lines end in LF, CRLF or CR; a BOM at the start is dropped; a quote inside an unquoted field is that character. Rows
 * may differ in length (`columns` is the longest kept). Pure.
 *
 * Bounded: a table past `MAX_ROWS` rows, `MAX_COLUMNS` columns or `MAX_CELLS` cells in all is cut there (the row and
 * column caps alone would allow 400,000 cells, each an element of the page); `totalRows` still counts every row, so
 * the pane can say how many there are.
 */
export const MAX_ROWS = 2000;
export const MAX_COLUMNS = 200;
export const MAX_CELLS = 40_000;

export type Delimiter = ',' | ';' | '\t';

export interface Delimited {
  /** The rows kept, the first (the header, by convention) included; each at most `MAX_COLUMNS` cells. */
  rows: string[][];
  /** Every row the text holds, kept or not. */
  totalRows: number;
  /** The longest kept row's length. */
  columns: number;
  /** A row had more than `MAX_COLUMNS` cells: the rest of it isn't kept. */
  cutColumns: boolean;
}

export function parseDelimited(
  text: string,
  delimiter: Delimiter,
  limits: { rows: number; columns: number; cells?: number } = { rows: MAX_ROWS, columns: MAX_COLUMNS, cells: MAX_CELLS },
): Delimited {
  const maxCells = limits.cells ?? Infinity;
  let kept = 0;
  /** A row was left out: none after it is kept (the table is the file's start, never rows from here and there). */
  let full = false;
  const rows: string[][] = [];
  let totalRows = 0;
  let columns = 0;
  let cutColumns = false;
  let row: string[] = [];
  let cells = 0;
  let cell = '';
  /** Anything of the current row was read: a line with nothing on it is no row. */
  let any = false;
  const endCell = () => {
    cells++;
    if (cells <= limits.columns) row.push(cell);
    else cutColumns = true;
    cell = '';
  };
  const endRow = () => {
    if (any) {
      endCell();
      totalRows++;
      // The first row is always kept: a table with a header and nothing else still says what the file is.
      if (!full && rows.length < limits.rows && (!rows.length || kept + row.length <= maxCells)) {
        rows.push(row);
        kept += row.length;
        columns = Math.max(columns, row.length);
      } else full = true;
    }
    row = [];
    cells = 0;
    any = false;
  };
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' && cell === '') {
      // A quoted field: up to the quote that isn't doubled.
      any = true;
      i++;
      for (;;) {
        const close = text.indexOf('"', i);
        if (close < 0) {
          cell += text.slice(i);
          i = text.length;
          break;
        }
        cell += text.slice(i, close);
        if (text[close + 1] === '"') {
          cell += '"';
          i = close + 2;
        } else {
          i = close + 1;
          break;
        }
      }
      // What follows the closing quote before the delimiter is kept as written.
      continue;
    }
    if (ch === delimiter) {
      any = true;
      endCell();
      i++;
    } else if (ch === '\n' || ch === '\r') {
      endRow();
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      any = true;
      cell += ch;
      i++;
    }
  }
  endRow();
  return { rows, totalRows, columns, cutColumns };
}

/**
 * The delimiter of a shown table: a tab for `.tsv`. A `.csv` is read by its first line: where the comma is the
 * decimal mark (Croatian, German, … — what Excel writes there) the fields are parted by semicolons, so the one of
 * the two that part more fields outside quotes is taken, the comma when neither does.
 */
export function delimiterOf(file: string, text = ''): Delimiter {
  if (file.toLowerCase().endsWith('.tsv')) return '\t';
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (ch === '\n' || ch === '\r') break;
    else if (ch === ',') commas++;
    else if (ch === ';') semicolons++;
  }
  return semicolons > commas ? ';' : ',';
}
