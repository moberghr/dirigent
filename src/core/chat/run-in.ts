import type { RunsIn } from '../api-types.js';
import { agentOf } from '../agents/index.js';
import { folderGoneReason } from '../pty/start-refused.js';
import { sessionFolder } from '../sessions/session-folder.js';
import type { WorktreeSession } from '../sessions/session-types.js';
import type { ChatConversationWire, RunsInWire } from './chat-wire.js';

/**
 * Switching a session between Terminal and Chat, on the same conversation, and one in Chat to another conversation of its
 * folder, which goes the same way. The policy is here; I/O is passed in
 * (server/routes/chat-routes.ts gives the real one, tests a fake).
 *
 * Its agent runs in one or the other, never in both: the new form is recorded, the agent stopped, and only once it is gone
 * started again. Recorded first, so a crash in between leaves a session whose next start is in the form you chose. When
 * the switch fails, the form it had is put back and its agent started in it again. One that isn't running is only recorded.
 *
 * What is recorded and what runs can differ (a switch cut short, a PTY host from before Chat): switching
 * to the form it is recorded in then moves the agent there.
 */
export interface RunInDeps {
  session: (id: string) => WorktreeSession | null;
  canChat: (session: WorktreeSession) => boolean;
  /** Why nothing may be started for it (archived, being archived, setting up), or null: `noClaudeBecause`. */
  noStart: (session: WorktreeSession, id: string) => string | null;
  folderGone: (session: WorktreeSession) => boolean;
  /** Why it couldn't run in Chat now: `chatStartRefusal`. */
  chatRefusal: (session: WorktreeSession) => Promise<string | null>;
  runningOutside: (id: string) => boolean;
  /** Its agent is being restarted in place (pty/agent-restart.ts): it runs nowhere for a moment, then again as it was. */
  restarting: (id: string) => boolean;
  /** It works, waits on you, or has something running in the background: a switch cuts that. */
  busy: (id: string) => Promise<boolean>;
  /** How it runs in the PTY host now. */
  running: (id: string) => Promise<RunsIn | null>;
  record: (session: WorktreeSession, to: RunsIn) => boolean;
  /** The conversations it could go on with in Chat (`AgentChat.conversations`). */
  conversations: (session: WorktreeSession) => ReadonlyArray<{ id: string }>;
  /** The one it is in; null: none yet. */
  conversation: (session: WorktreeSession) => string | null;
  recordConversation: (session: WorktreeSession, id: string) => boolean;
  /** Stop its agent; resolves whether it is really gone. */
  stop: (id: string) => Promise<boolean>;
  /** Start its agent in the form recorded; throws why it can't, also when it ended as soon as it was started in Chat. */
  start: (id: string) => Promise<void>;
  /**
   * Its agent was stopped and none runs in its place: recorded, as for `dirigent stop`, or opening the session would take
   * the last signs of that agent for one open in another terminal. Never throws.
   */
  markStopped: (id: string) => Promise<void>;
}

type Refused = { ok: false; status: 400 | 404 | 409 | 502; error: string; working?: true };
export type RunInResult = ({ ok: true } & RunsInWire) | Refused;
export type ConversationResult = ({ ok: true } & ChatConversationWire) | Refused;

const NAMES: Record<RunsIn, string> = { chat: 'Chat', terminal: 'Terminal' };

/** Where its agent runs, or in what conversation: how that is said, and how it is put on the session's record (false: the session is gone). */
interface Place {
  name: string;
  record: (session: WorktreeSession) => boolean;
  /** Recorded once more when its agent is gone: a last hook of that one may have recorded its own. */
  again?: true;
}

const no = (status: Refused['status'], error: string): Refused => ({ ok: false, status, error });
const wordsOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export interface RunIn {
  (id: string, to: RunsIn, opts?: { force?: boolean }): Promise<RunInResult>;
  /** Go on in another conversation of its folder. */
  conversation: (id: string, to: string, opts?: { force?: boolean }) => Promise<ConversationResult>;
  /** It is being switched right now: its agent is stopped and started by that. */
  switching: (id: string) => boolean;
  /**
   * Once the switch that runs now is over, for a message that came meanwhile; at once where none runs. Null: it can go on (also
   * where nothing was touched, only asked whether to). Else why not, in words: it failed, or takes longer than `OVER_WITHIN_MS`.
   */
  over: (id: string) => Promise<string | null>;
}

/** As long as a message waits for an agent that is between two processes (chat-send.ts). The slowest switch measured took 7 s. */
const OVER_WITHIN_MS = 25_000;

/** One switch at a time per session: asked for the same form again meanwhile, that one's result. */
export function createRunIn(deps: RunInDeps): RunIn {
  const going = new Map<string, { to: string; name: string; result: Promise<{ ok: true } | Refused> }>();
  const once = <T extends { ok: true }>(id: string, to: string, name: string, run: () => Promise<T | Refused>): Promise<T | Refused> => {
    const now = going.get(id);
    if (now?.to === to) return now.result as Promise<T | Refused>;
    if (now) return Promise.resolve(no(409, `it is being switched to ${now.name} right now: try again in a moment`));
    const result = run()
      .catch((err: unknown) => no(502, wordsOf(err)))
      .finally(() => going.delete(id));
    going.set(id, { to, name, result });
    return result;
  };
  const runIn = (id: string, to: RunsIn, { force }: { force?: boolean } = {}) =>
    once(id, to, NAMES[to], () => switchTo(id, to, force === true, deps));
  return Object.assign(runIn, {
    conversation: (id: string, to: string, { force }: { force?: boolean } = {}) =>
      once(id, `conversation ${to}`, 'another conversation', () => goOnIn(id, to, force === true, deps)),
    switching: (id: string) => going.has(id),
    over: async (id: string) => {
      const now = going.get(id);
      if (!now) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => (timer = setTimeout(resolve, OVER_WITHIN_MS, null)));
      const r = await Promise.race([now.result, late]);
      clearTimeout(timer);
      if (!r) return `it is still being switched to ${now.name}: send it again in a moment`;
      return r.ok || r.working ? null : `it waited for the switch to ${now.name}, which failed: ${r.error}`;
    },
  });
}

async function switchTo(id: string, to: RunsIn, force: boolean, deps: RunInDeps): Promise<RunInResult> {
  const session = deps.session(id);
  if (!session) return no(404, 'unknown session');
  if (!deps.canChat(session)) return no(409, `${agentOf(session).name} can't run without a terminal, so this session has no Chat`);
  if (!Object.hasOwn(NAMES, to)) return no(400, 'a session runs in "terminal" or in "chat"');
  let runs = await deps.running(id);
  if ((session.runsIn ?? 'terminal') === to && (runs === null || runs === to)) return { ok: true, in: to, how: 'same' };

  let refused = blocked(session, id, deps);
  if (!refused && to === 'chat') {
    refused = await deps.chatRefusal(session);
    // That can take seconds, and a start under way before it (its tab was just opened) may have it running by now.
    runs = await deps.running(id);
  }
  const working = !refused && !force && runs !== null && runs !== to && (await deps.busy(id));
  // Looked at again after what was waited for: nothing below may act on a session that was archived meanwhile.
  const s = deps.session(id);
  if (!s) return no(404, 'unknown session');
  const why = refused ?? blocked(s, id, deps);
  if (why) return no(409, why);

  // Nothing to stop: it doesn't run, or it runs there already and only its record says otherwise.
  const place = (form: RunsIn): Place => ({ name: NAMES[form], record: (now) => deps.record(now, form) });
  if (runs === null || runs === to) return recorded(s, place(to)) ?? { ok: true, in: to, how: 'recorded' };

  if (working) return cutsIt(`switching to ${NAMES[to]}`);
  const failed = recorded(s, place(to)) ?? (await restart(id, s, { from: place(runs), to: place(to) }, deps));
  return failed ?? { ok: true, in: to, how: 'restarted' };
}

/** One in Chat goes on in another of its folder's conversations. In a terminal that is the terminal's own (`/resume`). */
async function goOnIn(id: string, to: string, force: boolean, deps: RunInDeps): Promise<ConversationResult> {
  const session = deps.session(id);
  if (!session) return no(404, 'unknown session');
  if (session.runsIn !== 'chat' || !deps.canChat(session))
    return no(409, 'this session is in Terminal, not in Chat: pick the conversation there, with /resume');
  // Only one that was listed: an id is looked for among its own, never taken as it came.
  if (!deps.conversations(session).some((c) => c.id === to)) return no(404, 'this session has no such conversation');
  const had = deps.conversation(session);
  if (had === to) return { ok: true, id: to, how: 'same' };

  const refused = blocked(session, id, deps);
  const runs = await deps.running(id);
  const working = !refused && !force && runs !== null && (await deps.busy(id));
  const s = deps.session(id);
  if (!s) return no(404, 'unknown session');
  const why = refused ?? blocked(s, id, deps);
  if (why) return no(409, why);

  const place = (conversation: string, name: string): Place => ({
    name,
    record: (now) => deps.recordConversation(now, conversation),
    again: true,
  });
  const there = place(to, 'that conversation');
  if (runs === null) return recorded(s, there) ?? { ok: true, id: to, how: 'recorded' };
  if (working) return cutsIt('going on in another conversation');
  // With none before it there is none to go back to.
  const from = had === null ? there : place(had, 'the conversation it had');
  const failed = recorded(s, there) ?? (await restart(id, s, { from, to: there }, deps));
  return failed ?? { ok: true, id: to, how: 'restarted' };
}

const cutsIt = (what: string): Refused => ({
  ...no(
    409,
    `its agent is working, waits for your answer, or has something running in the background: ${what} now cuts that turn off and stops what it runs (the conversation stays)`,
  ),
  working: true,
});

/** Why it can't be switched, whichever way: nothing may be started for it, or its agent isn't Dirigent's to stop. */
function blocked(session: WorktreeSession, id: string, deps: RunInDeps): string | null {
  const why = deps.noStart(session, id);
  if (why) return why;
  if (deps.folderGone(session)) return folderGoneReason(sessionFolder(session) ?? '');
  // Dirigent can't stop that one, and two would write one conversation.
  if (deps.runningOutside(id)) return 'its agent is open in another terminal, outside Dirigent: close it there first';
  if (deps.restarting(id)) return 'its agent is being restarted right now: try again in a moment';
  return null;
}

/** Record where it runs from now on; what stopped that (nothing is written then), or null. */
function recorded(session: WorktreeSession, to: Place): Refused | null {
  try {
    return to.record(session) ? null : no(404, 'unknown session');
  } catch (err) {
    return no(502, `it couldn't be switched to ${to.name}, and stays as it was: ${wordsOf(err)}`);
  }
}

/** Its agent, which runs in `from`, stopped and started again in `to`, which is recorded; why not, or null once it runs there. */
async function restart(
  id: string,
  session: WorktreeSession,
  { from, to }: { from: Place; to: Place },
  deps: RunInDeps,
): Promise<Refused | null> {
  /** Back to the form it had, on its record and, where its agent was (or may have been) stopped, running: what became of that, in words. */
  const back = async (stopped: boolean): Promise<string> => {
    try {
      if (!from.record(session)) return 'the session was removed meanwhile';
    } catch (err) {
      if (stopped) await deps.markStopped(id);
      return `it couldn't be put back in ${from.name} either (${wordsOf(err)}), so its next start is in ${to.name}`;
    }
    if (!stopped) return `it stays in ${from.name}`;
    try {
      await deps.start(id);
      return `it stays in ${from.name}, where its agent runs`;
    } catch (err) {
      await deps.markStopped(id);
      return `it stays in ${from.name}, but its agent couldn't be started again there either: ${wordsOf(err)}`;
    }
  };

  let gone: boolean;
  try {
    gone = await deps.stop(id);
  } catch (err) {
    // It may have stopped all the same: started again then, and left as it is where it still runs.
    return no(502, `whether its agent stopped isn't known (${wordsOf(err)}); ${await back(true)}`);
  }
  if (!gone) return no(502, `its agent didn't stop; ${await back(false)}`);

  // Stopping takes seconds: removed or archived meanwhile, nothing is started for it, in neither form.
  const now = deps.session(id);
  if (!now) return no(404, 'the session was removed meanwhile');
  const why = deps.noStart(now, id);
  if (why) {
    await deps.markStopped(id);
    return no(409, `${await back(false)}: ${why}`);
  }

  try {
    if (to.again) to.record(now);
    await deps.start(id);
    return null;
  } catch (err) {
    return no(502, `its agent couldn't be started in ${to.name} (${wordsOf(err)}); ${await back(true)}`);
  }
}
