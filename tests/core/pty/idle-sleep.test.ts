import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatFrame, LiveChat } from '../../../src/core/chat/chat-live.js';
import { getAiTool } from '../../../src/core/platform/ai-launcher.js';
import {
  DEFAULT_SLEEP_AFTER_MINUTES,
  putToSleep,
  sleepAfterMs,
  sleepCandidates,
  sleepPlan,
  NOT_RESUMABLE,
  stillAtWork,
  type SleepChecks,
} from '../../../src/core/pty/idle-sleep.js';
import type { PtyInfo } from '../../../src/core/pty/pty-host-protocol.js';
import { PtyRegistry, type PtyLike } from '../../../src/core/pty/pty-registry.js';

const NOW = Date.parse('2026-09-30T18:00:00Z');
const HOUR = 3_600_000;
const pty = (id: string, over: Partial<PtyInfo> = {}): PtyInfo => ({
  id,
  cwd: `/wt/${id}`,
  pid: 1,
  exited: false,
  cols: 80,
  rows: 24,
  startedAt: '',
  restored: false,
  clients: 0,
  lastOutputAt: new Date(NOW - 5 * HOUR).toISOString(),
  ...over,
});
const idle = () => false;

describe('sleepCandidates', () => {
  it('puts to sleep a Claude quiet for long enough with nothing attached', () => {
    expect(sleepCandidates([pty('a')], NOW, 4 * HOUR, idle)).toEqual(['a']);
  });

  it('keeps one that is attached, recently printed or busy; the Ctrl+K assistant sleeps by the same rules (it was kept for good)', () => {
    const ptys = [
      pty('watched', { clients: 1 }),
      pty('recent', { lastOutputAt: new Date(NOW - HOUR).toISOString() }),
      pty('busy'),
      pty('gone', { exited: true }),
    ];
    expect(sleepCandidates(ptys, NOW, 4 * HOUR, (id) => id === 'busy')).toEqual([]);
    expect(sleepCandidates([pty('assistant')], NOW, 4 * HOUR, () => false)).toEqual(['assistant']);
    expect(sleepCandidates([pty('assistant', { clients: 1 })], NOW, 4 * HOUR, () => false)).toEqual([]); // its panel open
  });

  it('never acts on a host that does not report clients, or when switched off', () => {
    expect(sleepCandidates([pty('old-host', { clients: undefined })], NOW, 4 * HOUR, idle)).toEqual([]);
    expect(sleepCandidates([pty('a')], NOW, 0, idle)).toEqual([]);
  });
});

/** An agent in Chat that does what a test says it does. */
function chatPty() {
  const followers = new Set<(frame: ChatFrame) => void>();
  const chat: LiveChat = {
    follow: (listener) => {
      followers.add(listener);
      return () => void followers.delete(listener);
    },
    send: () => ({ ok: true }),
    answer: () => ({ ok: true }),
    asks: () => [],
    interrupt: () => false,
    set: async () => ({ ok: true }),
    ask: async () => ({ ok: false, why: 'gone' }),
    act: async () => ({ ok: true }),
  };
  const made: PtyLike = {
    pty: { pid: 1 },
    exited: false,
    chat,
    setOutputHandler: () => {},
    write: () => {},
    resize: () => {},
    dispose: () => {},
  };
  return made;
}

describe('a session in Chat sleeps by the same rules, from what the PTY host says of it', () => {
  const MIN = 60_000;
  let dir: string;
  let made: PtyLike;
  let registry: PtyRegistry;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-sleep-'));
    registry = new PtyRegistry({
      spawner: () => (made = chatPty()),
      hasConversation: () => false,
      sessionsPath: path.join(dir, 'pty-sessions.json'),
    });
    registry.spawn('c', { cwd: dir, tool: getAiTool({}), form: 'chat' });
  });
  afterEach(() => {
    registry.disposeAllKeepingState();
    vi.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const asleep = () => sleepCandidates(registry.list(), Date.now(), 10 * MIN, idle);

  it('not right after a long turn (it has no output, only what it says), and after the quiet time it is', () => {
    // An hour of work, a line now and then: the quiet time counts from the last of them, not from its start.
    for (let i = 0; i < 12; i++) {
      vi.setSystemTime(Date.now() + 5 * MIN);
      made.onActivity!();
    }
    expect(asleep()).toEqual([]);
    vi.setSystemTime(Date.now() + 9 * MIN);
    expect(asleep()).toEqual([]);
    vi.setSystemTime(Date.now() + 2 * MIN);
    expect(asleep()).toEqual(['c']);
  });

  it('an open Chat page doesn’t keep it awake (a message wakes it, as opening the terminal does)', () => {
    expect(registry.followChat('c', () => {})).not.toBeNull();
    vi.setSystemTime(NOW + 11 * MIN);
    expect(asleep()).toEqual(['c']);
  });
});

describe('sleepAfterMs', () => {
  it('0 = never; ten minutes by default; nothing shorter than five (a sleep is recorded, so the Terminal tab wakes it)', () => {
    expect(DEFAULT_SLEEP_AFTER_MINUTES).toBe(10);
    expect(sleepAfterMs(0)).toBe(0);
    expect(sleepAfterMs(2)).toBe(5 * 60_000);
    expect(sleepAfterMs(10)).toBe(10 * 60_000);
    expect(sleepAfterMs(240)).toBe(240 * 60_000);
  });
});

describe('stillAtWork — idle means idle: a quiet Claude still doing something is never stopped', () => {
  const p = { id: 's1', pid: 42, startedAt: '2026-09-30T17:00:00Z' };
  const idle = (over: Partial<SleepChecks> = {}): SleepChecks => ({
    shown: () => 'idle',
    live: () => 'idle',
    backgroundCommands: () => 0,
    runningFrom: async () => [],
    resumable: () => true,
    ...over,
  });

  it('truly idle: may sleep', async () => {
    expect(await stillAtWork(p, idle())).toBeNull();
  });

  it('working, waiting for you, Claude Code busy (a background agent) or at a dialog: awake', async () => {
    expect(await stillAtWork(p, idle({ shown: () => 'working' }))).toMatch(/working/);
    expect(await stillAtWork(p, idle({ shown: () => 'needs_input' }))).toMatch(/answer/);
    expect(await stillAtWork(p, idle({ live: () => 'busy' }))).toMatch(/busy/);
    expect(await stillAtWork(p, idle({ live: () => 'waiting' }))).toMatch(/dialog/);
    // Claude Code's own word for a background command still running: awake, whatever the transcript read says.
    expect(await stillAtWork(p, idle({ live: () => 'shell' }))).toBe('Claude Code says a background command it started is still running');
  });

  it('a background command it started still running: awake — asked from the Claude process start, its pid passed along', async () => {
    const live = vi.fn(() => 'idle' as const);
    const backgroundCommands = vi.fn(() => 2);
    expect(await stillAtWork(p, idle({ live, backgroundCommands }))).toBe('2 background commands it started are still running');
    expect(live).toHaveBeenCalledWith('s1', 42, Date.parse(p.startedAt));
    expect(backgroundCommands).toHaveBeenCalledWith('s1', Date.parse(p.startedAt));
  });

  it('something still running from its folder (a dev server, a watcher): awake, named', async () => {
    const why = await stillAtWork(p, idle({ runningFrom: async () => ['node vite.js (PID 1)', 'dotnet watch (PID 2)', 'x (PID 3)'] }));
    expect(why).toBe('still running from its folder: node vite.js (PID 1), dotnet watch (PID 2) and 1 more');
  });

  it("a check that can't tell keeps it awake (fail safe), whichever it is", async () => {
    const boom = () => {
      throw new Error('its session is gone');
    };
    expect(await stillAtWork(p, idle({ shown: boom }))).toMatch(/couldn't tell.*its session is gone/);
    expect(await stillAtWork(p, idle({ backgroundCommands: boom }))).toMatch(/couldn't tell/);
    expect(
      await stillAtWork(p, idle({ runningFrom: async () => Promise.reject(new Error("couldn't read the running processes")) })),
    ).toMatch(/couldn't tell/);
  });

  it('sleepPlan: the ones to stop, and why each other one stays', async () => {
    const plan = await sleepPlan([p, { ...p, id: 's2' }], idle({ shown: (id) => (id === 's2' ? 'working' : 'idle') }));
    expect(plan).toEqual({ sleep: ['s1'], awake: [{ id: 's2', why: 'its Claude is working' }] });
  });
});

describe('putToSleep: one after the other, each looked at again just before its own stop', () => {
  it('one you wrote to while the ones before it were being stopped stays awake', async () => {
    let quiet = ['a', 'b', 'c'];
    const stopped: string[] = [];
    const stop = async (id: string) => {
      stopped.push(id);
      quiet = ['c'];
    };
    expect(await putToSleep(['a', 'b', 'c'], { quiet: async () => quiet, stop })).toEqual(['a', 'c']);
    expect(stopped).toEqual(['a', 'c']);
  });

  it('a host that can’t be asked: nothing is stopped', async () => {
    const stop = vi.fn(async () => {});
    const quiet = async () => Promise.reject(new Error('the PTY host is busy'));
    expect(await putToSleep(['a'], { quiet, stop })).toEqual([]);
    expect(stop).not.toHaveBeenCalled();
  });
});

describe('a Claude with no conversation yet is never put to sleep (reported: a session started with a prompt came back empty)', () => {
  const p = { id: 's1', pid: 42, startedAt: '2026-11-19T07:50:53Z' };
  const checks = (over: Partial<SleepChecks> = {}): SleepChecks => ({
    shown: () => null,
    live: () => null,
    backgroundCommands: () => 0,
    runningFrom: async () => [],
    resumable: () => false,
    ...over,
  });

  it('quiet, unattended, no status and no live state (it sits at "do you trust this folder?"): it stays awake, and says why', async () => {
    const why = await stillAtWork(p, checks());
    expect(why).toBe(NOT_RESUMABLE);
    expect(why).toContain('no conversation to resume yet');
    const plan = await sleepPlan([p], checks());
    expect(plan).toEqual({ sleep: [], awake: [{ id: 's1', why: NOT_RESUMABLE }] });
  });

  it('once it has a conversation it sleeps like any other; a check that can’t tell keeps it awake', async () => {
    expect(await stillAtWork(p, checks({ resumable: () => true }))).toBeNull();
    expect(
      await stillAtWork(
        p,
        checks({
          resumable: () => {
            throw new Error('its session is gone');
          },
        }),
      ),
    ).toContain("couldn't tell");
  });
});
