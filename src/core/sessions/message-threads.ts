import { createHash, randomUUID } from 'node:crypto';
import { json, tx, withDb } from '../platform/db.js';
import type { SendHow } from '../api-types.js';

/**
 * Messages between two sessions that go back and forth with nothing done are held for you.
 *
 * Two agents can answer each other for ever (`dirigent send`, `dirigent child send`, `dirigent report`): each message
 * starts a turn, each turn ends in a message. The send route counts the messages of a pair of sessions; once
 * `LOOP_AFTER` were delivered with no pause of `LOOP_WINDOW_MS` and no file changed in either session, the next is not
 * delivered: it is kept here, the sender is told so, and you release or drop it (the strip on both sessions' pages,
 * `dirigent holds`). A message with no sender — yours: the dashboard, a shell outside any session — is never counted.
 * The idea is novadeck's; none of its code is used.
 *
 * A guard against a loop by habit, not a boundary: an agent that leaves `from` out is never counted.
 *
 * state.db `message_threads`, one row per pair (`a < b`), schema v18, gone with either session (`purgeSessionRows`).
 */

/** This many delivered in a row: the next is held. */
export const LOOP_AFTER = 5;
/** A pause this long between two messages starts the count again. */
export const LOOP_WINDOW_MS = 10 * 60_000;
/** The most messages kept for one pair; more are refused. */
export const MAX_HELD = 10;
/** The same text from the same sender to the same session within this is answered as the first was, not sent twice. */
export const DUPLICATE_MS = 60_000;

export interface HeldMessage {
  id: string;
  from: string;
  to: string;
  text: string;
  /** When it was sent (ISO). */
  at: string;
}

interface Thread {
  /** Delivered since the count last started. */
  count: number;
  /** When the last message of the pair was sent (ISO); absent: none yet. */
  lastAt?: string;
  /** The last message, for telling a repeat: who sent it, its text's hash, when, and how it was answered. */
  last?: { from: string; hash: string; at: string; how?: SendHow };
  held: HeldMessage[];
}

const str = (v: unknown): v is string => typeof v === 'string';

function asHeld(v: unknown): HeldMessage | null {
  const o = v as Record<string, unknown> | null;
  return o && typeof o === 'object' && str(o.id) && str(o.from) && str(o.to) && str(o.text) && str(o.at)
    ? { id: o.id, from: o.from, to: o.to, text: o.text, at: o.at }
    : null;
}

/** A stored row, shape-checked (§5.5); one that doesn't fit counts as no thread. */
function asThread(v: unknown): Thread | null {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || typeof o.count !== 'number' || !Number.isInteger(o.count) || o.count < 0) return null;
  if (!Array.isArray(o.held)) return null;
  const held = o.held.map(asHeld);
  if (held.some((h) => !h)) return null;
  const t: Thread = { count: o.count, held: held as HeldMessage[] };
  if (o.lastAt !== undefined) {
    if (!str(o.lastAt) || Number.isNaN(Date.parse(o.lastAt))) return null;
    t.lastAt = o.lastAt;
  }
  const l = o.last as Record<string, unknown> | undefined;
  if (l !== undefined) {
    if (!l || typeof l !== 'object' || !str(l.from) || !str(l.hash) || !str(l.at)) return null;
    t.last = { from: l.from, hash: l.hash, at: l.at, ...(str(l.how) ? { how: l.how as SendHow } : {}) };
  }
  return t;
}

/** The pair's key: the smaller id first. */
export function pairOf(x: string, y: string): { a: string; b: string } {
  return x < y ? { a: x, b: y } : { a: y, b: x };
}

type Db = Parameters<Parameters<typeof tx>[0]>[0];

function read(d: Db, a: string, b: string): Thread {
  const row = d.prepare('SELECT data FROM message_threads WHERE a = ? AND b = ?').get(a, b) as { data: string } | undefined;
  return (row ? asThread(json.parse(row.data)) : null) ?? { count: 0, held: [] };
}

function write(d: Db, a: string, b: string, t: Thread): void {
  d.prepare('INSERT OR REPLACE INTO message_threads (a, b, data) VALUES (?, ?, ?)').run(a, b, JSON.stringify(t));
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

export type GateAnswer =
  /** Counted: send it. */
  | { kind: 'deliver' }
  /** Kept for the user, not sent. */
  | { kind: 'held' }
  /** `MAX_HELD` already wait for this pair: refused. */
  | { kind: 'full' }
  /** The same message again: answer as the first was answered. */
  | { kind: 'duplicate'; how: SendHow };

/**
 * A message from session `from` to session `to`: counted and let through, held, refused, or a repeat. One transaction
 * (§5.2), nothing awaited in it: `worked(sessionId, since)` must answer at once (`didWork` reads a file).
 *
 * The count starts again when the pair's last message is `LOOP_WINDOW_MS` old, or either session changed files since
 * it. While any message of the pair is held, every further one is held behind it (their order is kept), whatever
 * happened since: you release or drop them.
 */
export function threadGate(
  from: string,
  to: string,
  text: string,
  now: Date,
  worked: (sessionId: string, since: string) => boolean,
): GateAnswer {
  const { a, b } = pairOf(from, to);
  const at = now.toISOString();
  const hash = hashOf(text);
  return tx((d) => {
    const t = read(d, a, b);
    const l = t.last;
    if (l && l.from === from && l.hash === hash && now.getTime() - Date.parse(l.at) < DUPLICATE_MS)
      return { kind: 'duplicate', how: l.how ?? 'next-turn' } as const;
    if (t.held.length || t.count >= LOOP_AFTER) {
      const fresh =
        !t.held.length &&
        !!t.lastAt &&
        (now.getTime() - Date.parse(t.lastAt) >= LOOP_WINDOW_MS || worked(a, t.lastAt) || worked(b, t.lastAt));
      if (!fresh) {
        if (t.held.length >= MAX_HELD) return { kind: 'full' } as const;
        t.held.push({ id: randomUUID(), from, to, text, at });
        t.lastAt = at;
        t.last = { from, hash, at, how: 'loop-held' };
        write(d, a, b, t);
        return { kind: 'held' } as const;
      }
      t.count = 0;
    } else if (t.lastAt && now.getTime() - Date.parse(t.lastAt) >= LOOP_WINDOW_MS) {
      t.count = 0;
    }
    t.count++;
    t.lastAt = at;
    t.last = { from, hash, at };
    write(d, a, b, t);
    return { kind: 'deliver' } as const;
  });
}

/** How the message `threadGate` just let through was delivered: what a repeat of it is answered with. */
export function noteDelivered(from: string, to: string, text: string, how: SendHow): void {
  const { a, b } = pairOf(from, to);
  const hash = hashOf(text);
  tx((d) => {
    const t = read(d, a, b);
    if (t.last?.from !== from || t.last.hash !== hash) return;
    t.last.how = how;
    write(d, a, b, t);
  });
}

export interface PairHolds {
  a: string;
  b: string;
  messages: HeldMessage[];
}

/** Every pair with messages held, each oldest first. Changes nothing. */
export function allHolds(): PairHolds[] {
  const rows = withDb((d) => d.prepare('SELECT a, b, data FROM message_threads').all() as Array<{ a: string; b: string; data: string }>);
  const out: PairHolds[] = [];
  for (const r of rows) {
    const t = asThread(json.parse(r.data));
    if (t?.held.length) out.push({ a: r.a, b: r.b, messages: t.held });
  }
  return out;
}

/** How many messages are held between each session and any other (the Inbox: both sessions need you). */
export function heldCounts(): Map<string, number> {
  const out = new Map<string, number>();
  for (const h of allHolds()) for (const id of [h.a, h.b]) out.set(id, (out.get(id) ?? 0) + h.messages.length);
  return out;
}

/**
 * Take the pair's held messages to hand them over (oldest first) and start its count again: you looked, and said go
 * on. The caller sends each with no sender, outside this transaction; what it couldn't send it puts back (`putBack`).
 */
export function releaseHeld(x: string, y: string): HeldMessage[] {
  const { a, b } = pairOf(x, y);
  return tx((d) => {
    const t = read(d, a, b);
    if (!t.held.length) return [];
    const taken = t.held;
    write(d, a, b, { ...t, held: [], count: 0 });
    return taken;
  });
}

/** Released messages that could not be sent after all, held again in front of any that came since. */
export function putBack(x: string, y: string, messages: HeldMessage[]): void {
  if (!messages.length) return;
  const { a, b } = pairOf(x, y);
  tx((d) => {
    const t = read(d, a, b);
    write(d, a, b, { ...t, held: [...messages, ...t.held], count: Math.max(t.count, LOOP_AFTER) });
  });
}

/** Forget the pair's held messages (how many there were). The count stays: the next message is held again, unless the pair paused or worked. */
export function dropHeld(x: string, y: string): number {
  const { a, b } = pairOf(x, y);
  return tx((d) => {
    const t = read(d, a, b);
    if (!t.held.length) return 0;
    write(d, a, b, { ...t, held: [] });
    return t.held.length;
  });
}

/**
 * Whether a session changed files after `since`: a turn checkpoint taken later. A checkpoint is only kept when its
 * trees differ from the one before (checkpoint.ts drops one that changed nothing), so a later entry is a change.
 * `entries`: the session's checkpoints (`loadManifest(scopeHashForPaths(paths)).entries`).
 */
export function didWork(entries: ReadonlyArray<{ ts: string }>, since: string): boolean {
  const from = Date.parse(since);
  return entries.some((e) => Date.parse(e.ts) > from);
}
