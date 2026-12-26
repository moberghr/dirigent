import { describe, expect, it } from 'vitest';
import { createPidNames, NAME_FRESH_MS, pidNames, UNTOLD, type PidTable } from '../../../src/core/platform/pid-names.js';

interface World {
  programs: Map<number, string>;
  now: number;
  /** tasklist doesn't answer in time. */
  slow: boolean;
  asked: number[];
  later: Array<{ pid: number; answer: () => Promise<void> }>;
  names: ReturnType<typeof createPidNames>;
}

/** Which program runs under a few pids: on Windows each asked for by itself, waited for only once. */
function world(platform: NodeJS.Platform = 'win32'): World {
  const programs = new Map<number, string>([
    [11, 'claude.exe'],
    [12, 'node.exe'],
    [13, 'chrome.exe'],
  ]);
  const w: World = {
    programs,
    now: 0,
    slow: false,
    asked: [],
    later: [],
    names: createPidNames({
      platform,
      all: () => new Map([[1, 'init']]),
      runs: (pid) => programs.has(pid),
      ask: (pid) => (w.asked.push(pid), w.slow ? null : (programs.get(pid) ?? null)),
      askLater: (pid) =>
        new Promise((resolve) =>
          w.later.push({
            pid,
            answer: async () => {
              resolve(w.slow ? null : (programs.get(pid) ?? null));
              await Promise.resolve();
            },
          }),
        ),
      now: () => w.now,
    }),
  };
  return w;
}

/** The programs known for these pids. */
const found = (table: PidTable, pids: number[]) => pids.map((pid) => table.get(pid) ?? null);

describe('pidNames.now on Windows: for a caller that must know', () => {
  it('asks for the given ones that run, and for no other process', () => {
    const w = world();
    expect(found(w.names.now([11, 12, 99]), [11, 12, 99, 13])).toEqual(['claude.exe', 'node.exe', null, null]);
    expect(w.asked).toEqual([11, 12]);
  });

  it('waits for an answer once: after that the last one is used, and asked again behind it once it is old', async () => {
    const w = world();
    w.names.now([11]);
    w.now = NAME_FRESH_MS - 1;
    w.names.now([11]);
    expect(w.later).toEqual([]);
    w.now = NAME_FRESH_MS;
    w.programs.set(11, 'notepad.exe'); // the pid was given to another program meanwhile
    expect(w.names.now([11]).get(11)).toBe('claude.exe');
    w.names.now([11]); // asked for already
    expect(w.later.map((l) => l.pid)).toEqual([11]);
    await w.later[0]!.answer();
    expect(w.names.now([11]).get(11)).toBe('notepad.exe');
    expect(w.asked).toEqual([11]);
  });

  it('one that ended is forgotten: its pid, used again, is asked for anew', () => {
    const w = world();
    w.names.now([11]);
    w.programs.delete(11);
    expect(w.names.now([11]).get(11)).toBeUndefined();
    w.programs.set(11, 'node.exe');
    expect(w.names.now([11]).get(11)).toBe('node.exe');
    expect(w.asked).toEqual([11, 11]);
  });

  it('one that runs, and whose program can’t be told in time, is said to run: whoever asks may start a second one', () => {
    const w = world();
    w.slow = true;
    expect(found(w.names.now([11, 99]), [11, 99])).toEqual([UNTOLD, null]);
    w.slow = false;
    expect(w.names.now([11]).get(11)).toBe('claude.exe'); // asked again, not kept
  });

  it('a known one keeps its name when a later answer is cut short', async () => {
    const w = world();
    w.names.now([11]);
    w.now = NAME_FRESH_MS;
    w.slow = true;
    w.names.now([11]);
    await w.later[0]!.answer();
    expect(w.names.now([11]).get(11)).toBe('claude.exe');
  });
});

describe('pidNames.soon on Windows: for a view that is built again in a moment', () => {
  it('never waits: one not known yet is left out and asked for behind it, and it says so', async () => {
    const w = world();
    const first = w.names.soon();
    expect(first.pending()).toBe(false); // nothing looked up yet
    expect(found(first, [11, 99])).toEqual([null, null]);
    expect(first.pending()).toBe(true);
    w.names.soon().get(11); // asked for once
    expect(w.later.map((l) => l.pid)).toEqual([11]);
    await w.later[0]!.answer();
    const next = w.names.soon();
    expect(found(next, [11, 99])).toEqual(['claude.exe', null]); // 99 doesn't run: nothing to wait for
    expect(next.pending()).toBe(false);
    expect(w.asked).toEqual([]);
  });

  it('no answer in time: asked for again, until there is one', async () => {
    const w = world();
    w.slow = true;
    w.names.soon().get(11);
    await w.later[0]!.answer();
    expect(w.names.soon().get(11)).toBeUndefined();
    expect(w.later).toHaveLength(2);
    w.slow = false;
    await w.later[1]!.answer();
    expect(w.names.soon().get(11)).toBe('claude.exe');
  });

  it('what is on its way for a view does not do for a caller that must know: that one asks, and waits', () => {
    const w = world();
    w.names.soon().get(11);
    expect(w.names.now([11]).get(11)).toBe('claude.exe');
    expect(w.asked).toEqual([11]);
    expect(w.names.soon().get(11)).toBe('claude.exe');
  });

  it('nor does an answer that was cut short: it asks again', async () => {
    const w = world();
    w.slow = true;
    w.names.soon().get(11);
    await w.later[0]!.answer();
    w.slow = false;
    expect(w.names.now([11]).get(11)).toBe('claude.exe');
  });
});

describe('pidNames.ahead: ones that will be asked about', () => {
  it('found out in the background, once, so nobody waits for them later', async () => {
    const w = world();
    w.names.ahead([11, 99]);
    w.names.ahead([11]);
    expect(w.later.map((l) => l.pid)).toEqual([11]); // 99 doesn't run
    await w.later[0]!.answer();
    expect(w.names.now([11]).get(11)).toBe('claude.exe');
    expect(w.asked).toEqual([]);
  });

  it('nothing elsewhere: listing them all is cheap there', () => {
    const w = world('linux');
    w.names.ahead([11]);
    expect(w.later).toEqual([]);
  });
});

describe('pidNames', () => {
  it('elsewhere they are looked up in a list of every process, which is cheap there', () => {
    const w = world('linux');
    expect(w.names.now([11]).get(1)).toBe('init');
    expect(w.asked).toEqual([]);
  });

  it('here, really: this process and one that does not run', () => {
    const names = pidNames.now([process.pid, 2 ** 30]);
    expect(names.get(process.pid)).toMatch(/node/i);
    expect(names.get(2 ** 30)).toBeUndefined();
  });
});
