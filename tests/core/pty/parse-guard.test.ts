import { describe, it, expect, vi } from 'vitest';

const swallowed = vi.hoisted(() => [] as string[]);
vi.mock('../../../src/core/platform/best-effort.js', () => ({
  logSwallowed: (label: string) => void swallowed.push(label),
}));
import {
  guardMirror,
  unguardMirror,
  surviveParseThrow,
  BLANK_WITHIN_MS,
  FATAL_WITHIN_MS,
  type GuardedMirror,
} from '../../../src/core/pty/parse-guard.js';

/** An error as one thrown inside xterm's parse looks: its frames on the stack. */
function xtermError(): Error {
  const err = new Error('boom');
  err.stack = [
    'Error: boom',
    '    at hook (/app/dist/bin.js:10:1)',
    '    at InputHandler.parse (/app/node_modules/@xterm/headless/lib-headless/xterm-headless.js:1:100)',
    '    at WriteBuffer._innerWrite (/app/node_modules/@xterm/headless/lib-headless/xterm-headless.js:1:200)',
  ].join('\n');
  return err;
}

function fake(stuck = true): GuardedMirror & { rebuilds: boolean[]; isStuck: boolean } {
  const m = {
    rebuilds: [] as boolean[],
    isStuck: stuck,
    stuck: () => m.isStuck,
    rebuild: (blank: boolean) => void m.rebuilds.push(blank),
  };
  guardMirror(m);
  return m;
}

describe('surviveParseThrow', () => {
  it('survives an error from inside xterm when a mirror is stuck, and rebuilds only that mirror', () => {
    const stuck = fake(true);
    const fine = fake(false);
    swallowed.length = 0;
    expect(surviveParseThrow(xtermError(), 1_000_000)).toBe(true);
    expect(stuck.rebuilds).toEqual([false]);
    expect(fine.rebuilds).toEqual([]);
    expect(swallowed).toEqual(['screen copy: a parse threw, rebuilt']);
    unguardMirror(stuck);
    unguardMirror(fine);
  });

  it('a Windows path counts as xterm too', () => {
    const m = fake();
    const err = new Error('boom');
    err.stack = 'Error: boom\n    at parse (C:\\app\\node_modules\\@xterm\\headless\\lib-headless\\x.js:1:1)';
    expect(surviveParseThrow(err, 1)).toBe(true);
    unguardMirror(m);
  });

  it("frames named by xterm's source map count too (a run with source maps on)", () => {
    const m = fake();
    const err = new Error('boom');
    err.stack = 'Error: boom\n    at n._innerWrite (webpack://xterm/xterm/src/common/input/WriteBuffer.ts:164:27)';
    expect(surviveParseThrow(err, 1)).toBe(true);
    unguardMirror(m);
  });

  it('does not survive any other error, a non-error, or an xterm error with no mirror stuck', () => {
    const m = fake(true);
    expect(surviveParseThrow(new Error('something else'), 1)).toBe(false);
    expect(surviveParseThrow('a string', 1)).toBe(false);
    expect(surviveParseThrow(undefined, 1)).toBe(false);
    m.isStuck = false;
    expect(surviveParseThrow(xtermError(), 1)).toBe(false);
    expect(m.rebuilds).toEqual([]);
    unguardMirror(m);
  });

  it('a mirror that left the guard is not asked', () => {
    const m = fake(true);
    unguardMirror(m);
    expect(surviveParseThrow(xtermError(), 1)).toBe(false);
    expect(m.rebuilds).toEqual([]);
  });

  it('the second within 10 s rebuilds blank; later than that it is refilled again', () => {
    const m = fake();
    const t0 = 5_000_000;
    expect(surviveParseThrow(xtermError(), t0)).toBe(true);
    expect(surviveParseThrow(xtermError(), t0 + BLANK_WITHIN_MS - 1)).toBe(true);
    expect(m.rebuilds).toEqual([false, true]);
    unguardMirror(m);

    const n = fake();
    expect(surviveParseThrow(xtermError(), t0)).toBe(true);
    expect(surviveParseThrow(xtermError(), t0 + BLANK_WITHIN_MS)).toBe(true);
    expect(n.rebuilds).toEqual([false, false]);
    unguardMirror(n);
  });

  it('the third within a minute is not survived and rebuilds nothing; after the minute it is again', () => {
    const m = fake();
    const other = fake();
    other.isStuck = false;
    const t0 = 9_000_000;
    expect(surviveParseThrow(xtermError(), t0)).toBe(true);
    expect(surviveParseThrow(xtermError(), t0 + 20_000)).toBe(true);
    other.isStuck = true;
    expect(surviveParseThrow(xtermError(), t0 + 40_000)).toBe(false);
    expect(m.rebuilds).toHaveLength(2);
    expect(other.rebuilds).toEqual([]);
    expect(surviveParseThrow(xtermError(), t0 + 20_000 + FATAL_WITHIN_MS)).toBe(true);
    expect(m.rebuilds).toHaveLength(3);
    unguardMirror(m);
    unguardMirror(other);
  });

  it('a rebuild that throws is not survived', () => {
    const m: GuardedMirror = {
      stuck: () => true,
      rebuild: () => {
        throw new Error('no terminal');
      },
    };
    guardMirror(m);
    expect(surviveParseThrow(xtermError(), 1)).toBe(false);
    unguardMirror(m);
  });
});
