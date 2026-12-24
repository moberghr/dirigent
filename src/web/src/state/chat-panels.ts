import type { RunsIn } from '../../../core/api-types.js';
import type { ChatCommand, ChatModel, ChatQueryAnswers, ChatState } from '../../../core/chat/chat-live.js';
import { SETTING_UP } from '../../../core/pty/start-refused.js';
import { timeAgo } from '../utils/time.js';

/**
 * PURE — the terminal's menus that open here as a panel over the message box: which `/` command opens which, and what they say.
 * The box asks `panelOf` before it sends a text.
 */

interface PanelSpec {
  title: string;
  /** Its command's other names. */
  also?: string[];
  /**
   * Words after its command are what to look for in it. Absent: they are the agent's, which has that command without a terminal
   * too (`/model opus`).
   */
  finds?: true;
}

const PANELS = {
  model: { title: 'Model' },
  effort: { title: 'Effort' },
  context: { title: 'Context' },
  usage: { title: 'Usage', also: ['cost', 'stats'] },
  permissions: { title: 'Permission rules', also: ['allowed-tools'], finds: true },
  mcp: { title: 'MCP servers' },
  resume: { title: 'Go on in another conversation', also: ['continue'], finds: true },
  rewind: { title: 'Put files back', also: ['checkpoint', 'undo'], finds: true },
  config: { title: 'Settings', also: ['settings'] },
  theme: { title: 'Theme', finds: true },
  login: { title: 'Sign in', also: ['logout'] },
} satisfies Record<string, PanelSpec>;

export type ChatPanelName = keyof typeof PANELS;
const NAMES = Object.keys(PANELS) as ChatPanelName[];
const specOf = (name: ChatPanelName): PanelSpec => PANELS[name];

/** `words`: what to look for in it. `messageId`, for `rewind`: to before that message of yours; absent: you pick one there. */
export type ChatPanel = { is: Exclude<ChatPanelName, 'rewind'>; words?: string } | { is: 'rewind'; messageId?: string; words?: string };

export const panelTitle = (panel: ChatPanel): string => specOf(panel.is).title;

/** Other names that a command of your own may have too, for an agent that doesn't say whose its commands are. */
const MAYBE_YOURS = ['stats', 'continue', 'checkpoint', 'undo', 'logout'];

/**
 * The panel a text opens, sent as it is; null: it is a message, or a command of the agent's. `own`: the commands this session's
 * agent has. One of your own that has a panel's name is that command.
 */
export function panelOf(text: string, own: readonly ChatCommand[] = []): ChatPanel | null {
  const [, typed, words = ''] = /^\/([a-z]+(?:-[a-z]+)*)(?:[ \t]+(\S.*?))?\s*$/i.exec(text) ?? [];
  if (!typed) return null;
  const name = typed.toLowerCase();
  const is = NAMES.find((n) => n === name || specOf(n).also?.includes(name));
  if (!is || (words && !specOf(is).finds)) return null;
  const named = own.filter((c) => c.name.toLowerCase() === name);
  // Named twice, by you and by itself, its agent runs its own.
  if (named.length && (MAYBE_YOURS.includes(name) || named.every((c) => c.yours))) return null;
  return { is, ...(words && { words }) };
}

// ---- What they say ----

export interface Whereabouts {
  name: string;
  state: Pick<ChatState, 'work'> | null;
  runs: RunsIn | null;
  /** False: with no `state` it isn't known yet whether it runs. */
  heard: boolean;
  settingUp: boolean;
}

/** Why its agent can't be asked anything now, and what to do about it; null: it can, or that isn't known yet. */
export function awayInWords({ name, state, runs, heard, settingUp }: Whereabouts): string | null {
  if (state && state.work !== 'ended') return state.work === 'starting' ? `${name} is starting: this works in a moment.` : null;
  if (runs === 'terminal') return `${name} still runs in this session's terminal. Move it to Chat, then this works.`;
  if (!heard) return null;
  return settingUp ? SETTING_UP : `${name} is asleep. Your next message starts it, then this works.`;
}

export type McpServer = ChatQueryAnswers['mcp']['servers'][number];
const SERVER_IS = new Map<string, [words: string, tone: 'neutral' | 'ok' | 'warn' | 'danger']>([
  ['connected', ['connected', 'ok']],
  ['failed', ['failed', 'danger']],
  ['needs-auth', ['needs you to sign in', 'warn']],
  ['pending', ['connecting…', 'neutral']],
  ['disabled', ['turned off', 'neutral']],
]);
/** How an MCP server is, in words; one not known here in its agent's own. */
export function serverInWords({ is }: Pick<McpServer, 'is'>): { words: string; tone: 'neutral' | 'ok' | 'warn' | 'danger' } {
  const [words, tone] = SERVER_IS.get(is) ?? [is, 'neutral'];
  return { words, tone };
}

/** A model by the name its agent has for it; one it doesn't name, by its id. Not "Default", which stands for one that has a name too. */
export function modelInWords(id: string, models: readonly ChatModel[]): string {
  const same = models.filter((m) => m.value === id || m.resolved === id);
  return (same.find((m) => m.value !== 'default') ?? same[0])?.name ?? id;
}

export type PermissionRule = ChatQueryAnswers['rules']['rules'][number];
/** The rules by what they do, the strongest first, as Claude Code reads them: a no goes before a question, that before a yes. */
export function rulesByEffect(
  rules: readonly PermissionRule[],
): { does: PermissionRule['does']; title: string; rules: PermissionRule[] }[] {
  const groups = [
    { does: 'deny' as const, title: 'Never' },
    { does: 'ask' as const, title: 'Only after asking you' },
    { does: 'allow' as const, title: 'Without asking' },
  ];
  return groups.map((g) => ({ ...g, rules: rules.filter((r) => r.does === g.does) })).filter((g) => g.rules.length);
}

/** ": 1 line comes back, 4 go", of files that go back to how they were; '' when that changes no line. */
export function linesBack({ added, removed }: { added: number; removed: number }): string {
  const lines = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`;
  const back = added > 0 && `${lines(added)} ${added === 1 ? 'comes' : 'come'} back`;
  const go = removed > 0 && `${back ? removed : lines(removed)} ${removed === 1 ? 'goes' : 'go'}`;
  const both = [back, go].filter(Boolean).join(', ');
  return both && `: ${both}`;
}

/** Every word of `words` is in one of the texts, whatever its case. */
export function isFound(words: string, ...texts: string[]): boolean {
  const all = texts.join('\n').toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/)
    .every((word) => all.includes(word));
}

/** "3h ago, Dec 24, 11:02"; '' for no time, or one that is none. */
export function whenInWords(iso: string | undefined, now = Date.now()): string {
  const ago = iso ? timeAgo(iso, now) : '';
  if (!iso || !ago) return '';
  return `${ago}, ${new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
}
