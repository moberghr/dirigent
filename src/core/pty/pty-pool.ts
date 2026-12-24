import { WebSocket } from 'ws';
import type { AgentAdapter } from '../agents/types.js';
import { checkAnswerScreen, type AnswerOutcome, type AnswerSpec } from './answer-keys.js';
import { agentFor, agentOf, agentSettings, assistantAgent, sessionToolFor, trustAgentFolder } from '../agents/index.js';
import type { TypeRefusal } from './prompt-gate.js';
import { statusFromOutput, type PtyOutput } from './output-status.js';
import type { SessionAttention } from '../api-types.js';
import type {
  ChatAct,
  ChatActOutcome,
  ChatAnswer,
  ChatFrame,
  ChatOutcome,
  ChatQuery,
  ChatQueryOutcome,
  ChatSend,
  ChatSetting,
  ChatSettingOutcome,
  ChatState,
} from '../chat/chat-live.js';
import type { HostBeat } from './host-health.js';
import { PtyHostBusyError, type ChatUnsupported } from './pty-host-client.js';
import { noClaudeBecause, SETTING_UP } from '../archive/archiving.js';
import { folderGoneReason, StartRefusedError } from './start-refused.js';
import { sessionFolder, sessionFolderGone } from '../sessions/session-folder.js';
import { findSession, sessionIdFor } from '../sessions/web-state.js';
import { parentOf } from '../sessions/session-children.js';
import { bestEffort } from '../platform/best-effort.js';
import type { WorktreeSession } from '../sessions/history.js';
import { hostStartLockPath, STOPPED_FIRST, type SpawnSpec, type HostInfo, type PtyInfo } from './pty-host-protocol.js';
import { dbPtySessions } from './pty-sessions-file.js';
import { ensureFile, withFileLock } from '../platform/fs-safe.js';
import { pidNames } from '../platform/pid-names.js';
import { pidGone } from '../platform/process.js';
import { forgetPersistedSession } from './pty-sessions-file.js';
import { loadConfig } from '../platform/config.js';
import { applyEnvDelta, hasEnvDelta, type EnvDelta } from '../platform/env-delta.js';
import { ensureHost, findHost, PtyHostClient, findHostPatient, PtyHostVersionError } from './pty-host-client.js';
import { logSwallowed, swallow } from '../platform/best-effort.js';
import { ASSISTANT_ID, assistantLastPromptMs, assistantWentQuiet, prepareAssistantDir } from '../agents/assistant.js';
import { accountLoginId, accountOfLoginId, connectionLoginId, connectionOfLoginId } from './account-login-id.js';
import { connectionLoginSpec } from './connection-login.js';
import { accountLoginSpec } from './account-login.js';
import type { Grid } from './terminal-size.js';
import { streamSignalFrom } from './stream-status.js';

/**
 * `dirigent web`'s view of the Claude PTYs. The PTYs themselves live in the
 * PTY host (`dirigent pty-host`, see core/pty-host.ts), a separate long-lived
 * process — so restarting or rebuilding `dirigent web` never kills an agent,
 * and a real terminal (`dirigent attach`) can share the same session.
 *
 * This module resolves a dashboard session to a spawn spec, asks the host
 * to spawn it on first attach, and keeps a small cache of which sessions
 * have a live PTY for the synchronous badge path (`peekPty`).
 */

let workBin = process.argv[1] ?? '';
/** Whether this server may start the PTY host when none runs (not the dev server: see configurePtyPool). */
let mayStartHost = true;
let client: PtyHostClient | null = null;
/** How a session's agent runs in the host: in a terminal, or without one (a session in Chat). */
export type PtyForm = 'chat' | 'terminal';
const formOf = (p: Pick<PtyInfo, 'form'>): PtyForm => (p.form === 'chat' ? 'chat' : 'terminal');
/** The live PTYs, and how each one's agent runs. */
let live = new Map<string, PtyForm>();
/** The pids of those PTYs' processes (the Claudes the app runs). */
let livePids = new Set<number>();
/** Each live PTY's tool, last output and what it says about itself (for output-status.ts). */
let outputs = new Map<string, PtyOutput & { pid: number }>();
let refreshTimer: NodeJS.Timeout | null = null;
/** The heartbeat (host-health.ts): each list request is one. */
const beat: HostBeat = { known: false, lastOkAt: null, latencyMs: null, lastError: null, hostVersion: null };

/** How the host answered lately (for GET /api/pty-host/health). */
export function hostBeat(): HostBeat {
  return { ...beat };
}
const REFRESH_MS = 2000;

/** Called by `dirigent web` at startup with the resolved `dirigent` binary path,
 *  which is what the host is spawned from. */
export function configurePtyPool(opts: { workBin: string; startHost?: boolean }): void {
  workBin = opts.workBin;
  // The dev server (`dirigent web --dev`) uses the host that runs and never starts one: started
  // from a checkout's build, the long-lived host that owns every Claude would outlive it,
  // and the installed Dirigent would become a client of the checkout's code.
  mayStartHost = opts.startHost ?? true;
}

/** The `dirigent` binary path, for routes that launch `dirigent attach`. */
export function getWorkBin(): string {
  return workBin;
}

async function getClient(spawnIfMissing: boolean): Promise<PtyHostClient | null> {
  if (client) {
    // Cheap liveness re-check happens in refresh(); a dead host surfaces
    // as a failed call, which resets `client` below.
    return client;
  }
  const info = spawnIfMissing && mayStartHost ? await ensureHost(workBin) : await findHost();
  if (!info && spawnIfMissing && !mayStartHost)
    throw new Error(
      "No PTY host is running, and the dev server doesn't start one: start the installed Dirigent (its app or `dirigent web`) first.",
    );
  if (!info) return null;
  client = new PtyHostClient(info);
  startRefresh();
  return client;
}

/** Keep what the host lists as running, for what is read without asking it (`peekPty`, `ptyPids`, `outputStatus`, …). */
function keep(ptys: readonly PtyInfo[]): void {
  for (const p of ptys) keepEnd(p);
  const running = ptys.filter((p) => !p.exited);
  live = new Map(running.map((p) => [p.id, formOf(p)]));
  livePids = new Set(running.map((p) => p.pid));
  // Whether each is the Claude its process file names is asked at its first turn's end, and there someone waits.
  pidNames.ahead(livePids);
  // The signal is the host's data (another build's, maybe): shape-checked, what doesn't fit dropped (stream-status.ts).
  outputs = new Map(
    running.map((p) => {
      const signal = streamSignalFrom(p.signal);
      return [p.id, { tool: p.tool, lastOutputAt: p.lastOutputAt, startedAt: p.startedAt, pid: p.pid, ...(signal ? { signal } : {}) }];
    }),
  );
}

async function refresh(): Promise<void> {
  const t0 = Date.now();
  try {
    const c = await getClient(false);
    if (!c) {
      beat.known = false;
      beat.hostVersion = null; // gone: the next host says its own
      keep([]);
      return;
    }
    beat.known = true;
    const ptys = await c.list();
    beat.lastOkAt = Date.now();
    beat.latencyMs = beat.lastOkAt - t0;
    beat.lastError = null;
    // Asked once per host (the client keeps it): the release it runs, to say when it's older than this work.
    beat.hostVersion = await c.workVersion();
    keep(ptys);
  } catch (err) {
    // Host went away (or was restarted on a new port) — rediscover next tick.
    // A busy host is still a host (it is there, just not answering).
    beat.known = beat.known || err instanceof PtyHostBusyError;
    beat.lastError = (err as Error).message;
    client = null;
    beat.hostVersion = null;
    keep([]);
  }
}

function startRefresh(): void {
  if (refreshTimer) return;
  refreshTimer = setInterval(() => void refresh(), REFRESH_MS);
  refreshTimer.unref?.();
}

/** Connect to an already-running host at `dirigent web` startup so badges for
 *  PTYs that survived a web restart show immediately. Never spawns. */
/** Re-read the host's PTY list now (the periodic refresh can be seconds old,
 *  or not have run at all right after `dirigent web` started). */
export async function syncPtyPool(): Promise<void> {
  await refresh();
}

export async function initPtyPool(): Promise<void> {
  await refresh().catch(() => {});
  startRefresh();
}

/**
 * After a reboot (or a host crash) nothing is running but
 * `pty-sessions.json` still lists the sessions that were live. Starting the
 * host restores them; do that when there's something to restore, so
 * reopening `dirigent web` picks up where you left off. Returns how many
 * sessions the host will bring back (0 = nothing to do).
 */
export async function resumePersistedSessions(): Promise<number> {
  let count: number;
  try {
    count = Object.keys(dbPtySessions.read()).length;
  } catch {
    return 0;
  }
  if (count === 0) return 0;
  if (await findHost().catch(() => true)) return 0; // already running
  await getClient(true);
  await refresh();
  return count;
}

/**
 * Where Claude runs for a session — the same directory `dirigent tree` launches
 * in: the worktree for a single repo, the group root (parent of the
 * sub-repos) for a group.
 */
export { ASSISTANT_ID };

/**
 * The assistant runs config `assistantAgent` (Claude Code by default), in its folder written for that agent. Started
 * after its conversation went quiet (assistant.ts `FRESH_AFTER_MS`): a new one (`fresh`), not `--continue`.
 */
export function assistantSpec(now = Date.now()): {
  cwd: string;
  tool: ReturnType<AgentAdapter['launch']['tool']>;
  agentEnv?: EnvDelta;
  fresh?: boolean;
} {
  const settings = agentSettings();
  const agent = assistantAgent(settings);
  // Work's own session, not any session's: the configured default account (`launch.env(null)`).
  const agentEnv = agent.launch.env?.(null);
  return {
    cwd: prepareAssistantDir(agent),
    tool: sessionToolFor(agent.launch.tool(settings), { write: mayStartHost, env: applyEnvDelta(process.env, agentEnv) }),
    ...(hasEnvDelta(agentEnv) ? { agentEnv } : {}),
    // Nothing runs when it is spawned: only when you last asked it something counts.
    ...(assistantWentQuiet(assistantLastPromptMs(), null, now) ? { fresh: true } : {}),
  };
}

/**
 * The pane opened: a running assistant whose conversation went quiet is stopped, so the terminal's next attach starts
 * it with a new one (`assistantSpec`'s `fresh`). Kept mounted, the pane stays attached while hidden, so it never
 * idle-sleeps and would otherwise carry one conversation on for as long as the dashboard is open. True when it stopped it.
 */
export async function freshenAssistant(now = Date.now()): Promise<boolean> {
  if (!peekPty(ASSISTANT_ID)) return false;
  if (!assistantWentQuiet(assistantLastPromptMs(), ptyLastOutputMs(ASSISTANT_ID), now)) return false;
  await disposePty(ASSISTANT_ID);
  return true;
}

/** The scratch folders of the session that started this one (session-children.ts), that exist and are safe to name; none for one nobody started. */
export function coordinatorFolders(session: WorktreeSession): string[] {
  return (
    bestEffort(
      `coordinator folders of ${session.target}:${session.branch}`,
      () => {
        const link = parentOf(sessionIdFor(session));
        const parent = link ? findSession(link.parentId) : null;
        return parent ? (agentFor(loadConfig(), parent).tempFolders?.(parent) ?? []) : [];
      },
      [],
    ) ?? []
  );
}

export function spawnSpecFor(session: WorktreeSession): SpawnSpec | null {
  const folder = sessionFolder(session);
  if (!folder) return null;
  const config = loadConfig();
  const agent = agentFor(config, session);
  const launch = agent.launch;
  const chat = session.runsIn === 'chat' ? agent.chat : undefined;
  // In Chat, where the conversation its page shows is kept (a group's may be one of its repos): only from there is it
  // resumed. In the Terminal so for the one it had in Chat, which `--continue` passes over (`claudeResumeLaunch`).
  const shown = chat || session.conversation?.chat ? agent.chat?.conversation(session) : null;
  const cwd = (shown && (chat || shown.id === session.conversation?.id) && shown.cwd) || folder;
  // Its folder trusted on its account before it starts there (a worktree work made, a repo you added): no "do you trust
  // this folder?" stop for a folder of work's own (claude/folder-trust.ts).
  trustAgentFolder(agent, session, cwd);
  // The session's account: its agent's folder env, applied by the host over whatever environment it starts with.
  const agentEnv = launch.env?.(session);
  // Its hooks in the spec itself (`--settings`, agents/session-hooks.ts), so a PTY host from before this build — it
  // outlives updates — starts it with them too; a current host replaces the flag with its own, never twice. The dev
  // server names the file the installed Dirigent wrote, never its own build (`write: false`).
  // A child session reads and writes its coordinator's scratch folders as its own (the task files are there, and what
  // they hand each other): otherwise every read there stops at "read outside the working directories?", which its
  // coordinator may not answer (reported: a child of grunnur's main session sat at that question).
  const shared = coordinatorFolders(session);
  // Trusted too, as its own folder is (reported: children sat at Claude Code's "Adding a new directory: … Is this a
  // directory you trust?", default "No, exit", from 2.1.33x on; measured: a folder trusted on the account skips it). Each
  // is its coordinator's own scratch folder under a root only you can write to or read (`sessionTempFolders`).
  for (const folder of shared) trustAgentFolder(agent, session, folder);
  // (`env`: this process's with the session's account applied — the host decides again with the one it really starts.)
  const base = sessionToolFor(launch.tool(config), { write: mayStartHost, env: applyEnvDelta(process.env, agentEnv) });
  const tool = shared.length && launch.withFolders ? launch.withFolders(base, shared) : base;
  return {
    cwd,
    tool,
    port: session.port,
    ...(hasEnvDelta(agentEnv) ? { agentEnv } : {}),
    ...(session.conversation ? { conversation: session.conversation } : {}),
    ...(chat ? { form: 'chat' as const } : {}),
  };
}

/** The session is in Chat: its agent runs without a terminal (one that can: any other stays in its terminal). */
export const inChat = (session: WorktreeSession | null): boolean => session?.runsIn === 'chat' && !!agentFor(loadConfig(), session).chat;

/** A terminal asked for a session in Chat: none is started, nor attached to. */
export const IN_CHAT =
  'this session runs in Chat, without a terminal: switch it to Terminal (in its first tab, or with `dirigent attach --terminal`)';

/** Why a session in Chat can't start in this PTY host (it is from before Chat, and would start a terminal). */
export const OLD_HOST_CHAT =
  'this PTY host is from before Chat: restart it (`dirigent pty-host --restart`; sessions carry on), or use this session in Terminal';

/** What an older host can't do for a session in Chat it runs: everything else goes on. */
export const OLD_HOST_CHAT_ASK =
  'this PTY host is from before this part of Chat: restart it (`dirigent pty-host --restart`; sessions carry on). The rest of Chat goes on working until then';

/** Its agent runs the other way than its session says (a switch that didn't stop it, a host from before Chat). */
export const OTHER_FORM: Record<PtyForm, string> = {
  chat: 'its agent still runs in Chat, without a terminal: stop it (`dirigent stop`), then open the session again',
  terminal: 'its agent still runs in its terminal: stop it (`dirigent stop`), and it starts in Chat with your next message',
};

/**
 * Ensure the session's agent runs in the host (spawning it if needed) and return where it is reached there: the
 * WebSocket URL to attach a terminal to, or for a session in Chat the one it is followed at (`chatUrl`). Null for an
 * unknown session.
 *
 * `terminal`: a terminal is what is wanted (a Terminal tab, the relay), so a session in Chat is refused. Without it, a
 * caller that only wants the agent to run (a message, a note, Start) gets it in the form the session has.
 *
 * `initialPrompt`: in Chat it throws where the agent was there already and wasn't told it (`NOT_ITS_FIRST`).
 */
export async function ensurePty(
  sessionId: string,
  extra: { initialPrompt?: string; pasteImages?: string[]; grid?: Grid; attachOnly?: boolean; terminal?: boolean } = {},
): Promise<string | null> {
  // An account's login terminal (the Accounts page) is no session: the agent's own CLI on that account (account-login.ts).
  const loginFor = accountOfLoginId(sessionId);
  // A connection's login terminal (Jira's Sign in) is started by `startConnectionLogin` alone — your click. Here it is
  // only attached to: a terminal connecting or reconnecting must never run a sign-in again. Once it ended that is
  // final, so the terminal view stops trying.
  if (connectionOfLoginId(sessionId) !== null) {
    try {
      return await attachToRunning(sessionId);
    } catch (err) {
      throw (err as Error).message === NOT_RUNNING ? new StartRefusedError(LOGIN_ENDED) : err;
    }
  }
  const stopsBefore = stops.get(sessionId);
  // One being stopped now is waited for: the host forgets it at once, while its process takes seconds to end, and would
  // start a second agent on the same conversation. Before the session is read: it may be archived by then, or switched.
  while (ending.has(sessionId)) await ending.get(sessionId);
  // The dashboard assistant (Ctrl+K) is not a worktree: it runs in its own
  // folder, which is (re)written first (assistant.ts).
  const notASession = sessionId === ASSISTANT_ID || loginFor !== null;
  const session = notASession ? null : findSession(sessionId);
  // Not for a session being archived, or archived: its Claude was stopped on
  // purpose (a Terminal tab still open on it reconnects and would start it).
  const refused = notASession ? null : noClaudeBecause(session, sessionId);
  if (refused && refused !== SETTING_UP) throw new Error(refused);
  const form = inChat(session) ? 'chat' : undefined;
  // Final, so the tab stops trying: it stays so until the session is switched.
  if (form && extra.terminal) throw new StartRefusedError(IN_CHAT);
  // While its setup script runs, an agent that already runs (a repo added to it, a setup run again) is still
  // attached to, as a terminal reconnecting is; none is ever started (refused when none runs).
  if (refused) {
    const url = await attachToRunning(sessionId, form).catch(() => null);
    if (url) return url;
    throw new Error(refused);
  }
  const base =
    loginFor !== null
      ? accountLoginSpec(loginFor, agentFor(loadConfig()).accounts)
      : sessionId === ASSISTANT_ID
        ? assistantSpec()
        : session
          ? spawnSpecFor(session)
          : null;
  if (!base) return null;
  // A terminal reconnecting with its screen kept (`attachOnly`, resume.ts) attaches to what runs and starts nothing,
  // neither a host nor an agent: one stopped on purpose (`dirigent pty-host --stop`, a session that ended) stays stopped,
  // and the tab says the connection closed, as before.
  if (extra.attachOnly) return attachToRunning(sessionId, form);
  // Its folder removed outside work (by hand, `git worktree remove`) or on a drive that isn't there: the host would
  // refuse it ("cwd does not exist", reported), and so would every try after — said plainly, and final (start-refused.ts).
  if (session && sessionFolderGone(session)) throw new StartRefusedError(folderGoneReason(base.cwd));
  // Before a host is even started for it. One that runs already is only reached: nothing starts.
  if (session && form && live.get(sessionId) !== 'chat') await checkChatStart(session, base.cwd);
  // The first prompt only applies to a fresh spawn (the host ignores the
  // spec when the session's PTY is already running), and so does the grid: the Terminal tab's that starts it
  // (terminal-size.ts), so its agent doesn't start at another size and paint again a moment later. None (a start
  // with no tab): the host takes the last grid a client used.
  const spec = {
    ...base,
    ...(extra.initialPrompt ? { initialPrompt: extra.initialPrompt } : {}),
    ...(extra.initialPrompt && extra.pasteImages?.length ? { pasteImages: extra.pasteImages } : {}),
    ...(extra.grid ? { cols: extra.grid.cols, rows: extra.grid.rows } : {}),
  };

  let c = await getClient(true);
  if (!c) return null;
  // A host from before accounts would start it on its own environment — another account than the session's.
  if (setsEnv(spec.agentEnv) && !(await hostTakesAgentEnv(c)) && !(await runsIn(c, sessionId))) throw new Error(OLD_HOST_ACCOUNTS);
  // Archived, removed, switched or moved to another account while all this was asked, which stops nothing where nothing runs
  // yet (a host takes seconds to start, and waits for the agent before this one to be gone).
  const outdated = (): boolean => {
    if (!session) return false;
    const now = findSession(sessionId);
    const why = noClaudeBecause(now, sessionId);
    return !now || (why !== null && why !== SETTING_UP) || inChat(now) !== !!form || now.account !== session.account;
  };
  /** When the host was asked first: a call whose answer was lost may have started it. */
  let asked = 0;
  const start = async (host: PtyHostClient): Promise<PtyInfo | 'overtaken' | 'stopped'> => {
    if (form) await checkHostChats(host);
    if (outdated()) return 'overtaken';
    // Stopped since it was asked for. The host knows only a start that waits there, and this one waited here.
    if (stops.get(sessionId) !== stopsBefore) return 'stopped';
    if (ending.has(sessionId)) return 'overtaken';
    asked ||= Date.now();
    return host.spawn(sessionId, spec).catch((err: Error) => {
      if (err.message === STOPPED_FIRST) return 'stopped';
      throw err;
    });
  };
  let info: PtyInfo | 'overtaken' | 'stopped';
  try {
    info = await start(c);
  } catch (err) {
    // Stale client (host restarted on a new port) — retry once, fresh, and ask the new host what it knows.
    client = null;
    c = await getClient(true);
    if (!c) throw err;
    info = await start(c);
  }
  // Stopped, and that was all: it stays so.
  if (info === 'stopped' && !outdated()) throw new StartRefusedError(STOPPED_FIRST);
  // From the start again, as what the session is once that is done.
  if (typeof info === 'string') return ensurePty(sessionId, extra);
  if (outdated()) {
    await disposePty(sessionId, { again: true });
    return ensurePty(sessionId, extra);
  }
  // Another start's, from before a switch, which that one is stopping now.
  if (formOf(info) !== (form ?? 'terminal') && ending.has(sessionId)) return ensurePty(sessionId, extra);
  const url = reach(c, info, sessionId, form);
  // The host had one already, which the pool didn't count as running (it is being restarted in place, or was just now), and
  // dropped the prompt. Without a terminal nobody sees that, so it is said, and who asked still has it.
  const foundOne = info.restored || Date.parse(info.startedAt) < asked;
  if (form && extra.initialPrompt && foundOne) throw new Error(NOT_ITS_FIRST);
  return url;
}

/** Why a session in Chat wasn't started with a first prompt: its agent was there already, and wasn't told it. */
export const NOT_ITS_FIRST = 'its agent was just being started or restarted, and was not told this';

/** Where a running agent is reached: it runs in the form asked for, or it is refused, never taken for what it isn't. */
function reach(c: PtyHostClient, info: PtyInfo, sessionId: string, form: 'chat' | undefined): string {
  const runs = formOf(info);
  live.set(sessionId, runs);
  if (runs !== (form ?? 'terminal')) throw new StartRefusedError(OTHER_FORM[runs]);
  return form ? c.chatUrl(sessionId) : c.attachUrl(sessionId);
}

/** Refuses to start a session in Chat where its agent can't be run that way, with what to do about it. */
async function checkChatStart(session: WorktreeSession, cwd: string): Promise<void> {
  const { name, chat } = agentFor(loadConfig(), session);
  const can = await chat!.available();
  if (!can.ok) throw new StartRefusedError(`${can.why ?? `${name} can't run in Chat`}. Update ${name}, or use this session in Terminal`);
  // `spawnSpecFor` wrote the trust, and a write that fails is only logged there: in a terminal the agent asks you then,
  // without one it asks nobody.
  if (!chat!.trusted(session, cwd))
    throw new StartRefusedError(
      `${name} doesn't trust this session's folder yet (${cwd}), and in Chat it can't ask you: open this session in Terminal, answer its question there, then switch it to Chat`,
    );
}

/**
 * Why a session couldn't run in Chat if it were switched to it now (its agent, that agent's version, its folder's trust,
 * the PTY host that runs), or null. Asked before a switch stops anything. It writes the folder's trust, as a start does;
 * it starts neither a host nor an agent.
 */
export async function chatStartRefusal(session: WorktreeSession): Promise<string | null> {
  const switched: WorktreeSession = { ...session, runsIn: 'chat' };
  const { name, chat } = agentFor(loadConfig(), session);
  if (!chat) return `${name} can't run without a terminal`;
  const spec = spawnSpecFor(switched);
  if (!spec) return 'the session has no folder';
  try {
    await checkChatStart(switched, spec.cwd);
    const c = await getClient(false);
    if (c) await checkHostChats(c);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Refuses a host that would start a terminal for a session in Chat (one from before it). One that can't be asked isn't assumed to know. */
async function checkHostChats(c: PtyHostClient): Promise<void> {
  const features = await c.features();
  if (!features) throw new PtyHostBusyError();
  if (!features.includes('chat')) throw new StartRefusedError(OLD_HOST_CHAT);
}

/** Where an agent that runs now is reached (`reach`); throws NOT_RUNNING when none does. Never starts anything. */
async function attachToRunning(sessionId: string, form?: 'chat'): Promise<string> {
  const look = async (): Promise<{ c: PtyHostClient; info: PtyInfo | null } | null> => {
    const c = await getClient(false);
    return c ? { c, info: await c.get(sessionId) } : null;
  };
  let found = await look();
  if (found && !found.info) {
    // Not there, or a client of a host that was replaced since (another port, its calls fail): asked once more, fresh.
    client = null;
    found = await look();
  }
  if (!found?.info || found.info.exited) throw new Error(NOT_RUNNING);
  return reach(found.c, found.info, sessionId, form);
}

/** What a reconnect is told when its terminal no longer runs (nothing is started for it). */
export const NOT_RUNNING = 'its terminal is not running';

/**
 * Where a dashboard page connects a terminal straight to the PTY host (with a one-time ticket for its origin), once
 * `ensurePty` has it running. Null when the host can't give one (from before tickets): the page goes through work
 * web's relay as before.
 */
export async function terminalTicketUrl(sessionId: string, origin: string): Promise<string | null> {
  const c = await getClient(false);
  return c ? c.ticketUrl(sessionId, origin).catch(() => null) : null;
}

/** Start an account's login terminal in the PTY host (or find it running); its id, for the terminal WebSocket. */
export async function startAccountLogin(name: string): Promise<string> {
  const id = accountLoginId(name);
  if (!(await ensurePty(id))) throw new Error('the PTY host could not be started');
  return id;
}

/** What a terminal connecting to a connection's login is told once its command has ended (final: nothing starts it again). */
export const LOGIN_ENDED = 'the sign-in ended';

/** Why a connection's login terminal can't be opened in this PTY host (it is from before login terminals). */
export const OLD_HOST_LOGINS =
  'this PTY host is from before sign-in terminals: restart it (`dirigent pty-host --restart`) to sign in here, or run the command yourself';

/**
 * Start a connection's login terminal (Jira's Sign in) in the PTY host; its id. The ONLY place that builds its spec
 * and spawns it (connection-login.ts) — `ensurePty` only attaches. Refused in a host without the `loginIds` feature:
 * that one would write it to its restore list and start the sign-in again at its next start.
 */
export async function startConnectionLogin(connection: string): Promise<string> {
  const id = connectionLoginId(connection);
  const spec = connectionLoginSpec(connection);
  let c = await getClient(true);
  if (!c) throw new Error('the PTY host could not be started');
  if (!(await hostKnowsLogins(c))) throw new Error(OLD_HOST_LOGINS);
  try {
    await c.spawn(id, spec);
  } catch (err) {
    // Its panel was closed before it ran.
    if ((err as Error).message === STOPPED_FIRST) throw err;
    // Stale client (host restarted on a new port) — retry once, fresh, and ask the new host what it knows.
    client = null;
    c = await getClient(true);
    if (!c) throw err;
    if (!(await hostKnowsLogins(c))) throw new Error(OLD_HOST_LOGINS, { cause: err });
    await c.spawn(id, spec);
  }
  live.set(id, 'terminal');
  return id;
}

/** Stop a connection's login terminal (nothing when none runs). */
export async function stopConnectionLogin(connection: string): Promise<void> {
  await disposePty(connectionLoginId(connection));
}

/** Whether a connection's login terminal runs now (never starts a host). */
export async function connectionLoginRuns(connection: string): Promise<boolean> {
  const c = await getClient(false);
  if (!c) return false;
  const info = await c.get(connectionLoginId(connection)).catch(() => null);
  return !!info && !info.exited;
}

/** Stop an account's login terminal (nothing when none runs). */
export async function stopAccountLogin(name: string): Promise<void> {
  await disposePty(accountLoginId(name));
}

/** Side-effect-free check: does an active (non-exited) PTY exist for this
 *  session? Served from the refresh cache — used by session-meta for the
 *  "running/idle" badge, which must stay synchronous. */
/** Every PTY in the host, fresh (never starts a host; [] without one). */
export async function listHostPtys(): Promise<PtyInfo[]> {
  const c = await getClient(false);
  return c ? c.list() : [];
}

/** Pids of the Claudes running in the PTY host (from the refresh cache), those it is stopping included until they are gone. */
export function ptyPids(): ReadonlySet<number> {
  return endingPids.size ? new Set([...livePids, ...endingPids]) : livePids;
}

/** The live terminals with when each started and last printed (from the refresh cache), for startup-question.ts. */
export function ptyTerminals(): Array<{ id: string; startedAt: string; lastOutputAt?: string }> {
  return [...outputs].map(([id, o]) => ({ id, startedAt: o.startedAt, ...(o.lastOutputAt ? { lastOutputAt: o.lastOutputAt } : {}) }));
}

/** A status from its terminal output, for a session whose tool has no hooks (output-status.ts); null for Claude or no PTY. */
export function outputStatus(sessionId: string, now = Date.now()): SessionAttention | null {
  const o = outputs.get(sessionId);
  return o ? statusFromOutput(o, now) : null;
}

/** When a session's terminal last printed (ms, from the refresh cache); null with no PTY or a host that doesn't say. */
export function ptyLastOutputMs(sessionId: string): number | null {
  const at = outputs.get(sessionId)?.lastOutputAt;
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** Its agent's process id in the host (from the refresh cache); null with no PTY. */
export function ptyPid(sessionId: string): number | null {
  return outputs.get(sessionId)?.pid ?? null;
}

/** When that process started (ms, from the refresh cache; 0: none runs, or an unreadable time). */
export function ptyStartedMs(sessionId: string): number {
  return Date.parse(outputs.get(sessionId)?.startedAt ?? '') || 0;
}

export function peekPty(sessionId: string): boolean {
  return live.has(sessionId);
}

/** How the session's agent runs in the host now (from the refresh cache, as `peekPty`), whatever its session says; null: none does. */
export function ptyForm(sessionId: string): PtyForm | null {
  return live.get(sessionId) ?? null;
}

/** What a session in Chat said of what it was told (chat-live.ts), or `old-host`: a PTY host from before that part of Chat, which did nothing. */
export type ChatTold<T extends ChatSaid = ChatOutcome> = T | { ok: false; why: 'old-host' };
type ChatSaid = { ok: true } | { ok: false };

/** Ask the host something of a session in Chat. Never starts anything (`gone`); a call that fails throws, since it may have arrived. */
async function askChat<T extends ChatSaid>(ask: (c: PtyHostClient) => Promise<T | ChatUnsupported>): Promise<ChatTold<T | ChatOutcome>> {
  const c = await getClient(false);
  if (!c) return { ok: false, why: 'gone' };
  const r = await ask(c);
  return 'why' in r && r.why === 'unsupported' ? { ok: false, why: 'old-host' } : (r as T);
}

/**
 * Send a message to a session in Chat. `gone`: its agent doesn't run (`ensurePty` starts it). `busy`: it is being restarted,
 * is halted or is just ending, and `ensurePty` would start nothing and drop the message: send it again in a moment.
 */
export const sendToChat = (sessionId: string, message: ChatSend): Promise<ChatTold> => askChat((c) => c.message(sessionId, message));

/** Answer something it asks, by the ask's own id. */
export const answerChat = (sessionId: string, answer: ChatAnswer): Promise<ChatTold> => askChat((c) => c.answerChat(sessionId, answer));

/** End its turn. Ok too when none runs any more. */
export const interruptChat = (sessionId: string): Promise<ChatTold> => askChat((c) => c.interrupt(sessionId));

/** Change its model, its permission mode or its effort while it runs. */
export const setChat = (sessionId: string, setting: ChatSetting): Promise<ChatTold<ChatSettingOutcome>> =>
  askChat<ChatSettingOutcome>((c) => c.setChat(sessionId, setting));

/** Ask it one of the things a page may (`ChatQuery`). */
export const queryChat = <Q extends ChatQuery>(sessionId: string, query: Q): Promise<ChatTold<ChatQueryOutcome<Q>>> =>
  askChat<ChatQueryOutcome<Q>>((c) => c.askChat(sessionId, query)) as Promise<ChatTold<ChatQueryOutcome<Q>>>;

/** Have it do one of the things a page may (`ChatAct`): a click of yours, never anything else's. */
export const actInChat = (sessionId: string, act: ChatAct): Promise<ChatTold<ChatActOutcome>> =>
  askChat<ChatActOutcome>((c) => c.actInChat(sessionId, act));

/** Where work itself follows a session in Chat (`ChatFrame`s), with the host's token: never handed to a page. Null: no host runs. */
export async function chatUrl(sessionId: string): Promise<string | null> {
  const c = await getClient(false);
  return c ? c.chatUrl(sessionId) : null;
}

/** How long the host is given to say what a session in Chat does: it is on this machine, and says it at once. */
const CHAT_STATE_MS = 2000;
/** How long an agent just started in Chat is given to take messages, or to end. Measured: 0.5 s. A slower one counts as started. */
const CHAT_UP_MS = 5000;
/** How long an interrupted turn is given to end. Claude Code takes 20 ms; a tool it has to stop first takes longer. */
const CHAT_REST_MS = 10_000;

/**
 * Follow a session in Chat until it is in a state `wanted` takes: that state. Null: not within `ms`, or it can't be
 * followed. Undefined: the host ended the connection first, so no agent of it is in Chat, or comes. Never starts anything.
 */
async function chatState(sessionId: string, wanted: (state: ChatState) => boolean, ms: number): Promise<ChatState | null | undefined> {
  const url = await chatUrl(sessionId);
  if (!url) return null;
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    const done = (state: ChatState | null | undefined) => {
      clearTimeout(timer);
      ws.terminate();
      resolve(state);
    };
    const timer = setTimeout(() => done(null), ms);
    ws.on('message', (data) => {
      let frame: ChatFrame;
      try {
        frame = JSON.parse(String(data)) as ChatFrame;
      } catch {
        return done(null); // no host of ours says that
      }
      if (frame.type === 'state' && wanted(frame.state)) done(frame.state);
    });
    ws.on('error', () => done(null));
    ws.on('close', () => done(undefined));
  });
}

/**
 * The agent of a session in Chat is in a turn, or about to be: a message it was just sent counts, also while it still
 * starts; or it waits for your answer, which a background agent of it does with its turn over. The host knows at once
 * what its hooks tell only a moment later. False too when that can't be known.
 */
export async function chatAtWork(sessionId: string): Promise<boolean> {
  if (live.get(sessionId) !== 'chat') return false;
  const state = await chatState(sessionId, () => true, CHAT_STATE_MS);
  return !!state && (state.work === 'starting' || state.work === 'working' || state.asks.length > 0);
}

/**
 * Wait until a session in Chat whose turn was just stopped is at rest: no turn, no message about to start one, nothing it
 * asks. False: not within a few seconds (a message that waited goes on), it ended, or that can't be known.
 */
export const chatAtRest = async (sessionId: string): Promise<boolean> =>
  !!(await chatState(sessionId, (s) => s.work === 'idle' && !s.asks.length, CHAT_REST_MS));

/**
 * Wait until the agent just started for a session in Chat takes messages. Throws, with why, when it ended instead: without
 * a terminal nobody saw it say so. Nothing to wait for in a terminal.
 *
 * One that was stopped gives no reason, and may be the old one of a restart in place, whose next one is told of here too:
 * it is the outcome only once the host ends the connection, as it does when none comes.
 */
export async function chatIsUp(sessionId: string): Promise<void> {
  if (live.get(sessionId) !== 'chat') return;
  let stopped = false;
  const outcome = (s: ChatState): boolean => {
    stopped = s.work === 'ended' && !s.reason;
    return s.work !== 'starting' && !stopped;
  };
  const state = await chatState(sessionId, outcome, CHAT_UP_MS);
  const { name } = agentOf(findSession(sessionId));
  if (state?.work === 'ended') throw new Error(`${name} ended as soon as it was started: ${state.reason}`);
  if (state === undefined && stopped) throw new Error(`${name} was stopped as it started`);
}

/** Why the last agent in Chat of each session ended, by its process; gone once another runs. */
const chatEnds = new Map<string, { pid: number; why: Promise<string | null> }>();

/** Ask why an agent in Chat ended, once, while the host still knows: it forgets one that ended after a few seconds. */
function keepEnd(p: PtyInfo): void {
  if (!p.exited) chatEnds.delete(p.id);
  else if (formOf(p) === 'chat' && chatEnds.get(p.id)?.pid !== p.pid) {
    const ended = chatState(p.id, (s) => s.work === 'ended', CHAT_STATE_MS);
    chatEnds.set(p.id, {
      pid: p.pid,
      why: ended.then(
        (s) => s?.reason ?? null,
        () => null,
      ),
    });
  }
}

/** Why the agent of a session in Chat ended by itself, until one runs again; null: it didn't, or nobody knows any more. */
export const chatEndReason = async (sessionId: string): Promise<string | null> => (await chatEnds.get(sessionId)?.why) ?? null;

/** Where a dashboard page follows it: straight at the host, with a one-time ticket for its origin. Null when the host can't give one. */
export async function chatTicketUrl(sessionId: string, origin: string): Promise<string | null> {
  const c = await getClient(false);
  return c ? c.chatTicketUrl(sessionId, origin).catch(() => null) : null;
}

/** A session's live PTY screen as text; null when there is none — in Chat there never is (never spawns). */
export async function readPtyScreen(sessionId: string): Promise<string | null> {
  if (live.get(sessionId) !== 'terminal') return null;
  const c = await getClient(false);
  return c ? c.screen(sessionId) : null;
}

/** Write to a session's live PTY. False when there is none (never spawns). */
export async function writeToPty(sessionId: string, data: string): Promise<boolean> {
  if (!live.has(sessionId)) return false;
  const c = await getClient(false);
  return c ? c.write(sessionId, data) : false;
}

/** Why Dirigent didn't type into a session's prompt (prompt-gate.ts), or `old-host`: a PTY host from before that check
 *  that can't rule out your typing (someone attached, or a prompt not provably empty). */
export type TypeInRefusal = TypeRefusal | 'old-host';
export type TypeInResult = { typed: true } | { typed: false; why: TypeInRefusal };

/**
 * Type `text` into a session's agent's prompt and submit it — never over a draft of yours or while you type: the PTY host
 * checks and types in one step (prompt-gate.ts). Never spawns.
 *
 * A host from before that (it outlives updates): typed only when no terminal is attached to it (nobody can be typing)
 * and its agent reads its prompt on the plain screen as empty — a dim placeholder can't be told from a draft there, so
 * it counts as one. Otherwise `old-host`: held, as for a draft, until `dirigent pty-host --restart`.
 */
export async function typeInPty(sessionId: string, text: string): Promise<TypeInResult> {
  if (!live.has(sessionId)) return { typed: false, why: 'gone' };
  const c = await getClient(false);
  if (!c) return { typed: false, why: 'gone' };
  const r = await c.typeIn(sessionId, text);
  if (r.typed || r.why !== 'unsupported') return r as TypeInResult;
  const agent = agentOf(findSession(sessionId));
  const info = await c.get(sessionId);
  if (!info || info.exited) return { typed: false, why: 'gone' };
  const screen = info.clients === 0 && agent.input.promptState ? await c.screen(sessionId) : null;
  const lines = screen?.split('\n') ?? [];
  if (screen === null || agent.input.promptState?.({ rows: lines, bright: lines, cursor: null }) !== 'empty')
    return { typed: false, why: 'old-host' };
  return (await agent.input.submit((d) => c.write(sessionId, d), text)) ? { typed: true } : { typed: false, why: 'gone' };
}

/**
 * Answer a session's permission prompt or question menu (answer-keys.ts): in the PTY host, the screen checked and the
 * keys typed as one step behind its prompt gate; for one in Chat the spec's `decision` goes to the ask it holds. A host
 * from before that: only with no terminal attached to it (nobody can be typing there), checked on its screen then typed;
 * else `old-host`.
 */
export async function answerInPty(sessionId: string, spec: AnswerSpec): Promise<AnswerOutcome> {
  if (!live.has(sessionId)) return { answered: false, why: 'gone' };
  const c = await getClient(false);
  if (!c) return { answered: false, why: 'gone' };
  const r = await c.answer(sessionId, spec);
  if (r.answered || r.why !== 'unsupported') return r as AnswerOutcome;
  const info = await c.get(sessionId);
  if (!info || info.exited) return { answered: false, why: 'gone' };
  if (info.clients !== 0) return { answered: false, why: 'old-host' };
  const screen = await c.screen(sessionId);
  if (screen === null) return { answered: false, why: 'gone' };
  const check = checkAnswerScreen(agentOf(findSession(sessionId)).input, screen, spec);
  if (!check.answered) return check;
  for (const [i, k] of spec.keys.entries()) {
    if (i && spec.gapMs) await new Promise((res) => setTimeout(res, spec.gapMs));
    if (!(await c.write(sessionId, k))) return { answered: false, why: 'gone' };
  }
  return { answered: true };
}

/**
 * Restart a session's agent in the host, resuming its conversation, its terminals
 * kept attached (agent-restart.ts). A host from before that call: stopped and
 * started again (an open Terminal tab then offers Enter, as after a stop).
 */
export async function restartPty(sessionId: string): Promise<string | void> {
  let c = await getClient(false);
  if (!c) throw new Error('the PTY host is not running');
  const pid = ptyPid(sessionId);
  let how: Awaited<ReturnType<PtyHostClient['restart']>>;
  try {
    how = await c.restart(sessionId);
  } catch (err) {
    ownUntilGone(pid);
    // A stale client (the host restarted on a new port before the refresh noticed): once more, fresh.
    client = null;
    c = await getClient(false);
    if (!c) throw err;
    how = await c.restart(sessionId);
  }
  if (how === 'not-running') throw new Error('its agent is not running in the PTY host');
  if (how === 'unsupported') {
    await disposePty(sessionId, { again: true });
    if (!(await ensurePty(sessionId))) throw new Error('its agent could not be started again');
    return OLD_HOST_RESTART;
  }
}

/**
 * Stop a session's agent and keep its session in the host (entry, restore record, attached terminals) until `resumePty`:
 * a switch of account moves its conversation files in between. `stopped`: a host from before the call stopped it the old
 * way (its terminals were told it ended; `resumePtyOnAccount` then starts it fresh); `gone`: nothing was running.
 */
export async function haltPty(sessionId: string): Promise<'halted' | 'stopped' | 'gone'> {
  let c = await getClient(false);
  if (!c) throw new Error('the PTY host is not running');
  const pid = ptyPid(sessionId);
  let how: Awaited<ReturnType<PtyHostClient['halt']>>;
  try {
    how = await c.halt(sessionId);
  } catch (err) {
    ownUntilGone(pid);
    // A stale client (the host restarted on a new port before the refresh noticed): once more, fresh.
    client = null;
    c = await getClient(false);
    if (!c) throw err;
    how = await c.halt(sessionId);
  }
  if (how === 'not-running') return 'gone';
  if (how === 'unsupported') {
    await disposePty(sessionId, { again: true });
    return 'stopped';
  }
  return 'halted';
}

/** Why a switch of account can't be done in this PTY host now (it is from before accounts), or null: asked before halting. */
export async function accountSwitchRefusal(): Promise<string | null> {
  const c = await getClient(false);
  return c && !(await hostTakesAgentEnv(c)) ? OLD_HOST_ACCOUNTS : null;
}

/**
 * Start a halted session's agent again in place, on `opts.agentEnv` (its terminals carry on). `not-halted`: it isn't
 * halted any more — the host started it again by itself (HALT_RESUME_MS) or restarted, on its old spec.
 */
export async function resumePty(sessionId: string, opts: { agentEnv?: EnvDelta } = {}): Promise<'resumed' | 'not-halted'> {
  let c = await getClient(false);
  if (!c) throw new Error('the PTY host is not running');
  if (hasEnvDelta(opts.agentEnv) && !(await hostTakesAgentEnv(c))) throw new Error(OLD_HOST_ACCOUNTS);
  let how: Awaited<ReturnType<PtyHostClient['resume']>>;
  try {
    how = await c.resume(sessionId, opts);
  } catch (err) {
    client = null;
    c = await getClient(false);
    if (!c) throw err;
    how = await c.resume(sessionId, opts);
  }
  return how;
}

/**
 * Start the agent of a session `haltPty` stopped, on the account the session records NOW (after a switch: the new one;
 * after one that failed: the old): resumed in place with that environment, or — `stopped`, an older host — started
 * again from a fresh spec (its terminals show it ended; opening the session reconnects).
 */
export async function resumePtyOnAccount(sessionId: string, how: 'halted' | 'stopped'): Promise<string | void> {
  if (how === 'stopped') {
    if (!(await ensurePty(sessionId))) throw new Error('its agent could not be started again');
    return OLD_HOST_RESTART;
  }
  const session = findSession(sessionId);
  const spec = session ? spawnSpecFor(session) : null;
  if (!spec) throw new Error('unknown session');
  // Nothing in the delta means no account change to apply (the default, with no accounts configured): a plain resume.
  const agentEnv = hasEnvDelta(spec.agentEnv) ? spec.agentEnv : undefined;
  if ((await resumePty(sessionId, agentEnv ? { agentEnv } : {})) === 'resumed') return;
  // Started again meanwhile on its OLD spec (the host's own resume after HALT_RESUME_MS — a long move —, or a host
  // restart's restore): restarted in place on the account the session records now, so it doesn't stay on the old one.
  const c = await getClient(false);
  if (!c) throw new Error('the PTY host is not running');
  const pid = ptyPid(sessionId);
  const restarted = await c.restart(sessionId, agentEnv ? { agentEnv } : {}).catch((err) => {
    ownUntilGone(pid);
    throw err;
  });
  if (restarted === 'restarted') return RESTARTED_AFTER_AUTO_RESUME;
  // Not running now (it ended), or a host that couldn't take the environment in place: started fresh from the new spec.
  if (restarted === 'unsupported') await disposePty(sessionId, { again: true });
  if (!(await ensurePty(sessionId))) throw new Error('its agent could not be started again');
  return RESTARTED_AFTER_AUTO_RESUME;
}

/** What a switch says when its halted Claude had been started again (on the old account) before the move was done. */
export const RESTARTED_AFTER_AUTO_RESUME =
  'it had been started again on its old account while the conversation moved, so it was restarted on the new one';

/** Said when a session on a named account would start in a PTY host that drops the account (one from before accounts). */
export const OLD_HOST_ACCOUNTS = 'the PTY host is from before Claude accounts: run `dirigent pty-host --restart`';

/** The delta sets a variable (a session on a named account): what an older host would drop, starting it elsewhere. */
const setsEnv = (d: EnvDelta | undefined): boolean => !!d && Object.values(d).some((v) => typeof v === 'string');

/** The host applies `agentEnv`; one that can't be asked right now is given the benefit of the doubt (its restart says). */
async function hostTakesAgentEnv(c: PtyHostClient): Promise<boolean> {
  const f = await c.features();
  return f === null || f.includes('agentEnv');
}

/** The host knows login terminals (`loginIds`): never in its restore list, a `plain` spawn started as the command it is. */
async function hostKnowsLogins(c: PtyHostClient): Promise<boolean> {
  const f = await c.features();
  return f !== null && f.includes('loginIds');
}

/** Its agent runs in this host now (a spawn would only attach to it). */
async function runsIn(c: PtyHostClient, sessionId: string): Promise<boolean> {
  return (await c.list()).some((p) => p.id === sessionId && !p.exited);
}

/** How a restart on a PTY host from before restart-in-place went: what differs, and the way to the real thing. */
export const OLD_HOST_RESTART =
  'stopped and started again (an older PTY host: open terminals show it ended, and it runs with only the variables `hostEnv` keeps; `dirigent pty-host --restart` gets restarts in place)';

/** How long a stopped agent's process may take to end: the host waits 3 s, which a busy Windows machine easily passes. */
export const AGENT_END_MS = 15_000;

/** The sessions whose agent is being stopped (`disposePty`), until every stop of theirs is done and its process gone; never rejects. */
const ending = new Map<string, Promise<void>>();
/** How often each was stopped to stay so: a start asked for before the last of them is dropped (`ensurePty`). */
const stops = new Map<string, number>();
/** The processes of those agents: the host lists them no more, and they aren't open in a terminal of yours either. */
const endingPids = new Set<number>();

/** The same for one whose restart or halt failed: when it didn't stop in time, the host has let go of it and it may still be going. */
function ownUntilGone(pid: number | null): void {
  if (pid === null) return;
  endingPids.add(pid);
  void pidGone(pid, AGENT_END_MS).then(() => endingPids.delete(pid));
}

/** Kill one session's PTY (if any). Called before removing a worktree so
 *  the Claude process doesn't hold its cwd open (Windows refuses to delete
 *  a directory that is some process's working directory).
 *  A start of it asked for before this is dropped, unless it may start `again` right after (a restart, a switch, a sleep). */
export function disposePty(sessionId: string, { again = false } = {}): Promise<void> {
  if (!again) stops.set(sessionId, (stops.get(sessionId) ?? 0) + 1);
  const pid = ptyPid(sessionId);
  if (pid !== null) endingPids.add(pid);
  const stop = stopInHost(sessionId);
  // With the ones before it: to a second one the host answers at once, though the first still waits for the process.
  const all: Promise<void> = Promise.allSettled([ending.get(sessionId), stop]).then(async ([, stopped]) => {
    if (pid !== null && stopped.status === 'fulfilled') await pidGone(pid, AGENT_END_MS);
    if (pid !== null) endingPids.delete(pid);
    if (ending.get(sessionId) === all) ending.delete(sessionId);
  });
  ending.set(sessionId, all);
  return stop;
}

async function stopInHost(sessionId: string): Promise<void> {
  live.delete(sessionId);
  let c = client;
  if (!c) {
    // A busy host (mid-restore) is waited for, not skipped: skipping left
    // Claude running inside the worktree about to be deleted. A host from
    // another build can't be talked to — nothing to do but proceed.
    let info: HostInfo | null;
    try {
      info = await findHostPatient();
    } catch (err) {
      if (err instanceof PtyHostVersionError) return;
      throw err; // still busy after waiting: let the caller report it
    }
    if (!info) return;
    c = new PtyHostClient(info);
  }
  await c.kill(sessionId).catch(swallow(`stop session ${sessionId} in the PTY host`));
}

/**
 * How the session's agent runs in the host (`ptyForm`), asked of the host itself: what the pool remembers can be behind,
 * and after a host that didn't answer it says that nothing runs. Throws when a host that runs can't be asked: nobody may
 * take that for "none runs", and start another.
 */
export async function askPtyForm(sessionId: string): Promise<PtyForm | null> {
  const list = async (): Promise<PtyInfo[]> => (await (await getClient(false))?.list()) ?? [];
  try {
    keep(await list());
  } catch {
    // A stale client (the host restarted on a new port before the refresh noticed): once more, fresh.
    client = null;
    keep(await list());
  }
  return ptyForm(sessionId);
}

/** Whether nothing runs for the session in the host any more, asked of the host itself (`askPtyForm`): `disposePty` only logs a kill that failed. */
export const ptyStopped = async (sessionId: string): Promise<boolean> => (await askPtyForm(sessionId)) === null;

/**
 * Stop a session's Claude in the PTY host before its worktree is deleted —
 * from any caller, including the CLI (`dirigent remove` / prune / sync), which
 * doesn't run a pool. Never starts a host; waits for the process to exit
 * (the host's kill does) so Windows can then delete the directory.
 * Best-effort: no host, or a host that can't be reached, is a no-op.
 */
export async function stopSessionPty(target: string, branch: string): Promise<void> {
  const id = sessionIdFor({ target, branch } as WorktreeSession);
  live.delete(id);
  // Under the host START lock: a host that's starting holds it until it has
  // restored, so we either see it running (and kill the session) or know
  // none is — and then drop the session from the saved list so a later
  // start doesn't restore Claude into a worktree that's being deleted.
  const lock = hostStartLockPath();
  ensureFile(lock, '');
  await withFileLock(lock, async () => {
    let info;
    try {
      info = await findHostPatient();
    } catch (err) {
      // A host from another build can't be talked to; one still busy after
      // waiting is running and owns the session — leave both alone (and
      // never drop the saved entry: the host is what it belongs to).
      logSwallowed(`stop session ${id}: PTY host`, err);
      return;
    }
    if (info) await new PtyHostClient(info).kill(id).catch(swallow(`stop session ${id} in the PTY host`));
    else await forgetPersistedSession(id).catch(swallow(`forget saved session ${id}`));
  }).catch(swallow(`stop session ${id}: host start lock`));
}

/** `dirigent web` shutdown. Deliberately does NOT kill anything: the PTYs belong
 *  to the host and outlive the dashboard. Just stops polling. */
export function detachPtyPool(): void {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  client = null;
  live = new Map();
  livePids = new Set();
}
