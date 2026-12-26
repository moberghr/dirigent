import { describe, expect, it } from 'vitest';
import { AFTER_MOUSE_UP_MS, AgentCopy, KEPT_MS, Osc52Reader, osc52Text } from '../../src/web/src/state/agent-copy.js';
import { terminalCopy } from '../../src/web/src/state/terminal-copy.js';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

describe('osc52Text: what Claude Code says it copied', () => {
  it('decodes the payload as UTF-8, box drawing and Icelandic letters included', () => {
    expect(osc52Text(`c;${b64('┌──┐ Formið')}`)).toBe('┌──┐ Formið');
    expect(osc52Text(`;${b64('x')}`)).toBe('x');
  });

  it('nothing for a query, an empty payload or one that is not base64 UTF-8', () => {
    expect(osc52Text('c;?')).toBeNull();
    expect(osc52Text('c;')).toBeNull();
    expect(osc52Text('c')).toBeNull();
    expect(osc52Text('c;not base64!')).toBeNull();
    expect(osc52Text(`c;${Buffer.from([0xff, 0xfe]).toString('base64')}`)).toBeNull();
  });
});

describe('AgentCopy: only what follows your own drag', () => {
  it('keeps the copy that comes right after your mouse-up, for your Cmd+C', () => {
    const c = new AgentCopy();
    c.mouseDown();
    c.mouseUp(1_000);
    expect(c.received('table', 1_200)).toBe(true);
    expect(c.current(5_000)).toBe('table');
  });

  it('ignores one that comes with no drag, or too long after it', () => {
    const c = new AgentCopy();
    expect(c.received('sent by a program', 1_000)).toBe(false);
    c.mouseUp(1_000);
    expect(c.received('late', 1_000 + AFTER_MOUSE_UP_MS + 1)).toBe(false);
    expect(c.current(1_000 + AFTER_MOUSE_UP_MS + 2)).toBeNull();
  });

  it('forgets it when you type, start another drag, or wait too long', () => {
    const c = new AgentCopy();
    c.mouseUp(0);
    c.received('a', 10);
    c.forget();
    expect(c.current(20)).toBeNull();

    c.mouseUp(100);
    c.received('b', 110);
    c.mouseDown();
    expect(c.current(120)).toBeNull();

    c.mouseUp(200);
    c.received('c', 210);
    expect(c.current(210 + KEPT_MS)).toBe('c');
    expect(c.current(211 + KEPT_MS)).toBeNull();
  });
});

describe('a box-drawn table Claude Code copied', () => {
  it('goes on the clipboard as a real table beside the text', () => {
    const copied = [
      '┌──────────┬─────────┬────────┐',
      '│          │ Case 1  │ Case 2 │',
      '├──────────┼─────────┼────────┤',
      '│ Merchant │ A ehf.  │ B ehf  │',
      '├──────────┼─────────┼────────┤',
      '│ Channel  │ Ecom    │ POS    │',
      '└──────────┴─────────┴────────┘',
    ].join('\n');
    const { text, html } = terminalCopy(osc52Text(`c;${b64(copied)}`)!, 120);
    expect(text).toContain('│ Merchant │ A ehf.  │ B ehf  │');
    expect(html).toContain('<table');
    expect(html).toMatch(/<td[^>]*>Merchant<\/td>/);
    expect(html).toMatch(/<td[^>]*>POS<\/td>/);
  });
});

describe('Osc52Reader: OSC 52 found in raw output', () => {
  it('finds each payload, ended by BEL or ST, and nothing else', () => {
    const r = new Osc52Reader();
    expect(r.read('a\x1b]52;c;QQ==\x07b\x1b]0;title\x07\x1b]52;c;Qg==\x1b\\c')).toEqual(['c;QQ==', 'c;Qg==']);
    expect(r.read('plain')).toEqual([]);
  });

  it('reads one split between two pieces, wherever the split falls', () => {
    const whole = 'x\x1b]52;c;QQ==\x1b\\y';
    for (let at = 1; at < whole.length; at++) {
      const r = new Osc52Reader();
      expect([...r.read(whole.slice(0, at)), ...r.read(whole.slice(at))], `split at ${at}`).toEqual(['c;QQ==']);
    }
  });

  it('forgets an unfinished one when cleared', () => {
    const r = new Osc52Reader();
    r.read('\x1b]52;c;QQ');
    r.clear();
    expect(r.read('==\x07')).toEqual([]);
  });
});
