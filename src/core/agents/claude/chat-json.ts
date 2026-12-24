import { stripAnsi, UNSEEN } from '../../chat/chat-view.js';

/** Reading what Claude Code's lines hold (chat-protocol.ts and beside it): nothing is taken to be there, or to be of a kind. Pure. */
export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
export const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
/** A count or an amount: finite, and not below 0. */
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** What can't be seen, and on one line a tab and a line's end are nothing to see either. */
const HIDDEN = new RegExp(`[\\t\\n\\r]|${UNSEEN.source}`, UNSEEN.flags);

/** A name, a label, a line of what it does, in the agent's words: plain text on one line, cut where it is long. */
export function words(v: unknown, max = 200): string {
  const text = stripAnsi(str(v)).replace(/\s+/g, ' ').replace(HIDDEN, '').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** A text that is what it is to the letter (a rule, a server's name): what can't be seen in it is written out. */
export const literal = (v: unknown): string =>
  str(v).replace(HIDDEN, (c) => {
    const code = c.codePointAt(0)!.toString(16).padStart(4, '0');
    return code.length > 4 ? `\\u{${code}}` : `\\u${code}`;
  });

/** Epoch milliseconds as ISO; undefined: not a time. */
export function isoOf(ms: unknown): string | undefined {
  const n = num(ms);
  return n !== undefined && n <= 8.64e15 ? new Date(n).toISOString() : undefined;
}
