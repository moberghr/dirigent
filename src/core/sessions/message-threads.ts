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
  last?: Last;
  held: HeldMessage[];
  /** The row as it was before the last message was let through, until that one is known sent (`noteFailed` puts it back). */
  undo?: { count: number; lastAt?: string; last?: Last };
  /** A release of the held messages is under way since then (ISO). */
  releasing?: string;
}
interface Last {
  from: string;
  hash: string;
  at: string;
  how?: SendHow;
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
  if (o.last !== undefined) {
    const last = asLast(o.last);
    if (!last) return null;
    t.last = last;
  }
  if (str(o.releasing) && !Number.isNaN(Date.parse(o.releasing))) t.releasing = o.releasing;
  // What a failed send goes back to: one off its shape is only forgotten (the failure then stays counted).
  const u = o.undo as Record<string, unknown> | undefined;
  if (u && typeof u === 'object' && typeof u.count === 'number' && Number.isInteger(u.count) && u.count >= 0) {
    const last = u.last === undefined ? undefined : asLast(u.last);
    if (last !== null && (u.lastAt === undefined || str(u.lastAt)))
      t.undo = { count: u.count, ...(str(u.lastAt) ? { lastAt: u.lastAt } : {}), ...(last ? { last } : {}) };
  }
  return t;
}

function asLast(v: unknown): Last | null {
  const l = v as Record<string, unknown> | null;
  if (!l || typeof l !== 'object' || !str(l.from) || !str(l.hash) || !str(l.at) || Number.isNaN(Date.parse(l.at))) return null;
  return { from: l.from, hash: l.hash, at: l.at, ...(str(l.how) ? { how: l.how as SendHow } : {}) };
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

const rowExists = (d: Db, a: string, b: string) => !!d.prepare('SELECT 1 FROM message_threads WHERE a = ? AND b = ?').get(a, b);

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
  /** The same message again: not sent twice. How the first went, and when it was sent. */
  | { kind: 'duplicate'; how: SendHow; at: string };

/**
 * A message from session `from` to session `to`: counted and let through, held, refused, or a repeat. One transaction
 * (§5.2), nothing awaited in it: `worked(sessionId, since)` must answer at once (`didWork` reads a file).
 *
 * What is counted is a change of direction: a message whose sender is not the one of the message before it. A
 * session that writes several times in a row (progress reports with no answer) is no loop, so those add nothing.
 * The count starts again, on every message, when the pair's last message is `LOOP_WINDOW_MS` old or either session
 * changed files since it — so work anywhere between two messages counts, not only before the one that would be held.
 * While any message of the pair is held, every further one is held behind it (their order is kept), whatever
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
      return { kind: 'duplicate', how: l.how ?? 'next-turn', at: l.at } as const;
    if (t.held.length) {
      if (t.held.length >= MAX_HELD) return { kind: 'full' } as const;
      return hold();
    }
    if (t.lastAt && (now.getTime() - Date.parse(t.lastAt) >= LOOP_WINDOW_MS || worked(a, t.lastAt) || worked(b, t.lastAt))) t.count = 0;
    const turns = l?.from !== from || t.count === 0;
    if (turns && t.count >= LOOP_AFTER) return hold();
    const before = { count: t.count, ...(t.lastAt ? { lastAt: t.lastAt } : {}), ...(l ? { last: l } : {}) };
    if (turns) t.count++;
    t.lastAt = at;
    t.last = { from, hash, at };
    t.undo = before;
    write(d, a, b, t);
    return { kind: 'deliver' } as const;

    function hold() {
      t.held.push({ id: randomUUID(), from, to, text, at });
      t.lastAt = at;
      t.last = { from, hash, at, how: 'loop-held' };
      delete t.undo;
      write(d, a, b, t);
      return { kind: 'held' } as const;
    }
  });
}

/** Whether the pair's last message is this one, let through and not yet known delivered. */
const pending = (t: Thread, from: string, hash: string) => t.last?.from === from && t.last.hash === hash && t.last.how === undefined;

/** How the message `threadGate` just let through was delivered: what a repeat of it is told. */
export function noteDelivered(from: string, to: string, text: string, how: SendHow): void {
  const { a, b } = pairOf(from, to);
  const hash = hashOf(text);
  tx((d) => {
    const t = read(d, a, b);
    if (!pending(t, from, hash)) return;
    t.last!.how = how;
    delete t.undo;
    write(d, a, b, t);
  });
}

/**
 * The message `threadGate` just let through was never sent (queueing it failed): as if it had not come. Without this
 * the sender's retry would be taken for a repeat and told "sent" with nothing sent, and the failure would count.
 */
export function noteFailed(from: string, to: string, text: string): void {
  const { a, b } = pairOf(from, to);
  const hash = hashOf(text);
  tx((d) => {
    const t = read(d, a, b);
    if (!pending(t, from, hash) || !t.undo) return;
    const { count, lastAt, last } = t.undo;
    const back: Thread = { count, held: t.held, ...(lastAt ? { lastAt } : {}), ...(last ? { last } : {}) };
    write(d, a, b, back);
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

/** A release that has not finished within this is taken to have died (dirigent web stopped): another may start. */
export const RELEASING_MS = 60_000;

/**
 * Start handing the pair's held messages over: the messages as they wait (oldest first), which stay in the row until
 * each is sent (`releasedOne`) — so a message that arrives meanwhile is held behind them, a Drop meanwhile is not
 * undone, and nothing is lost if dirigent web stops. `'busy'`: another release of the pair is under way.
 */
export function beginRelease(x: string, y: string, now: Date): HeldMessage[] | 'busy' {
  const { a, b } = pairOf(x, y);
  return tx((d) => {
    const t = read(d, a, b);
    if (!t.held.length) return [];
    if (t.releasing && now.getTime() - Date.parse(t.releasing) < RELEASING_MS) return 'busy' as const;
    write(d, a, b, { ...t, releasing: now.toISOString() });
    return t.held;
  });
}

/** Whether that message still waits (a Drop during the release took it: it is then not sent). */
export function stillHeld(x: string, y: string, id: string): boolean {
  const { a, b } = pairOf(x, y);
  return withDb((d) => read(d, a, b).held.some((m) => m.id === id));
}

/** A held message was handed over: it waits no longer. */
export function releasedOne(x: string, y: string, id: string): void {
  const { a, b } = pairOf(x, y);
  tx((d) => {
    const t = read(d, a, b);
    if (!t.held.some((m) => m.id === id)) return;
    write(d, a, b, { ...t, held: t.held.filter((m) => m.id !== id) });
  });
}

/**
 * The release is over. With none left the pair starts again — you looked, and said go on: the count is 0 and the
 * last message is forgotten (a message sent again right after is a new one, not a repeat of a held one).
 */
export function endRelease(x: string, y: string): void {
  const { a, b } = pairOf(x, y);
  tx((d) => {
    const t = read(d, a, b);
    if (!rowExists(d, a, b)) return; // a session of the pair was removed meanwhile: nothing to bring back
    const { releasing: _r, ...rest } = t;
    if (rest.held.length) return write(d, a, b, rest);
    const { last: _l, undo: _u, ...fresh } = rest;
    write(d, a, b, { ...fresh, count: 0 });
  });
}

/**
 * Forget the pair's held messages (how many there were). The count stays: the next message is held again, unless the
 * pair paused or worked. The last message is forgotten, so one sent again is not told "held" with nothing held.
 */
export function dropHeld(x: string, y: string): number {
  const { a, b } = pairOf(x, y);
  return tx((d) => {
    const t = read(d, a, b);
    if (!t.held.length) return 0;
    const { last: _l, undo: _u, ...rest } = t;
    write(d, a, b, { ...rest, held: [] });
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
