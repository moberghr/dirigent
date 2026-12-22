import { describe, expect, it } from 'vitest';
import { delimiterOf, parseDelimited } from '../../src/web/src/state/delimited.js';

/** A CSV or TSV file's text as rows, for the table a shown file is drawn as. */
describe('parseDelimited', () => {
  const rows = (text: string, d: ',' | '\t' = ',') => parseDelimited(text, d).rows;

  it('plain rows, with LF, CRLF or CR, and no row for the last line break or an empty line', () => {
    expect(rows('a,b\n1,2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(rows('a,b\r\n1,2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(rows('a,b\r1,2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(rows('a\n\n\nb\n')).toEqual([['a'], ['b']]);
    expect(rows('')).toEqual([]);
    expect(parseDelimited('', ',')).toEqual({ rows: [], totalRows: 0, columns: 0, cutColumns: false });
  });

  it('empty cells are kept: between delimiters, first and last', () => {
    expect(rows(',a,,b,\n')).toEqual([['', 'a', '', 'b', '']]);
    expect(rows(',\n')).toEqual([['', '']]);
  });

  it('a quoted field holds the delimiter, line breaks and a doubled quote', () => {
    expect(rows('name,note\n"Smith, J","said ""hi""\nand left"\n')).toEqual([
      ['name', 'note'],
      ['Smith, J', 'said "hi"\nand left'],
    ]);
    expect(rows('"a\r\nb",c')).toEqual([['a\r\nb', 'c']]);
    expect(rows('"",x\n')).toEqual([['', 'x']]);
  });

  it('a quote inside an unquoted field is that character; a quote never closed takes the rest', () => {
    expect(rows('5" nail,ok\n')).toEqual([['5" nail', 'ok']]);
    expect(rows('a,"open\nstill')).toEqual([['a', 'open\nstill']]);
  });

  it('a BOM at the start is dropped', () => {
    expect(rows('\ufeffid,name\n1,x')).toEqual([
      ['id', 'name'],
      ['1', 'x'],
    ]);
  });

  it('tabs for a TSV, where a comma is text', () => {
    expect(rows('a\tb,c\n1\t2\n', '\t')).toEqual([
      ['a', 'b,c'],
      ['1', '2'],
    ]);
    expect(delimiterOf('x/data.TSV')).toBe('\t');
    expect(delimiterOf('data.csv')).toBe(',');
  });

  it('ragged rows keep their own lengths; columns is the longest', () => {
    const t = parseDelimited('a,b,c\n1\n1,2,3,4\n', ',');
    expect(t.rows).toEqual([['a', 'b', 'c'], ['1'], ['1', '2', '3', '4']]);
    expect(t.columns).toBe(4);
  });

  it('cut at the row and column caps, still counting every row', () => {
    const text = Array.from({ length: 10 }, (_, i) => `${i},x,y,z`).join('\n');
    const t = parseDelimited(text, ',', { rows: 3, columns: 2 });
    expect(t.rows).toEqual([
      ['0', 'x'],
      ['1', 'x'],
      ['2', 'x'],
    ]);
    expect(t).toMatchObject({ totalRows: 10, columns: 2, cutColumns: true });
    expect(parseDelimited('a,b\n1,2', ',', { rows: 3, columns: 2 })).toMatchObject({ totalRows: 2, cutColumns: false });
  });

  it('the default caps: 2,000 rows and 200 columns', () => {
    const many = parseDelimited('r\n'.repeat(2500), ',');
    expect([many.rows.length, many.totalRows]).toEqual([2000, 2500]);
    const wide = parseDelimited(Array.from({ length: 250 }, (_, i) => i).join(','), ',');
    expect([wide.columns, wide.cutColumns]).toEqual([200, true]);
  });
});
