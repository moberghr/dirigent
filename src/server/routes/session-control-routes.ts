import type { Hono } from 'hono';
import { findSession } from '../../core/sessions/web-state.js';
import { loadHistory } from '../../core/sessions/history.js';
import { chatIsUp, disposePty, ensurePty, peekPty, ptyForm, ptyPids, readPtyScreen } from '../../core/pty/pty-pool.js';
import { internalRunPids } from '../../core/diff/checkpoint-summary.js';
import { isPidAlive } from '../../core/platform/process.js';
import { agentsBySession } from '../../core/sessions/live-agents.js';
import { liveAgents } from '../../core/agents/index.js';
import { markAgentStopped, markTurnStopped, readStatus } from '../../core/status/session-status.js';
import { inOrder } from '../../core/chat/chat-order.js';
import { NOTE_NUDGE } from '../../core/comments/pending-delivery.js';
import { outcomeFromWire } from '../../core/comments/note-delivery.js';
import { archivedRefusal, sendToSession, type SendDeps, type SendResult } from '../../core/sessions/session-control.js';
import { legacyUnsafeCheck } from '../../core/sessions/legacy-unsafe-io.js';
import type { AgentControlWire, BackgroundStopWire, LastReplyWire, RunsIn, ScreenWire, SendWire } from '../../core/api-types.js';
import { stopBackgroundWork } from '../../core/sessions/background-work.js';
import { agentOf } from '../../core/agents/index.js';
import { lastReplyOf } from '../../core/conversations/last-reply.js';

/**
 * Driving a session from outside its terminal (session-control.ts), for
 * `dirigent send / start / stop / screen` and anything else that asks:
 *
 *   POST /api/sessions/:id/send         {text}         → SendWire
 *   POST /api/sessions/:id/agent/start  {force?}       → AgentControlWire (resumes its conversation)
 *   POST /api/sessions/:id/agent/stop                  → AgentControlWire
 *   POST /api/sessions/:id/background/stop             → BackgroundStopWire (its agent's background commands, at its prompt)
 *   GET  /api/sessions/:id/screen                      → ScreenWire (the terminal as text; nothing started)
 *   GET  /api/sessions/:id/last-reply                  → LastReplyWire (its agent's newest message, as written)
 *
 * All but the screen hold for a session in Chat as they are: its agent is started in the form the session has, and a
 * message typed into it is one sent to it, in its turn among those its page sends (chat-order.ts). Answering a permission prompt is the existing POST …/answer (status-routes.ts).
 */
export interface ControlDeps extends SendDeps {
  /** Start its Claude in the host, resuming its conversation, with no first message. Not started: `false`, or why in words. */
  resume: (id: string) => Promise<boolean | { error: string }>;
  /** How its agent runs in the host now; null: it doesn't. */
  form: (id: string) => RunsIn | null;
  /** Stop its agent, and drop a start of it that still waits. */
  stop: (id: string) => Promise<void>;
  screen: (id: string) => Promise<string | null>;
  /** Its agent's newest message as written (null: none yet), or why it can't be read. */
  lastReply: (id: string) => { text: string | null } | { error: string };
  /** Stop its agent's background commands (background-work.ts): what was stopped, or why nothing was. */
  stopBackground: (id: string) => Promise<BackgroundStopWire | { error: string }>;
}

/**
 * Its Claude runs in a terminal outside the PTY host (Claude Code's process files). That list is a few seconds old: one the
 * host stopped a moment ago is still on it, so a process that is gone isn't counted. Nor is a run of our own in its folder.
 */
export function runsOutside(id: string): boolean {
  const hostPids = ptyPids();
  const ours = internalRunPids();
  return (agentsBySession(liveAgents(), loadHistory()).get(id) ?? []).some(
    (c) => !hostPids.has(c.pid) && !ours.has(c.pid) && isPidAlive(c.pid),
  );
}

/**
 * `ensurePty` as a yes, or why not in words: for a session in Chat they say what to do (restart the PTY host, update its
 * agent), or why its agent ended as soon as it was started.
 */
async function start(id: string, extra: { initialPrompt?: string } = {}): Promise<boolean | { error: string }> {
  try {
    if (!(await ensurePty(id, extra))) return false;
    await chatIsUp(id);
    return true;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

function realDeps(app: Hono): ControlDeps {
  return {
    post: async (id, body) => {
      const res = await app.request(`/api/sessions/${encodeURIComponent(id)}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'general', status: 'published', body }),
      });
      if (!res.ok) throw new Error(`queueing the message failed (${res.status})`);
      return outcomeFromWire(await res.json().catch(() => null));
    },
    hostRuns: peekPty,
    runningOutside: runsOutside,
    start: (id) => start(id, { initialPrompt: NOTE_NUDGE }),
    resume: (id) => start(id),
    form: ptyForm,
    state: (id) => readStatus(id)?.state ?? null,
    archived: (id) => {
      const s = findSession(id);
      return s?.archivedAt ? { target: s.target, branch: s.branch } : null;
    },
    // From before --unsafe was retired (legacy-unsafe.ts; remove next release).
    stillUnsafe: legacyUnsafeCheck(ptyPids),
    // `dirigent stop`: recorded like a sleep, so the Terminal tab starts it again when opened.
    // Not where nothing ran: the signs of one open elsewhere from before that would count for nothing.
    stop: async (id) => {
      const ran = peekPty(id);
      await disposePty(id);
      if (!ran) return;
      // Stopped mid-turn it says no more: its turn is over, as at a switch.
      await markTurnStopped(id).catch(() => {});
      await markAgentStopped(id).catch(() => {});
    },
    screen: readPtyScreen,
    lastReply: (id) => {
      const s = findSession(id);
      const agent = s ? agentOf(s) : null;
      if (!s || !agent?.conversation) return { error: `Dirigent can't read ${agent?.name ?? 'its agent'}'s conversations yet` };
      return { text: lastReplyOf(agent.conversation.read(s, { last: 40 })) };
    },
    stopBackground: async (id) => {
      const s = findSession(id);
      const toolShell = s ? agentOf(s).live?.toolShell : undefined;
      if (!s || !toolShell) return { error: `Dirigent can't tell ${s ? agentOf(s).name : 'its agent'}'s background commands apart yet` };
      return stopBackgroundWork(agentsBySession(liveAgents(), loadHistory()).get(id) ?? [], toolShell);
    },
  };
}

/** What `dirigent screen` is told of a session in Chat, and what to do instead. */
const NO_SCREEN = 'it runs in Chat, without a terminal, so it has no screen: `dirigent read` shows its conversation';

export function mountSessionControlRoutes(
  app: Hono,
  opts: {
    broadcast: (event: string, data: unknown) => void;
    /** It is being moved between Terminal and Chat now (`mountChatRoutes`). */
    switching?: (id: string) => boolean;
    deps?: Partial<ControlDeps>;
  },
): void {
  const deps: ControlDeps = { ...realDeps(app), ...opts.deps };
  const body = async (c: { req: { json: () => Promise<unknown> } }) =>
    ((await c.req.json().catch(() => null)) ?? {}) as { text?: unknown; force?: unknown };

  app.post('/api/sessions/:id/send', async (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    const given = body(c);
    const send = async (): Promise<SendResult> => {
      const { text } = await given;
      return typeof text === 'string' ? sendToSession(id, text, deps) : { ok: false, status: 400, error: 'text is required' };
    };
    const r = await (session.runsIn === 'chat' ? inOrder(id, send) : send()).catch((err: Error) => ({
      ok: false as const,
      status: 502 as const,
      error: err.message,
    }));
    if (!r.ok) return c.json({ error: r.error }, r.status);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ how: r.how, ...(r.held ? { held: r.held } : {}), sentAt: r.sentAt } satisfies SendWire);
  });

  app.post('/api/sessions/:id/agent/start', async (c) => {
    const id = c.req.param('id');
    const s = findSession(id);
    if (!s) return c.json({ error: 'unknown session' }, 404);
    if (s.archivedAt) return c.json({ error: archivedRefusal(s) }, 409);
    if (deps.hostRuns(id)) return c.json({ how: 'running' } satisfies AgentControlWire);
    // A second Claude on the same conversation broke the user's own terminal once (terminal-ws.ts).
    if (deps.runningOutside(id) && (await body(c)).force !== true) {
      return c.json(
        { error: 'its Claude runs in a terminal outside work; a second one would share its conversation (--force to start one anyway)' },
        409,
      );
    }
    const started = await deps.resume(id);
    if (started !== true) return c.json({ error: started ? started.error : 'its Claude could not be started' }, 502);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ how: 'started' } satisfies AgentControlWire);
  });

  app.post('/api/sessions/:id/agent/stop', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    // The switch stops and starts its agent itself, and would start it after this stop too.
    if (opts.switching?.(id)) return c.json({ error: 'it is being switched right now: try again in a moment' }, 409);
    const running = deps.hostRuns(id);
    if (!running && deps.runningOutside(id)) return c.json({ error: 'its Claude runs in a terminal outside work: stop it there' }, 409);
    try {
      // Also where nothing runs: a start of it may wait for the agent before it to be gone, and would run seconds after this.
      await deps.stop(id);
    } catch (err) {
      // A PTY host that runs and doesn't answer.
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
    if (!running) return c.json({ how: 'not-running' } satisfies AgentControlWire);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ how: 'stopped' } satisfies AgentControlWire);
  });

  // A POST: it stops processes (§1.5).
  app.post('/api/sessions/:id/background/stop', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const r = await deps.stopBackground(id);
    if ('error' in r) return c.json(r, 409);
    if (r.stopped.length) opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json(r satisfies BackgroundStopWire);
  });

  // A read: never starts anything (§1.5).
  app.get('/api/sessions/:id/screen', async (c) => {
    const id = c.req.param('id');
    const s = findSession(id);
    if (!s) return c.json({ error: 'unknown session' }, 404);
    // What runs says it; while nothing does (it sleeps), its session.
    if ((deps.form(id) ?? s.runsIn) === 'chat') return c.json({ error: NO_SCREEN }, 409);
    return c.json({ text: deps.hostRuns(id) ? await deps.screen(id) : null } satisfies ScreenWire);
  });

  // A read too: "Copy Claude's last reply" — the Markdown it wrote, not the terminal's wrapped drawing of it.
  app.get('/api/sessions/:id/last-reply', (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const r = deps.lastReply(id);
    return 'error' in r ? c.json({ error: r.error }, 409) : c.json({ text: r.text } satisfies LastReplyWire);
  });
}
