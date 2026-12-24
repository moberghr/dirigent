import type { PermissionRequest, SessionQuestion } from '../api-types.js';
import type { AgentInput, DialogCheck, MenuCheck } from '../agents/types.js';
import type { ChatAnswer, ChatAsk, ChatQuestionAnswer, LiveChat } from '../chat/chat-live.js';
import { chatFormFrom } from '../chat/chat-requests.js';

/**
 * Answering an agent's permission prompt or question menu from the dashboard (`POST /api/sessions/:id/answer`,
 * `dirigent answer`): the screen checked to show exactly what you were shown, then its keys. In the PTY host both are
 * one step behind its prompt gate (`PromptGate.act`, `PtySession.answer`): your keys in its terminal are held while
 * they go in, and it is refused while you type there — a key of yours between the check and the answer (an Enter
 * that sends your draft, an arrow that moves the selection) can't change what it answers.
 *
 * An agent without a terminal (a session in Chat) has no screen and takes no keys: it holds what it asks, and the
 * decision itself goes to the one ask that is what you were shown (`answerChat`).
 */
export type AnswerCheck = { request: PermissionRequest } | { questions: SessionQuestion[] };
export type AnswerSpec = AnswerCheck & {
  /** One step each (the agent's `permissionDialog.keys` / `questionMenu.keys`). None: only an agent in Chat can be answered, by `decision`. */
  keys: string[];
  /** The pause between two steps. */
  gapMs?: number;
  /** What the keys say, for an agent in Chat. Absent: only a terminal can be answered. */
  decision?: AnswerDecision;
};
/** A prompt's decision, or a question menu's answers (one per question, in their order). */
export type AnswerDecision = 'allow' | 'deny' | { answers: ChatQuestionAnswer[] };

type ScreenRefusal = Extract<DialogCheck, { ok: false }>['reason'] | Extract<MenuCheck, { ok: false }>['reason'];
/**
 * Why it wasn't answered: what the screen showed (the agent's check), `typing` (you typed in its terminal a moment ago),
 * `dirigent` (Dirigent types into it now), `gone`, `no-reader` (its agent can't be answered by keys), `old-host` (a
 * PTY host from before this, with a terminal attached: someone may be typing, and it can't hold their keys).
 */
export type AnswerRefusal = ScreenRefusal | 'typing' | 'dirigent' | 'gone' | 'no-reader' | 'old-host';
export type AnswerOutcome = { answered: true } | { answered: false; why: AnswerRefusal };

const REFUSALS: readonly string[] = [
  'no-dialog',
  'other-request',
  'not-default',
  'draft',
  'no-menu',
  'other-menu',
  'multi-select',
  'typing',
  'dirigent',
  'gone',
  'no-reader',
  'old-host',
];
export const isAnswerRefusal = (v: unknown): v is AnswerRefusal => typeof v === 'string' && REFUSALS.includes(v);

/** May the screen be answered as `check` says, by its agent's own reading. Pure. */
export function checkAnswerScreen(
  input: Pick<AgentInput, 'permissionDialog' | 'questionMenu'>,
  screen: string,
  check: AnswerCheck & Partial<Pick<AnswerSpec, 'keys'>>,
): AnswerOutcome {
  // Meant for an agent in Chat, and this one runs in a terminal: typing nothing would read as answered.
  if (check.keys && !check.keys.length) return { answered: false, why: 'no-reader' };
  let r: DialogCheck | MenuCheck | undefined;
  try {
    r = 'request' in check ? input.permissionDialog?.check(screen, check.request) : input.questionMenu?.check(screen, check.questions);
  } catch {
    // A request or questions it can't read (off the wire): not what it shows.
    return { answered: false, why: 'request' in check ? 'other-request' : 'other-menu' };
  }
  if (!r) return { answered: false, why: 'no-reader' };
  return r.ok ? { answered: true } : { answered: false, why: r.reason };
}

/**
 * Answer an agent in Chat: what you were shown is found among the asks it holds, by its words, since the Inbox and
 * `dirigent answer` know a prompt by them and not by the agent's own id. Only when exactly one is it: two that read the
 * same could be about different things.
 */
export function answerChat(chat: Pick<LiveChat, 'asks' | 'answer'>, spec: AnswerSpec): AnswerOutcome {
  const { decision } = spec;
  if (decision === undefined) return { answered: false, why: 'no-reader' };
  const [none, other] = 'request' in spec ? (['no-dialog', 'other-request'] as const) : (['no-menu', 'other-menu'] as const);
  const asked = chat.asks().filter((a) => ('request' in spec ? a.request : a.questions));
  if (!asked.length) return { answered: false, why: none };
  const seen = asked.filter((a) => isShown(a, spec));
  if (seen.length !== 1) return { answered: false, why: other };
  const askId = seen[0].id;
  const r = chat.answer(typeof decision === 'string' ? { askId, answer: decision } : { askId, answers: decision.answers });
  if (r.ok) return { answered: true };
  // Gone since it was looked up, or an answer that doesn't fit what it asks.
  return { answered: false, why: r.why === 'gone' ? 'gone' : r.why === 'no-ask' ? none : other };
}

/** The ask is what `check` shows: a prompt by its tool and what it wants to do, a menu by its questions and their options. */
function isShown(ask: ChatAsk, check: AnswerCheck): boolean {
  if ('request' in check) return ask.request?.tool === check.request.tool && ask.request.detail === check.request.detail;
  const { questions = [] } = ask;
  return questions.length === check.questions.length && questions.every((q, i) => isSameQuestion(q, check.questions[i]));
}

/** The same words and the same options in the same order: a pick is a number, and in another order it is another option. `seen` comes off the wire. */
function isSameQuestion(q: SessionQuestion, seen: Partial<SessionQuestion> | null | undefined): boolean {
  return (
    q.question === seen?.question &&
    q.multiSelect === seen.multiSelect &&
    q.options.length === seen.options?.length &&
    q.options.every((o, i) => o.label === seen.options?.[i]?.label)
  );
}

/** A spec off the wire, shape-checked (the host's `/answer`): null when it isn't one. */
export function answerSpecFrom(v: unknown): AnswerSpec | null {
  const o = v as Partial<{ request: unknown; questions: unknown; keys: unknown; gapMs: unknown; decision: unknown }> | null;
  if (!o || !Array.isArray(o.keys) || !o.keys.every((k) => typeof k === 'string')) return null;
  if (!o.keys.length && o.decision === undefined) return null;
  const gapMs = typeof o.gapMs === 'number' && o.gapMs >= 0 && o.gapMs <= 5000 ? o.gapMs : undefined;
  const base = { keys: o.keys as string[], ...(gapMs !== undefined ? { gapMs } : {}) };
  const req = o.request as Partial<PermissionRequest> | undefined;
  if (req && typeof req === 'object' && typeof req.tool === 'string') {
    const { decision } = o;
    if (decision !== undefined && decision !== 'allow' && decision !== 'deny') return null;
    return { ...base, request: req as PermissionRequest, ...(decision ? { decision } : {}) };
  }
  if (!Array.isArray(o.questions)) return null;
  const questions = o.questions as SessionQuestion[];
  if (o.decision === undefined) return { ...base, questions };
  const answers = questionAnswersFrom((o.decision as { answers?: unknown } | null)?.answers);
  return answers && { ...base, questions, decision: { answers } };
}

/** The answer to an ask of an agent in Chat, off the wire (the host's `/chat-answer`): null when it isn't one. */
export function chatAnswerFrom(v: unknown): ChatAnswer | null {
  const o = v as Partial<Record<'askId' | 'answer' | 'words' | 'answers' | 'form' | 'decline', unknown>> | null;
  if (typeof o?.askId !== 'string' || !o.askId) return null;
  const { askId, answer, words } = o;
  // One of them: a body with two says two things.
  if ([answer, o.answers, o.form, o.decline].filter((x) => x !== undefined).length !== 1) return null;
  // Words go with a no. With a yes they would be lost, and you not told.
  if (words !== undefined && (answer !== 'deny' || typeof words !== 'string')) return null;
  if (answer !== undefined) {
    if (answer !== 'allow' && answer !== 'always' && answer !== 'deny') return null;
    return { askId, answer, ...(typeof words === 'string' && words.trim() ? { words } : {}) };
  }
  if (o.decline !== undefined) return o.decline === true ? { askId, decline: true } : null;
  if (o.form !== undefined) {
    const form = chatFormFrom(o.form);
    return form && { askId, form };
  }
  const answers = questionAnswersFrom(o.answers);
  return answers && { askId, answers };
}

/** Answers to questions, each its picks (1-based), your own words, or both; null when one is anything else. */
function questionAnswersFrom(v: unknown): ChatQuestionAnswer[] | null {
  if (!Array.isArray(v)) return null;
  const answers = v.map((a: unknown): ChatQuestionAnswer | null => {
    const { picks, text } = (a ?? {}) as { picks?: unknown; text?: unknown };
    if (picks === undefined && text === undefined) return null;
    if (picks !== undefined && !(Array.isArray(picks) && picks.every((n) => Number.isSafeInteger(n) && n > 0))) return null;
    if (text !== undefined && typeof text !== 'string') return null;
    return { ...(picks ? { picks: picks as number[] } : {}), ...(text !== undefined ? { text } : {}) };
  });
  return answers.every((a) => a !== null) ? answers : null;
}
