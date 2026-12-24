import type { RunsIn } from '../api-types.js';
import { agentOf } from '../agents/index.js';
import { folderGoneReason } from '../pty/start-refused.js';
import { sessionFolder } from '../sessions/session-folder.js';
import type { WorktreeSession } from '../sessions/session-types.js';
import type { RunsInWire } from './chat-wire.js';

/**
 * Switching a session between Terminal and Chat, on the same conversation. The policy is here; I/O is passed in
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

const NAMES: Record<RunsIn, string> = { chat: 'Chat', terminal: 'Terminal' };

const no = (status: Refused['status'], error: string): Refused => ({ ok: false, status, error });
const wordsOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export interface RunIn {
  (id: string, to: RunsIn, opts?: { force?: boolean }): Promise<RunInResult>;
  /** It is being switched right now: its agent is stopped and started by that. */
  switching: (id: string) => boolean;
}

/** One switch at a time per session: asked for the same form again meanwhile, that one's result. */
export function createRunIn(deps: RunInDeps): RunIn {
  const going = new Map<string, { to: RunsIn; result: Promise<RunInResult> }>();
  const runIn = (id: string, to: RunsIn, opts: { force?: boolean } = {}): Promise<RunInResult> => {
    const now = going.get(id);
    if (now?.to === to) return now.result;
    if (now) return Promise.resolve(no(409, `it is being switched to ${NAMES[now.to]} right now: try again in a moment`));
    const result = switchTo(id, to, opts.force === true, deps)
      .catch((err: unknown) => no(502, wordsOf(err)))
      .finally(() => going.delete(id));
    going.set(id, { to, result });
    return result;
  };
  return Object.assign(runIn, { switching: (id: string) => going.has(id) });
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
  if (runs === null || runs === to) return recorded(s, to, deps) ?? { ok: true, in: to, how: 'recorded' };

  if (working)
    return {
      ...no(
        409,
        `its agent is working, waits for your answer, or has something running in the background: switching to ${NAMES[to]} now cuts that turn off and stops what it runs (the conversation stays)`,
      ),
      working: true,
    };
  return recorded(s, to, deps) ?? restart(id, s, { from: runs, to }, deps);
}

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

/** Record the form it runs in from now on; what stopped that (nothing is written then), or null. */
function recorded(session: WorktreeSession, to: RunsIn, deps: RunInDeps): Refused | null {
  try {
    return deps.record(session, to) ? null : no(404, 'unknown session');
  } catch (err) {
    return no(502, `it couldn't be switched to ${NAMES[to]}, and stays as it was: ${wordsOf(err)}`);
  }
}

/** Its agent, which runs in `from`, stopped and started again in `to`, which is recorded. */
async function restart(
  id: string,
  session: WorktreeSession,
  { from, to }: { from: RunsIn; to: RunsIn },
  deps: RunInDeps,
): Promise<RunInResult> {
  /** Back to the form it had, on its record and, where its agent was (or may have been) stopped, running: what became of that, in words. */
  const back = async (stopped: boolean): Promise<string> => {
    try {
      if (!deps.record(session, from)) return 'the session was removed meanwhile';
    } catch (err) {
      if (stopped) await deps.markStopped(id);
      return `it couldn't be put back in ${NAMES[from]} either (${wordsOf(err)}), so its next start is in ${NAMES[to]}`;
    }
    if (!stopped) return `it stays in ${NAMES[from]}`;
    try {
      await deps.start(id);
      return `it stays in ${NAMES[from]}, where its agent runs`;
    } catch (err) {
      await deps.markStopped(id);
      return `it stays in ${NAMES[from]}, but its agent couldn't be started again there either: ${wordsOf(err)}`;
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
    await deps.start(id);
    return { ok: true, in: to, how: 'restarted' };
  } catch (err) {
    return no(502, `its agent couldn't be started in ${NAMES[to]} (${wordsOf(err)}); ${await back(true)}`);
  }
}
