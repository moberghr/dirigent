import path from 'node:path';
import { isAgentId } from '../platform/config.js';
import { configView } from '../platform/config-cache.js';
import { getAiTool, type AiToolSpec } from '../platform/ai-launcher.js';
import { logSwallowed } from '../platform/best-effort.js';
import { pidNames, type PidTable } from '../platform/pid-names.js';
import { recentProcessTable } from '../platform/process.js';
import type { WorkConfig } from '../platform/config.js';
import type { WorktreeSession } from '../sessions/session-types.js';
import type { SessionAgentWire } from '../api-types.js';
import { claudeAgent } from './claude/adapter.js';
import type { AgentAdapter, AgentConversation, LiveAgent, ResumeChoice, ResumeVia, SessionToolOptions } from './types.js';
import { typeThenEnter } from './typing.js';

export type {
  AgentAdapter,
  AgentLaunch,
  AgentUsageSource,
  ConversationEntry,
  LiveAgent,
  ResumeChoice,
  ResumeVia,
  TurnEdge,
  WorkHook,
} from './types.js';

type ToolConfig = Pick<WorkConfig, 'aiCommand' | 'aiCommandFlags'> | null;
export type AgentSettings = Pick<WorkConfig, 'aiCommand' | 'aiCommandFlags' | 'internalAgent' | 'assistantAgent'>;

/**
 * The config's agent settings (aiCommand, aiCommandFlags, internalAgent, assistantAgent), read again only when
 * config.json changed (config-cache.ts, shared with the accounts' reader): the agent lookups run per session on every
 * session-list build, and a full loadConfig each time was a read and a parse per row.
 */
const settingsView = configView((p): AgentSettings => {
  if (!p) return {};
  return {
    ...(typeof p.aiCommand === 'string' ? { aiCommand: p.aiCommand } : {}),
    ...(p.aiCommandFlags && typeof p.aiCommandFlags === 'object'
      ? { aiCommandFlags: p.aiCommandFlags as AgentSettings['aiCommandFlags'] }
      : {}),
    ...(isAgentId(p.internalAgent) ? { internalAgent: p.internalAgent } : {}),
    ...(isAgentId(p.assistantAgent) ? { assistantAgent: p.assistantAgent } : {}),
  };
});
export function agentSettings(): AgentSettings {
  return settingsView();
}

/** The agent a session runs, with the config's settings (cached): `agentFor(agentSettings(), session)`. */
export function agentOf(session?: Pick<WorktreeSession, 'agent'> | null): AgentAdapter {
  return agentFor(agentSettings(), session);
}

/** The agents work has an adapter for, by binary name. */
const ADAPTERS = new Map<string, AgentAdapter>([[claudeAgent.id, claudeAgent]]);

/**
 * Add an adapter (another agent — Codex, Copilot CLI — or a test's): from
 * then on sessions created with it record it, and every reader, hook and
 * launch path uses it. Returns a function that takes it out again.
 */
export function registerAgent(a: AgentAdapter): () => void {
  const before = ADAPTERS.get(a.id);
  ADAPTERS.set(a.id, a);
  return () => {
    if (before) ADAPTERS.set(a.id, before);
    else ADAPTERS.delete(a.id);
  };
}

/** work has an adapter for this agent (it can be recorded on a session and read). */
export function isKnownAgent(id: string | undefined): id is string {
  return !!id && ADAPTERS.has(id);
}

/**
 * An agent work has no adapter for (opencode, or whatever `aiCommand`
 * names): it starts — the binary, its preset flags — but nothing else is
 * known about it. It never resumes (a resume flag where there is no
 * conversation can error out), and every other capability reads as "not
 * available for <tool>".
 */
function plainAgent(id: string): AgentAdapter {
  return {
    id,
    name: id,
    launch: {
      tool: (config) => getAiTool(config && getAiTool(config).cmd === id ? config : { aiCommand: id }),
      canResume: () => false,
      resumeLaunch: (s) => ({ launchPath: s.isGroup ? path.dirname(s.paths[0] ?? '') : (s.paths[0] ?? ''), hasConversation: false }),
      cleanEnv: (env) => ({ ...env }),
    },
    // Text, a pause, Enter — and no dialog to answer by keystroke (its screen is unknown).
    input: { submit: typeThenEnter },
    // The shared convention (Codex, Copilot CLI, opencode read it).
    instructionsFile: 'AGENTS.md',
  };
}

/** Every agent work has an adapter for (whose hooks dirigent web installs, whose running processes it reads). */
export function knownAgents(): AgentAdapter[] {
  return [...ADAPTERS.values()];
}

/**
 * Each known agent learns what its starts must decide at once (`AgentLaunch.warm`), within `capMs`: a host must not
 * wait long on an agent's CLI before it restores its sessions. Never throws.
 */
export async function warmAgents(capMs = 3000, agents: AgentAdapter[] = knownAgents()): Promise<void> {
  const all = Promise.all(agents.map((a) => a.launch.warm?.().catch((e: unknown) => logSwallowed(`warm ${a.id}`, e))));
  let timer: NodeJS.Timeout | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, capMs);
    timer.unref?.();
  });
  await Promise.race([all.then(() => undefined), cap]);
  clearTimeout(timer);
}

/** The newest write any known agent made to its conversations for work in `cwd` (ms; 0: none). */
export function agentWriteMs(cwd: string): number {
  return Math.max(0, ...knownAgents().map((a) => a.conversation?.lastWriteMs?.(cwd) ?? 0));
}

/** Every known agent's activity folders (`activityRoots`). */
export function activityRoots(): string[] {
  return knownAgents().flatMap((a) => a.activityRoots?.() ?? []);
}

/** A conversation line's time (ms; NaN when it has none), as its agent reads it: what JSON-lines windows are cut by (jsonl.ts). */
export function lineTimeOf(conv: Pick<AgentConversation, 'entries'>): (line: unknown) => number {
  return (line) => {
    const at = conv.entries([line])[0]?.at;
    return at ? Date.parse(at) : NaN;
  };
}

/** Every known agent's running processes, wherever they were started (each agent's `live`). */
export function liveAgents(table?: PidTable): LiveAgent[] {
  return knownAgents().flatMap((a) => a.live?.running(table) ?? []);
}

/**
 * The same for a view built every few seconds (the session list), which never waits to be told what runs, and whether that
 * is known yet: of the agents' own pids on Windows (pid-names.ts), of every process elsewhere.
 */
export function liveAgentsSoon(): { agents: LiveAgent[]; known: boolean } {
  if (process.platform === 'win32') {
    const names = pidNames.soon();
    const agents = liveAgents(names);
    return { agents, known: !names.pending() };
  }
  const table = recentProcessTable(5_000) ?? undefined;
  return { agents: liveAgents(table), known: !!table && table.size > 0 };
}

/**
 * The agent in a process of Dirigent's own PTY host, running since `sinceMs`, as it says itself; null: it says nothing.
 * The host started that process and lists it, so which program runs under the pid isn't looked up. Reported: a Claude with
 * a workflow at work was restarted onto a new version. On a busy Windows the list of programs had been cut short, and one
 * missing from it read as saying nothing, so nothing told that it was at work. A file from before the process is one that a
 * killed agent left under the same pid (§1.6).
 */
export function hostedAgent(pid: number, sinceMs: number): LiveAgent | null {
  for (const a of knownAgents()) {
    const own = a.live?.running({ get: (p) => (p === pid ? a.id : undefined) }).find((l) => l.pid === pid);
    if (own && (own.startedAt === null || own.startedAt >= sinceMs - 2_000)) return own;
  }
  return null;
}

/** The agent the Ctrl+K assistant runs (config `assistantAgent`; Claude Code by default). */
export function assistantAgent(config: Pick<WorkConfig, 'assistantAgent'> | null): AgentAdapter {
  return agentById(config?.assistantAgent ?? 'claude');
}

/** The agent that writes work's own summaries (config `internalAgent`; Claude Code by default). */
export function internalAgent(config: Pick<WorkConfig, 'internalAgent'> | null): AgentAdapter {
  return agentById(config?.internalAgent ?? 'claude');
}

/** An agent as the dashboard is told about it: its name and which capabilities its adapter has. */
export function agentWire(a: AgentAdapter): SessionAgentWire {
  return {
    id: a.id,
    name: a.name,
    can: {
      read: !!a.conversation,
      hooks: !!a.events,
      live: !!a.live,
      answer: !!a.input.permissionDialog,
      accounts: !!a.accounts,
      chat: !!a.chat,
    },
  };
}

/** The adapter for an agent by its binary name (`claude`; anything else: a plain one). */
export function agentById(id: string): AgentAdapter {
  return ADAPTERS.get(id) ?? plainAgent(id);
}

/**
 * The tool as work starts it for a session (`AgentLaunch.sessionTool`: Claude's carries work's hooks with `--settings`),
 * by the agent its binary names. One that can't be prepared (its settings file can't be written) starts as it is,
 * without hooks — said in the debug log: a session that doesn't start is worse than one the dashboard sees less of.
 */
export function sessionToolFor(tool: AiToolSpec, o: SessionToolOptions = {}): AiToolSpec {
  const prepare = agentById(tool.cmd).launch.sessionTool;
  if (!prepare) return tool;
  try {
    return prepare(tool, o);
  } catch (e) {
    logSwallowed(`prepare ${tool.cmd}'s hooks`, e);
    return tool;
  }
}

/**
 * What a start of this agent in `cwd` picks up: every start asks here. An agent that can't resume by id picks up what its
 * resume flag finds, when it finds anything.
 */
export function resumeFor(agent: AgentAdapter, cwd: string, via?: ResumeVia): ResumeChoice {
  return agent.launch.conversationToResume?.(cwd, via) ?? { resume: agent.launch.canResume(cwd, via) };
}

/**
 * Before Dirigent starts a session's agent in `cwd`: the folder trusted on its account (`AgentLaunch.trustFolder`). One that
 * can't be written is said in the debug log and the agent starts anyway: at worst it asks, as it would have.
 */
export function trustAgentFolder(agent: AgentAdapter, session: Pick<WorktreeSession, 'account'> | null, cwd: string): void {
  try {
    agent.launch.trustFolder?.(session, cwd);
  } catch (e) {
    logSwallowed(`trust ${cwd} for ${agent.id}`, e);
  }
}

/** The agent a new session records: the configured one, when work has an adapter for it (undefined: it follows `aiCommand`). */
export function agentToRecord(config: ToolConfig): string | undefined {
  const cmd = getAiTool(config ?? {}).cmd;
  return isKnownAgent(cmd) ? cmd : undefined;
}

/**
 * The agent a session runs: the one it recorded when it was created
 * (`WorktreeSession.agent`, an agent work has an adapter for), else the
 * configured default (`aiCommand`, Claude Code when unset). An unknown
 * command is never pinned: a session follows `aiCommand` as it is (a wrapper
 * like `node my-agent.js` would otherwise come back as a bare `node`).
 */
export function agentFor(config: ToolConfig, session?: Pick<WorktreeSession, 'agent'> | null): AgentAdapter {
  return agentById(isKnownAgent(session?.agent) ? session.agent : getAiTool(config ?? {}).cmd);
}

export type { AccountInfo, AccountUsers, AgentAccounts, AgentAccountAdmin } from './types.js';
export { AccountAdminError } from './types.js';
