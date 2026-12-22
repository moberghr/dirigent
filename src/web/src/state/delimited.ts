/**
 * A CSV or TSV file's text as rows of cells, for the table a shown file is drawn as (ShownFilePane). RFC 4180 as files
 * are really written: a field in double quotes may hold the delimiter, line breaks and a doubled quote for one quote;
 * lines end in LF, CRLF or CR; a BOM at the start is dropped; a quote inside an unquoted field is that character. Rows
 * may differ in length (`columns` is the longest kept). Pure.
 *
 * Bounded: a table past `MAX_ROWS` rows or `MAX_COLUMNS` columns is cut there; `totalRows` still counts every row, so
 * the pane can say how many there are.
 */
export const MAX_ROWS = 2000;
export const MAX_COLUMNS = 200;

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
  delimiter: ',' | '\t',
  limits: { rows: number; columns: number } = { rows: MAX_ROWS, columns: MAX_COLUMNS },
): Delimited {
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
      if (rows.length < limits.rows) {
        rows.push(row);
        columns = Math.max(columns, row.length);
      }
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

/** The delimiter a shown table's name says: a tab for `.tsv`, else a comma. */
export function delimiterOf(file: string): ',' | '\t' {
  return file.toLowerCase().endsWith('.tsv') ? '\t' : ',';
}
