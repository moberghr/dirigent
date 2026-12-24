import { describe, expect, it, vi } from 'vitest';
import type { RunsIn } from '../../../src/core/api-types.js';
import { createRunIn, type RunInDeps } from '../../../src/core/chat/run-in.js';
import type { WorktreeSession } from '../../../src/core/sessions/session-types.js';

/** Switching a session between Terminal and Chat: the policy (run-in.ts), with a session and a PTY host faked. */

const session = (over: Partial<WorktreeSession> = {}): WorktreeSession => ({
  target: 'api',
  branch: 'feat/x',
  isGroup: false,
  paths: ['/wt/api/feat-x'],
  createdAt: '2026-12-22T09:00:00Z',
  lastAccessedAt: '2026-12-22T09:00:00Z',
  ...over,
});
const inForm = (form: RunsIn, over: Partial<WorktreeSession> = {}) => session({ ...over, ...(form === 'chat' ? { runsIn: 'chat' } : {}) });
const errorOf = (r: { ok: boolean }) => (r as { error?: string }).error ?? '';

/** One session `s`, recorded in `form`, its agent running as `runs` (null: not at all). `log`: what was done to it, in order. */
function world(form: RunsIn, runs: RunsIn | null = form, over: Partial<RunInDeps> = {}) {
  const w = {
    s: inForm(form) as WorktreeSession | null,
    runs,
    log: [] as string[],
    /** The conversation it is recorded in. */
    in: 'one' as string | null,
    form: (): RunsIn => w.s?.runsIn ?? 'terminal',
  };
  const deps: RunInDeps = {
    session: (id) => (id === 's' ? w.s : null),
    canChat: () => true,
    noStart: (s) => (s.archivedAt ? 'This session is archived.' : null),
    folderGone: () => false,
    chatRefusal: async () => null,
    runningOutside: () => false,
    restarting: () => false,
    busy: async () => false,
    running: async () => w.runs,
    record: (_s, to) => {
      w.log.push(`record ${to}`);
      if (!w.s) return false;
      w.s = inForm(to, { archivedAt: w.s.archivedAt });
      return true;
    },
    conversations: () => [{ id: 'one' }, { id: 'two' }],
    conversation: () => w.in,
    recordConversation: (_s, id) => {
      w.log.push(`record ${id}`);
      if (!w.s) return false;
      w.in = id;
      return true;
    },
    stop: async () => {
      w.log.push('stop');
      w.runs = null;
      return true;
    },
    // As the host: it starts nothing for a session whose agent runs, and in the form recorded.
    start: async () => {
      w.log.push(`start ${w.form()}`);
      if (w.runs) throw new Error(`a second agent started beside the one in ${w.runs}`);
      w.runs = w.form();
    },
    markStopped: async () => {},
    ...over,
  };
  return { w, deps, runIn: createRunIn(deps) };
}

describe('switching', () => {
  it.each([
    ['terminal', 'chat'],
    ['chat', 'terminal'],
  ] as const)('%s to %s, idle: recorded, stopped, and once it is gone started there', async (from, to) => {
    const { w, runIn } = world(from);
    expect(await runIn('s', to)).toEqual({ ok: true, in: to, how: 'restarted' });
    // Recorded before anything is stopped: a crash after any of these leaves a next start in the form you chose.
    expect(w.log).toEqual([`record ${to}`, 'stop', `start ${to}`]);
    expect([w.form(), w.runs]).toEqual([to, to]);
  });

  it('there already, running or not: the same, and nothing is touched', async () => {
    for (const runs of ['chat', null] as const) {
      const { w, runIn } = world('chat', runs);
      expect(await runIn('s', 'chat')).toEqual({ ok: true, in: 'chat', how: 'same' });
      expect(w.log).toEqual([]);
    }
  });

  it('not running: only recorded, also when it last said it was working', async () => {
    const { w, runIn } = world('terminal', null, { busy: async () => true });
    expect(await runIn('s', 'chat')).toEqual({ ok: true, in: 'chat', how: 'recorded' });
    expect(w.log).toEqual(['record chat']);
  });

  it('recorded there, but its agent still runs the other way (a switch cut short): moved there', async () => {
    const { w, runIn } = world('chat', 'terminal');
    expect(await runIn('s', 'chat')).toEqual({ ok: true, in: 'chat', how: 'restarted' });
    expect(w.log).toEqual(['record chat', 'stop', 'start chat']);
  });

  it('running there already, only its record says otherwise: recorded, its turn not cut', async () => {
    const { w, runIn } = world('terminal', 'chat', { busy: async () => true });
    expect(await runIn('s', 'chat')).toEqual({ ok: true, in: 'chat', how: 'recorded' });
    expect(w.log).toEqual(['record chat']);
  });

  it('working, or waiting on you: asks first; with force it is done', async () => {
    const { w, runIn } = world('terminal', 'terminal', { busy: async () => true });
    const r = await runIn('s', 'chat');
    expect(r).toMatchObject({ ok: false, status: 409, working: true });
    expect(errorOf(r)).toContain('cuts that turn off');
    expect(w.log).toEqual([]);
    expect(await runIn('s', 'chat', { force: true })).toEqual({ ok: true, in: 'chat', how: 'restarted' });
  });

  it('its terminal started while it was looked into (its tab was opened a moment before): moved, not only recorded', async () => {
    const { w, deps } = world('terminal', null);
    const chatRefusal = async () => ((w.runs = 'terminal'), null);
    expect(await createRunIn({ ...deps, chatRefusal })('s', 'chat')).toEqual({ ok: true, in: 'chat', how: 'restarted' });
    expect(w.log).toEqual(['record chat', 'stop', 'start chat']);
    expect([w.form(), w.runs]).toEqual(['chat', 'chat']);

    // And asked about, when it works by then.
    const other = world('terminal', null, { busy: async () => true });
    const meanwhile = async () => ((other.w.runs = 'terminal'), null);
    expect(await createRunIn({ ...other.deps, chatRefusal: meanwhile })('s', 'chat')).toMatchObject({ ok: false, working: true });
    expect(other.w.log).toEqual([]);
  });
});

describe('going on in another conversation of its folder', () => {
  const inChat = (over: Partial<RunInDeps> = {}, runs: RunsIn | null = 'chat') => world('chat', runs, over);

  it('idle: recorded, stopped, recorded once more, and started in it', async () => {
    const { w, runIn } = inChat();
    expect(await runIn.conversation('s', 'two')).toEqual({ ok: true, id: 'two', how: 'restarted' });
    // The last hook of the one that is stopped records the conversation that one was in.
    expect(w.log).toEqual(['record two', 'stop', 'record two', 'start chat']);
    expect([w.in, w.runs]).toEqual(['two', 'chat']);
    expect(await runIn.conversation('s', 'two')).toEqual({ ok: true, id: 'two', how: 'same' });
  });

  it('not running: only recorded; its next start is in it', async () => {
    const { w, runIn } = inChat({ busy: async () => true }, null);
    expect(await runIn.conversation('s', 'two')).toEqual({ ok: true, id: 'two', how: 'recorded' });
    expect(w.log).toEqual(['record two']);
  });

  it('working: asks first; with force it is done', async () => {
    const { w, runIn } = inChat({ busy: async () => true });
    expect(await runIn.conversation('s', 'two')).toMatchObject({ ok: false, status: 409, working: true });
    expect(w.log).toEqual([]);
    expect(await runIn.conversation('s', 'two', { force: true })).toMatchObject({ ok: true, how: 'restarted' });
  });

  it('one that is none of its own, or a session in Terminal: refused, with nothing touched', async () => {
    const { w, runIn } = inChat();
    for (const id of ['three', '', '../one']) expect(await runIn.conversation('s', id), id).toMatchObject({ ok: false, status: 404 });
    expect(await runIn.conversation('nobody', 'two')).toMatchObject({ ok: false, status: 404 });
    expect(w.log).toEqual([]);
    const terminal = world('terminal');
    expect(await terminal.runIn.conversation('s', 'two')).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('/resume'),
    });
    const archived = inChat();
    archived.w.s = inForm('chat', { archivedAt: '2026-12-24T00:00:00Z' });
    expect(await archived.runIn.conversation('s', 'two')).toMatchObject({ ok: false, status: 409 });
    expect([...terminal.w.log, ...archived.w.log]).toEqual([]);
  });

  it('it doesn’t start there: back in the one it had, running, and says so', async () => {
    const { w, deps } = inChat();
    const start = async (id: string) => {
      if (w.in === 'two') throw new Error('No conversation found');
      await deps.start(id);
    };
    const r = await createRunIn({ ...deps, start }).conversation('s', 'two');
    expect(r).toMatchObject({ ok: false, status: 502 });
    expect(errorOf(r)).toBe(
      "its agent couldn't be started in that conversation (No conversation found); it stays in the conversation it had, where its agent runs",
    );
    expect([w.in, w.runs]).toEqual(['one', 'chat']);
  });

  it('one switch at a time, of either kind', async () => {
    const { w, runIn } = inChat();
    const first = runIn.conversation('s', 'two');
    expect(runIn.switching('s')).toBe(true);
    const other = await runIn('s', 'terminal');
    expect(other).toMatchObject({ ok: false, status: 409 });
    expect(errorOf(other)).toContain('switched to another conversation right now');
    expect(await runIn.conversation('s', 'one')).toMatchObject({ ok: false, status: 409 });
    expect(await runIn.conversation('s', 'two')).toEqual(await first);
    expect(w.log.filter((l) => l === 'stop')).toHaveLength(1);
    expect(runIn.switching('s')).toBe(false);
  });
});

describe('a message that comes while it is switched', () => {
  it('goes on once that is over; at once where none runs', async () => {
    const { w, runIn } = world('terminal');
    expect(await runIn.over('s')).toBeNull();
    void runIn('s', 'chat');
    expect(await runIn.over('s')).toBeNull();
    expect([w.runs, runIn.switching('s')]).toEqual(['chat', false]);
  });

  it('nothing was switched, only asked whether to: it goes on as if there had been none', async () => {
    const { runIn } = world('chat', 'chat', { busy: async () => true });
    void runIn.conversation('s', 'two');
    expect(await runIn.over('s')).toBeNull();
  });

  it('it failed: why, in words', async () => {
    const { runIn } = world('chat', 'chat', { stop: async () => false });
    void runIn.conversation('s', 'two');
    expect(await runIn.over('s')).toBe(
      "it waited for the switch to another conversation, which failed: its agent didn't stop; it stays in the conversation it had",
    );
  });

  it('it takes too long: told so after 25 s, not held for ever', async () => {
    vi.useFakeTimers();
    try {
      const { runIn } = world('chat', 'chat', { stop: () => new Promise(() => {}) });
      void runIn.conversation('s', 'two');
      let told: string | null | undefined;
      void runIn.over('s').then((why) => (told = why));
      await vi.advanceTimersByTimeAsync(24_000);
      expect(told).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1000);
      expect(told).toBe('it is still being switched to another conversation: send it again in a moment');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('refused before anything is touched', () => {
  const refusal = async (over: Partial<RunInDeps>, to: RunsIn = 'chat', from: RunsIn = 'terminal') => {
    const { w, runIn } = world(from, from, over);
    const r = await runIn('s', to, { force: true });
    expect(w.log).toEqual([]);
    if (r.ok) throw new Error('it was switched');
    expect(r.working).toBeUndefined();
    return r;
  };

  it('an unknown session: 404', async () => {
    const { w, runIn } = world('terminal');
    expect(await runIn('nobody', 'chat')).toEqual({ ok: false, status: 404, error: 'unknown session' });
    expect(w.log).toEqual([]);
  });

  it('an agent that can’t run without a terminal', async () => {
    expect(await refusal({ canChat: () => false })).toMatchObject({ status: 409, error: expect.stringContaining('has no Chat') });
  });

  it('anything but Terminal or Chat: 400', async () => {
    expect(await refusal({}, 'both' as RunsIn)).toMatchObject({ status: 400 });
    expect(await refusal({}, 'toString' as RunsIn)).toMatchObject({ status: 400 });
  });

  it('archived, being archived or setting up: why nothing may be started', async () => {
    expect(await refusal({ noStart: () => 'Setting up.' })).toEqual({ ok: false, status: 409, error: 'Setting up.' });
    expect(await refusal({ noStart: () => 'Setting up.' }, 'terminal', 'chat')).toMatchObject({ status: 409 });
  });

  it('its folder is gone', async () => {
    expect(await refusal({ folderGone: () => true })).toMatchObject({
      status: 409,
      error: expect.stringContaining('its folder is gone (/wt/api/feat-x)'),
    });
  });

  it('it couldn’t run in Chat; asked only on the way there', async () => {
    const old = { chatRefusal: async () => 'restart the PTY host' };
    expect(await refusal(old)).toEqual({ ok: false, status: 409, error: 'restart the PTY host' });
    expect(await world('chat', 'chat', old).runIn('s', 'terminal')).toMatchObject({ ok: true, how: 'restarted' });
  });

  it('its agent runs outside Dirigent', async () => {
    expect(await refusal({ runningOutside: () => true })).toMatchObject({
      status: 409,
      error: expect.stringContaining('outside Dirigent'),
    });
  });

  it('its agent is being restarted in place, so it runs nowhere for a moment: not only recorded, it would come back as it was', async () => {
    const { w, runIn } = world('terminal', null, { restarting: (id) => id === 's' });
    expect(await runIn('s', 'chat')).toEqual({
      ok: false,
      status: 409,
      error: 'its agent is being restarted right now: try again in a moment',
    });
    expect(w.log).toEqual([]);
  });

  it('what refuses it is said before it asks whether to cut the turn', async () => {
    const { runIn } = world('terminal', 'terminal', { busy: async () => true, chatRefusal: async () => 'too old' });
    expect(await runIn('s', 'chat')).toEqual({ ok: false, status: 409, error: 'too old' });
  });

  it('archived or removed while it was looked into', async () => {
    for (const [after, status] of [
      [session({ archivedAt: '2026-12-22T10:00:00Z' }), 409],
      [null, 404],
    ] as const) {
      const { w, deps } = world('terminal');
      const runIn = createRunIn({ ...deps, chatRefusal: async () => ((w.s = after), null) });
      expect(await runIn('s', 'chat')).toMatchObject({ ok: false, status });
      expect(w.log).toEqual([]);
      // Also at the last thing asked, whether it works.
      const last = world('terminal');
      const busy = async () => ((last.w.s = after), false);
      expect(await createRunIn({ ...last.deps, busy })('s', 'chat')).toMatchObject({ ok: false, status });
      expect(last.w.log).toEqual([]);
    }
  });

  it('the host can’t be asked how it runs: 502, in its words', async () => {
    const running = async () => {
      throw new Error('the PTY host is busy');
    };
    expect(await refusal({ running })).toEqual({ ok: false, status: 502, error: 'the PTY host is busy' });
  });
});

describe('a switch that fails leaves it on the form it had', () => {
  it.each([
    ['terminal', 'chat', 'Terminal'],
    ['chat', 'terminal', 'Chat'],
  ] as const)('%s to %s, and it doesn’t start there: put back, started again as it was, and said', async (from, to, name) => {
    const { w, deps } = world(from);
    const runIn = createRunIn({
      ...deps,
      start: async (id) => {
        if (w.form() === to) {
          w.log.push(`start ${to} fails`);
          throw new Error('Claude Code is too old');
        }
        await deps.start(id);
      },
    });
    const r = await runIn('s', to);
    expect(r).toMatchObject({ ok: false, status: 502 });
    expect(errorOf(r)).toContain('Claude Code is too old');
    expect(errorOf(r)).toContain(`it stays in ${name}, where its agent runs`);
    expect(w.log).toEqual([`record ${to}`, 'stop', `start ${to} fails`, `record ${from}`, `start ${from}`]);
    expect([w.form(), w.runs]).toEqual([from, from]);
  });

  it('nor does the old form start again: said too, and recorded as it was', async () => {
    const { w, deps } = world('terminal');
    const start = async () => {
      w.log.push(`start ${w.form()}`);
      throw new Error(`no ${w.form()}`);
    };
    const r = await createRunIn({ ...deps, start })('s', 'chat');
    expect(r).toMatchObject({ ok: false, status: 502 });
    for (const part of ['no chat', 'it stays in Terminal', "couldn't be started again there either: no terminal"])
      expect(errorOf(r)).toContain(part);
    // Each form tried once.
    expect(w.log).toEqual(['record chat', 'stop', 'start chat', 'record terminal', 'start terminal']);
    expect(w.form()).toBe('terminal');
  });

  it('its agent stopped and none runs in its place: recorded as stopped by Dirigent, and only then', async () => {
    /** The sessions recorded so, after a switch to Chat. */
    const marked = async (over: (w: ReturnType<typeof world>) => Partial<RunInDeps>) => {
      const from = world('terminal');
      const ids: string[] = [];
      const markStopped = async (id: string) => void ids.push(id);
      await createRunIn({ ...from.deps, markStopped, ...over(from) })('s', 'chat');
      return ids;
    };
    const fails = async () => {
      throw new Error('no');
    };
    expect(await marked(() => ({ start: fails }))).toEqual(['s']);
    // Nor can the form it had be put back.
    const notBack = ({ deps }: ReturnType<typeof world>): Partial<RunInDeps> => ({
      start: fails,
      record: (s, to) => {
        if (to === 'terminal') throw new Error('database is locked');
        return deps.record(s, to);
      },
    });
    expect(await marked(notBack)).toEqual(['s']);
    // Archived meanwhile: nothing is started.
    const archivedAt = '2026-12-22T10:00:00Z';
    expect(await marked(({ w, deps }) => ({ stop: async (id) => ((w.s = session({ archivedAt })), deps.stop(id)) }))).toEqual(['s']);

    expect(await marked(() => ({}))).toEqual([]);
    expect(await marked(() => ({ stop: async () => false }))).toEqual([]); // it runs on
    expect(await marked(({ w, deps }) => ({ stop: async (id) => ((w.s = null), deps.stop(id)) }))).toEqual([]); // removed: nothing is written for it
    // It runs in its terminal again.
    const startsThere = ({ w, deps }: ReturnType<typeof world>) => ({
      start: (id: string) => (w.form() === 'chat' ? fails() : deps.start(id)),
    });
    expect(await marked(startsThere)).toEqual([]);
  });

  it('one half done before (recorded in Chat, running in its terminal) goes back to what ran', async () => {
    const { w, deps } = world('chat', 'terminal');
    const runIn = createRunIn({
      ...deps,
      start: async (id) => {
        if (w.form() === 'chat') throw new Error('no chat');
        await deps.start(id);
      },
    });
    expect(await runIn('s', 'chat')).toMatchObject({ ok: false, status: 502 });
    expect([w.form(), w.runs]).toEqual(['terminal', 'terminal']);
  });

  it('it doesn’t stop: put back, and nothing is started beside it', async () => {
    const { w, runIn } = world('terminal', 'terminal', { stop: async () => false });
    const r = await runIn('s', 'chat');
    expect(r).toMatchObject({ ok: false, status: 502 });
    expect(errorOf(r)).toBe("its agent didn't stop; it stays in Terminal");
    expect(w.log).toEqual(['record chat', 'record terminal']);
    expect([w.form(), w.runs]).toEqual(['terminal', 'terminal']);
  });

  it('a stop that fails on the way may have stopped it: put back, and started again as it was', async () => {
    const { w, deps } = world('terminal');
    const stop = async (id: string) => {
      await deps.stop(id);
      throw new Error('the PTY host did not answer');
    };
    const r = await createRunIn({ ...deps, stop })('s', 'chat');
    expect(r).toMatchObject({ ok: false, status: 502 });
    expect(errorOf(r)).toContain('the PTY host did not answer');
    expect(errorOf(r)).toContain('it stays in Terminal, where its agent runs');
    expect(w.log).toEqual(['record chat', 'stop', 'record terminal', 'start terminal']);
    expect([w.form(), w.runs]).toEqual(['terminal', 'terminal']);
  });

  it('it can’t be recorded: nothing is stopped', async () => {
    const record = () => {
      throw new Error('database is locked');
    };
    const { w, runIn } = world('terminal', 'terminal', { record });
    const r = await runIn('s', 'chat');
    expect(r).toMatchObject({ ok: false, status: 502 });
    expect(errorOf(r)).toContain('database is locked');
    expect(w.log).toEqual([]);
    expect(await world('terminal', 'terminal', { record: () => false }).runIn('s', 'chat')).toMatchObject({ ok: false, status: 404 });
  });

  it('nor can the form it had be put back: said which one it starts in next', async () => {
    const { w, deps } = world('terminal');
    const runIn = createRunIn({
      ...deps,
      record: (s, to) => {
        if (to === 'terminal') throw new Error('database is locked');
        return deps.record(s, to);
      },
      start: async () => {
        w.log.push('start');
        throw new Error('no chat');
      },
    });
    const r = await runIn('s', 'chat');
    expect(errorOf(r)).toContain('no chat');
    expect(errorOf(r)).toContain('its next start is in Chat');
    expect(w.log).toEqual(['record chat', 'stop', 'start']);
  });

  it('archived while its agent was stopped: put back, and not started again in either form', async () => {
    const { w, deps } = world('terminal');
    const runIn = createRunIn({
      ...deps,
      stop: async (id) => {
        w.s = { ...w.s!, archivedAt: '2026-12-22T10:00:00Z' };
        return deps.stop(id);
      },
    });
    const r = await runIn('s', 'chat');
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(errorOf(r)).toContain('This session is archived.');
    expect(w.log).toEqual(['record chat', 'stop', 'record terminal']);
    expect([w.form(), w.runs]).toEqual(['terminal', null]);
  });

  it('removed while its agent was stopped: nothing is started, or recorded, for it', async () => {
    const { w, deps } = world('terminal');
    const runIn = createRunIn({ ...deps, stop: async (id) => ((w.s = null), deps.stop(id)) });
    expect(await runIn('s', 'chat')).toMatchObject({ ok: false, status: 404 });
    expect(w.log).toEqual(['record chat', 'stop']);
  });
});

describe('two at once', () => {
  /** A stop that waits until it is let go. */
  function held() {
    const { w, deps } = world('terminal');
    let letGo!: () => void;
    const until = new Promise<void>((r) => (letGo = r));
    return { w, letGo, runIn: createRunIn({ ...deps, stop: async (id) => (await until, deps.stop(id)) }) };
  }

  it('to the same form: one switch, and both get its result', async () => {
    const { w, letGo, runIn } = held();
    const both = Promise.all([runIn('s', 'chat'), runIn('s', 'chat')]);
    letGo();
    expect(await both).toEqual([
      { ok: true, in: 'chat', how: 'restarted' },
      { ok: true, in: 'chat', how: 'restarted' },
    ]);
    expect(w.log).toEqual(['record chat', 'stop', 'start chat']);
  });

  it('to the other form: refused while the first is being done, and possible after it', async () => {
    const { w, letGo, runIn } = held();
    const first = runIn('s', 'chat');
    expect(await runIn('s', 'terminal', { force: true })).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('being switched to Chat'),
    });
    // Said to whatever else would stop and start its agent (a switch of account).
    expect([runIn.switching('s'), runIn.switching('other')]).toEqual([true, false]);
    letGo();
    expect(await first).toMatchObject({ ok: true, how: 'restarted' });
    expect(runIn.switching('s')).toBe(false);
    expect(await runIn('s', 'terminal')).toEqual({ ok: true, in: 'terminal', how: 'restarted' });
    expect(w.log).toEqual(['record chat', 'stop', 'start chat', 'record terminal', 'stop', 'start terminal']);
  });

  it('one that failed isn’t held against the next', async () => {
    const { w, deps } = world('terminal');
    let tries = 0;
    const runIn = createRunIn({ ...deps, stop: async (id) => ++tries > 1 && deps.stop(id) });
    expect(await runIn('s', 'chat')).toMatchObject({ ok: false, status: 502 });
    expect(await runIn('s', 'chat')).toEqual({ ok: true, in: 'chat', how: 'restarted' });
    expect(w.runs).toBe('chat');
  });

  it('two sessions don’t wait for each other', async () => {
    const { deps, w } = world('terminal');
    let letGo!: () => void;
    const until = new Promise<void>((r) => (letGo = r));
    const runIn = createRunIn({
      ...deps,
      session: () => w.s,
      running: async (id) => (id === 's' ? (await until, null) : null),
    });
    const first = runIn('s', 'chat');
    expect(await runIn('other', 'chat')).toMatchObject({ ok: true, how: 'recorded' });
    letGo();
    expect(await first).toMatchObject({ ok: true });
  });
});
