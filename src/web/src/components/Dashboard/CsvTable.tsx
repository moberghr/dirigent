import { useMemo } from 'react';
import { delimiterOf, parseDelimited } from '../../state/delimited.js';

/**
 * A shown CSV or TSV as a table (ShownFilePane): the first row as the header, which stays in view. Every cell is React
 * text, never HTML: the file is an agent's. A large table is cut (state/delimited.ts) and says so.
 */
export function CsvTable({ name, text }: { name: string; text: string }) {
  const table = useMemo(() => parseDelimited(text, delimiterOf(name, text)), [name, text]);
  const [head, ...rows] = table.rows;
  if (!head) return <p className="wd-start-note">It is empty.</p>;
  const columns = Array.from({ length: table.columns }, (_, i) => i);
  const count = (n: number) => n.toLocaleString('en-US');
  return (
    <>
      {(table.totalRows > table.rows.length || table.cutColumns) && (
        <p className="wd-start-note wd-shown-cut">
          {table.totalRows > table.rows.length && `Showing the first ${count(table.rows.length)} of ${count(table.totalRows)} rows. `}
          {table.cutColumns && `Showing the first ${count(table.columns)} columns. `}
          Text has all of it.
        </p>
      )}
      <table className="wd-shown-table">
        <thead>
          <tr>
            {columns.map((i) => (
              <th key={i} scope="col">
                {head[i] ?? ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {columns.map((i) => (
                <td key={i}>{row[i] ?? ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
