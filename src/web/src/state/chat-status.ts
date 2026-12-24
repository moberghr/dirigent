import type { ContextUsage, RunsIn } from '../../../core/api-types.js';
import type { ChatLimit, ChatModel, ChatQueryAnswers, ChatState } from '../../../core/chat/chat-live.js';
import { SETTING_UP } from '../../../core/pty/start-refused.js';
import { resetPhrase } from '../../../core/usage/usage.js';
import type { SessionSummary } from '../api/client.js';
import { levelOf } from './usage-view.js';

/** PURE — what an agent in Chat does now, how full its context and your plan are, what it can be set to, and where it works, in words. */

// ---- What it is set to ----

/**
 * Which of the models is the current one, as its `value`; null: none of them (what is shown is then `current` itself).
 * `chosen`: the value you last picked here, which wins where two stand for the same model.
 */
export function currentModel(models: readonly ChatModel[], current: string | null, chosen?: string | null): string | null {
  const same = models.filter((m) => m.value === current || (current !== null && m.resolved === current));
  return (same.find((m) => m.value === chosen) ?? same.find((m) => m.value === current) ?? same[0])?.value ?? null;
}

const MODES = new Map([
  ['default', { name: 'Ask before edits', about: 'Asks you before it changes a file or runs a command' }],
  ['acceptEdits', { name: 'Accept edits', about: 'Changes files without asking, and asks before it runs a command' }],
  ['plan', { name: 'Plan', about: 'Reads and makes a plan, and changes nothing until you say yes' }],
  ['auto', { name: 'Auto', about: 'Goes on without asking; an automatic check stops what looks risky' }],
]);
/** A permission mode in words; one not known here as it is. */
export const modeName = (mode: string): string => MODES.get(mode)?.name ?? mode;
export const modeAbout = (mode: string): string | undefined => MODES.get(mode)?.about;

const EFFORTS = new Map([
  ['low', { name: 'Low', about: 'Answers fast and thinks little: for small, clear tasks' }],
  ['medium', { name: 'Medium', about: 'Thinks where it helps' }],
  ['high', { name: 'High', about: 'Thinks longer: for hard problems' }],
  ['xhigh', { name: 'Extra high', about: 'Thinks longer still' }],
  ['max', { name: 'Max', about: 'Thinks as long as it can, and uses the most tokens' }],
]);
/** How hard it thinks, in words; one not known here in its agent's own. */
export const effortName = (effort: string): string => EFFORTS.get(effort)?.name ?? effort.charAt(0).toUpperCase() + effort.slice(1);
export const effortAbout = (effort: string): string | undefined => EFFORTS.get(effort)?.about;

// ---- Numbers ----

/** 1m 12s, 45s, 1h 3m. */
export function lasted(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** 950, 2.1k, 48k, 1.2M. */
export function tokensInWords(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${n < 10_000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') : Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

export const percent = (part: number): string => `${Math.round(Math.max(0, Math.min(1, part)) * 100)}%`;

// ---- What it does ----

export interface Doing {
  state: ChatState | null;
  runs: RunsIn | null;
  /** False: with no `state` it isn't known yet whether one runs. */
  heard: boolean;
  settingUp: boolean;
  now: number;
}
export interface DoingWords {
  is: string;
  /** What of it counts on (tokens, a time), which nobody wants read out each second. */
  counts?: string;
  /** What a screen reader is told in place of `is`: it thinks many times in one turn, and that is all the same news. */
  aloud?: string;
}

/** What it does now, in a few words. '' while it isn't known. The time is always its turn's, but for a retry's: how long until then. */
export function doingInWords({ state, runs, heard, settingUp, now }: Doing): DoingWords {
  if (!state && runs === 'terminal') return { is: 'Runs in its terminal' };
  if (!state || state.work === 'ended') return { is: settingUp ? SETTING_UP : heard ? 'Asleep: starts with your next message' : '' };
  const { asks, work, doing, thinkingTokens, turnSince, lastTurnMs } = state;
  if (asks.length) return { is: 'Waits for you' };
  if (work === 'starting') return { is: 'Starting…' };
  if (work !== 'working') return { is: 'Idle', ...(lastTurnMs === null ? {} : { counts: `the last turn took ${lasted(lastTurnMs)}` }) };
  if (doing?.is === 'retrying') {
    const left = Math.ceil((Date.parse(doing.until) - now) / 1000);
    return { is: doing.why, counts: `trying again ${left > 0 ? `in ${lasted(left * 1000)}` : 'now'} (${doing.attempt} of ${doing.of})` };
  }
  const time = turnSince ? [lasted(now - Date.parse(turnSince))] : [];
  const counting = (is: string, ...counts: string[]): DoingWords => (counts.length ? { is, counts: counts.join(' · ') } : { is: `${is}…` });
  if (doing?.is === 'compacting') return counting('Compacting the conversation', ...time);
  if (thinkingTokens) return { ...counting('Thinking', `${tokensInWords(thinkingTokens)} tokens`, ...time), aloud: 'Working' };
  return counting('Working', ...time);
}

/** Whether what `doingInWords` says of it changes with the time alone. */
export const countsOn = (state: ChatState | null): boolean =>
  state?.work === 'working' && !state.asks.length && (state.turnSince !== null || state.doing?.is === 'retrying');

// ---- How full its context is ----

/** From here on it matters how full it is: the ring turns amber. */
export const FILLING = 0.8;

/** Tokens in its context: as its agent says; asleep, or not said yet, as its conversation's last reply had it. Null: nothing was said there. */
export function contextOf(state: ChatState | null, last: ContextUsage | null | undefined): { used: number; window: number } | null {
  const context = state?.context ?? last;
  return context && context.window > 0 ? { used: context.used, window: context.window } : null;
}

type ContextPart = ChatQueryAnswers['context']['parts'][number];
/** The room that is left, in our words: Claude Code's are "Autocompact buffer" and "Free space". */
const ROOM: Partial<Record<ContextPart['kind'], string>> = { buffer: 'Kept free to compact', free: 'Free' };

/** What fills it, the most first, then the room that is left. Not what is only loaded once needed: that isn't in it. */
export function partsInWords(
  parts: readonly ContextPart[],
  window: number,
): { name: string; tokens: string; share: string; room: boolean }[] {
  const some = parts.filter((p) => p.tokens > 0);
  const used = some.filter((p) => p.kind === 'used').sort((a, b) => b.tokens - a.tokens);
  const room = (['buffer', 'free'] as const).flatMap((kind) => some.filter((p) => p.kind === kind));
  return [...used, ...room].map(({ name, tokens, kind }) => ({
    ...{ name: ROOM[kind] ?? name, tokens: tokensInWords(tokens), room: kind !== 'used' },
    share: tokens / window < 0.005 ? '<1%' : percent(tokens / window),
  }));
}

// ---- Your plan ----

/** A limit of the plan is nearly used up from here on. */
export const NEAR_LIMIT = 0.9;

/** Those that still hold: one that started over since it was read says nothing any more. */
export const limitsNow = (limits: readonly ChatLimit[], now: number): ChatLimit[] =>
  limits.filter(({ resetsAt }) => resetsAt === null || !(Date.parse(resetsAt) <= now));

const near = (l: ChatLimit): boolean => l.reached === true || l.used >= NEAR_LIMIT;
const limitSays = (l: ChatLimit, now: number): string =>
  [l.reached ? 'reached' : `${percent(l.used)} used`, resetPhrase(l.resetsAt, now)].filter(Boolean).join(', ');

/** The limit to warn of, in words: one that is reached before one that is near; null: none is. */
export function limitInWords(limits: readonly ChatLimit[], now: number): string | null {
  // Of two that are reached, the one that holds you longer.
  const holds = (l: ChatLimit): number => (l.reached ? 2 + (l.resetsAt ? Date.parse(l.resetsAt) : 0) : l.used);
  const worst = limitsNow(limits, now)
    .filter(near)
    .sort((a, b) => holds(b) - holds(a))[0];
  return worst ? `Your ${worst.window === 'five_hour' ? '5-hour' : 'weekly'} limit: ${limitSays(worst, now)}` : null;
}

/** Each limit in words, at the levels of the top bar's meter. */
export const limitRows = (limits: readonly ChatLimit[], now: number) =>
  limits.map((l) => ({
    window: l.window,
    name: l.window === 'five_hour' ? '5-hour limit' : 'Weekly limit',
    used: l.used,
    words: limitSays(l, now),
    level: l.reached ? ('full' as const) : levelOf(l.used * 100),
  }));

// ---- Where it works ----

/** The folder its agent runs in: a group's is the one its repos are in. Null: it has none. */
export function folderOf({ paths, isGroup }: Pick<SessionSummary, 'paths' | 'isGroup'>): string | null {
  const [first] = paths;
  return first ? (isGroup && first.replace(/[\\/][^\\/]+[\\/]?$/, '')) || first : null;
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
/** What changed in it, said whole: the line itself has only the numbers. */
export const changedInWords = ({ files, added, deleted }: NonNullable<SessionSummary['diffStat']>): string =>
  `${count(files, 'file')} changed: ${count(added, 'line')} added, ${deleted} removed`;
