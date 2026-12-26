import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMirror, terminalEngine } from '../../../src/core/pty/create-mirror.js';
import { GhosttyMirror } from '../../../src/core/pty/ghostty-mirror.js';
import type { TerminalMirror } from '../../../src/core/pty/mirror.js';
import { surviveParseThrow } from '../../../src/core/pty/parse-guard.js';
import type { ScreenMirror } from '../../../src/core/pty/screen-mirror.js';
import { TerminalColors } from '../../../src/core/pty/terminal-colors.js';

const open: TerminalMirror[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const m of open.splice(0)) m.dispose();
});
const make = (cols: number, rows: number) => {
  const m = createMirror(cols, rows, { engine: 'ghostty' });
  open.push(m);
  return m;
};
const write = (m: TerminalMirror, data: string) => new Promise<void>((r) => m.write(data, r));
const trap = () => {
  throw new WebAssembly.RuntimeError('unreachable');
};

describe('terminalEngine', () => {
  it('is xterm unless the environment or the config picks libghostty', () => {
    expect(terminalEngine({}, () => undefined)).toBe('xterm');
    expect(terminalEngine({}, () => 'nonsense')).toBe('xterm');
    expect(terminalEngine({}, () => 'ghostty')).toBe('ghostty');
    expect(terminalEngine({ WORK_TERMINAL_ENGINE: 'xterm' }, () => 'ghostty')).toBe('xterm');
    expect(terminalEngine({ WORK_TERMINAL_ENGINE: 'ghostty' }, () => undefined)).toBe('ghostty');
  });
});

describe('a libghostty screen copy whose module fails', () => {
  it('in a write: that terminal goes on with xterm’s, the failed output in it, `done` called, queries answered', async () => {
    const m = make(20, 4);
    const answers: string[] = [];
    m.answerQueries({ now: () => true, send: (r) => answers.push(r), colors: new TerminalColors() });
    await write(m, 'before');
    const failed = vi.spyOn(GhosttyMirror.prototype, 'write').mockImplementation(trap);
    const freed = vi.spyOn(GhosttyMirror.prototype, 'dispose');
    await write(m, '\x1b[H\x1b[2Jafter\x1b[6n');
    expect(m.screenText().split('\n')[0]).toBe('after');
    expect(answers).toEqual(['\x1b[1;6R']);
    expect(freed).toHaveBeenCalledTimes(1);
    await write(m, ' more');
    expect(failed).toHaveBeenCalledTimes(1);
    expect(m.snapshot()).toContain('after more');
  });

  it('in a resize: the new copy has the new grid', async () => {
    const m = make(20, 4);
    vi.spyOn(GhosttyMirror.prototype, 'resize').mockImplementation(trap);
    m.resize(30, 6);
    await write(m, 'x'.repeat(30));
    const rows = m.screenText().split('\n');
    expect(rows).toHaveLength(6);
    expect(rows[0]).toBe('x'.repeat(30));
  });

  it('and xterm’s copy is under the parse guard: a parse of its that throws is survived', async () => {
    const m = make(20, 4);
    vi.spyOn(GhosttyMirror.prototype, 'write').mockImplementation(trap);
    await write(m, 'kept ');
    const before = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    const survived: boolean[] = [];
    process.on('uncaughtException', (err) => survived.push(surviveParseThrow(err)));
    try {
      const { terminal } = (m as unknown as { inner: ScreenMirror }).inner;
      terminal.parser.registerCsiHandler({ final: 'z' }, () => {
        throw new Error('made-up parse error');
      });
      m.write('\x1b[z');
      await write(m, 'after');
    } finally {
      process.removeAllListeners('uncaughtException');
      for (const l of before) process.on('uncaughtException', l);
    }
    expect(survived).toEqual([true]);
    expect(m.screenText().split('\n')[0]).toBe('kept after');
  });

  it('and one that can’t even be freed throws nothing', () => {
    const m = make(20, 4);
    vi.spyOn(GhosttyMirror.prototype, 'write').mockImplementation(trap);
    vi.spyOn(GhosttyMirror.prototype, 'dispose').mockImplementation(trap);
    expect(() => m.write('x')).not.toThrow();
    expect(() => m.dispose()).not.toThrow();
  });
});
