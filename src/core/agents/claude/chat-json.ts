import { stripAnsi } from '../../chat/chat-view.js';

/** Reading what Claude Code's lines hold (chat-protocol.ts and beside it): nothing is taken to be there, or to be of a kind. Pure. */
export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
export const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
/** A count or an amount: finite, and not below 0. */
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** An id of Claude Code's (a task's, a call's, an agent's). Anything else isn't one, and goes nowhere. */
export const isId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,128}$/.test(v);

/** Controls and what can't be seen, among them what turns the direction of the text beside it around. */
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** A name, a label, a line of what it does, in the agent's words: plain text on one line, cut where it is long. */
export function words(v: unknown, max = 200): string {
  const text = stripAnsi(str(v)).replace(/\s+/g, ' ').replace(UNSEEN, '').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** A text that is what it is to the letter (a rule, a server's name): what can't be seen in it is written out. */
export const literal = (v: unknown): string => str(v).replace(UNSEEN, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** Epoch milliseconds as ISO; undefined: not a time. */
export function isoOf(ms: unknown): string | undefined {
  const n = num(ms);
  return n !== undefined && n <= 8.64e15 ? new Date(n).toISOString() : undefined;
}
