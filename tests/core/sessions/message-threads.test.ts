import { beforeEach, describe, expect, it } from 'vitest';
import {
  allHolds,
  didWork,
  dropHeld,
  DUPLICATE_MS,
  heldCounts,
  LOOP_AFTER,
  LOOP_WINDOW_MS,
  MAX_HELD,
  noteDelivered,
  putBack,
  releaseHeld,
  threadGate,
} from '../../../src/core/sessions/message-threads.js';
import { purgeSessionRows, withDb } from '../../../src/core/platform/db.js';

/** Messages between two sessions' agents: counted, and held once they only write to each other (state.db, own temp HOME). */

const T0 = Date.parse('2026-12-22T10:00:00Z');
const at = (ms: number) => new Date(T0 + ms);
const idle = () => false;
/** `n` messages a ↔ b, a minute apart, each a new text. What each got. */
function volley(n: number, from = 0, worked: (id: string, since: string) => boolean = idle) {
  return Array.from({ length: n }, (_, i) => {
    const k = from + i;
    return threadGate(k % 2 ? 'b' : 'a', k % 2 ? 'a' : 'b', `message ${k}`, at(k * 60_000), worked).kind;
  });
}

// Each test from no threads: the pairs every session of this file's own temp database has.
beforeEach(() => withDb((d) => purgeAll(d)));
function purgeAll(d: Parameters<typeof purgeSessionRows>[0]): void {
  for (const id of ['a', 'b', 'c', 'd']) purgeSessionRows(d, id);
}

describe('threadGate', () => {
  it(`lets ${LOOP_AFTER} through and holds the next, in the order sent`, () => {
    expect(volley(LOOP_AFTER + 2)).toEqual([...Array<string>(LOOP_AFTER).fill('deliver'), 'held', 'held']);
    const [pair] = allHolds();
    expect(pair).toMatchObject({ a: 'a', b: 'b' });
    expect(pair.messages.map((m) => [m.from, m.to, m.text])).toEqual([
      ['b', 'a', `message ${LOOP_AFTER}`],
      ['a', 'b', `message ${LOOP_AFTER + 1}`],
    ]);
    expect(heldCounts()).toEqual(
      new Map([
        ['a', 2],
        ['b', 2],
      ]),
    );
  });

  it('a pause of the window between two messages starts the count again', () => {
    expect(volley(LOOP_AFTER)).not.toContain('held');
    expect(threadGate('a', 'b', 'later', at(LOOP_AFTER * 60_000 + LOOP_WINDOW_MS), idle).kind).toBe('deliver');
    expect(allHolds()).toEqual([]);
  });

  it('either session changing files since the last message starts the count again; it is asked with that time', () => {
    volley(LOOP_AFTER);
    const asked: Array<[string, string]> = [];
    const worked = (id: string, since: string) => (asked.push([id, since]), id === 'b');
    expect(volley(1, LOOP_AFTER, worked)).toEqual(['deliver']);
    expect(asked).toEqual([
      ['a', at((LOOP_AFTER - 1) * 60_000).toISOString()],
      ['b', at((LOOP_AFTER - 1) * 60_000).toISOString()],
    ]);
    // Counted from one again: four more go through, the fifth after it is held.
    expect(volley(LOOP_AFTER, LOOP_AFTER + 1)).toEqual([...Array<string>(LOOP_AFTER - 1).fill('deliver'), 'held']);
  });

  it('while one is held, every further one is held behind it, whatever happened since', () => {
    volley(LOOP_AFTER + 1);
    expect(threadGate('a', 'b', 'after a long pause', at(10 * LOOP_WINDOW_MS), () => true).kind).toBe('held');
    expect(allHolds()[0].messages).toHaveLength(2);
  });

  it(`refuses once ${MAX_HELD} are held, keeping those`, () => {
    expect(volley(LOOP_AFTER + MAX_HELD + 1).slice(-2)).toEqual(['held', 'full']);
    expect(allHolds()[0].messages).toHaveLength(MAX_HELD);
  });

  it('the same text from the same sender within a minute is a repeat, answered as the first was', () => {
    expect(threadGate('a', 'b', 'hello', at(0), idle).kind).toBe('deliver');
    // Before the first is known delivered: as "next turn".
    expect(threadGate('a', 'b', 'hello', at(1_000), idle)).toEqual({ kind: 'duplicate', how: 'next-turn' });
    noteDelivered('a', 'b', 'hello', 'typed');
    expect(threadGate('a', 'b', 'hello', at(2_000), idle)).toEqual({ kind: 'duplicate', how: 'typed' });
    // Not a repeat: the other sender, or later.
    expect(threadGate('b', 'a', 'hello', at(3_000), idle).kind).toBe('deliver');
    expect(threadGate('a', 'b', 'hello', at(3_000 + DUPLICATE_MS), idle).kind).toBe('deliver');
  });

  it('a held message sent again is answered as held, and is not held twice', () => {
    volley(LOOP_AFTER);
    expect(threadGate('b', 'a', 'again?', at(LOOP_AFTER * 60_000), idle).kind).toBe('held');
    expect(threadGate('b', 'a', 'again?', at(LOOP_AFTER * 60_000 + 5_000), idle)).toEqual({ kind: 'duplicate', how: 'loop-held' });
    expect(allHolds()[0].messages).toHaveLength(1);
  });

  it('pairs are counted apart, whichever way round they are named', () => {
    volley(LOOP_AFTER);
    expect(threadGate('a', 'c', 'hi', at(LOOP_AFTER * 60_000), idle).kind).toBe('deliver');
    expect(threadGate('b', 'a', 'more', at(LOOP_AFTER * 60_000), idle).kind).toBe('held');
  });

  it('a stored row that is off its shape counts as no thread', () => {
    withDb((d) => d.prepare('INSERT INTO message_threads (a, b, data) VALUES (?, ?, ?)').run('a', 'b', '{"count":"many","held":[{}]}'));
    expect(allHolds()).toEqual([]);
    expect(threadGate('a', 'b', 'hi', at(0), idle).kind).toBe('deliver');
  });
});

describe('release and drop', () => {
  it('release takes them in order and starts the count again', () => {
    volley(LOOP_AFTER + 2);
    expect(releaseHeld('b', 'a').map((m) => m.text)).toEqual([`message ${LOOP_AFTER}`, `message ${LOOP_AFTER + 1}`]);
    expect(allHolds()).toEqual([]);
    expect(releaseHeld('a', 'b')).toEqual([]);
    expect(volley(1, LOOP_AFTER + 2)).toEqual(['deliver']);
  });

  it('what could not be sent is put back in front, and the pair is held again', () => {
    volley(LOOP_AFTER + 2);
    const taken = releaseHeld('a', 'b');
    putBack('a', 'b', taken.slice(1));
    expect(allHolds()[0].messages.map((m) => m.text)).toEqual([`message ${LOOP_AFTER + 1}`]);
    expect(volley(1, LOOP_AFTER + 2)).toEqual(['held']);
  });

  it('drop forgets them; the count stays, so the next is held again', () => {
    volley(LOOP_AFTER + 2);
    expect(dropHeld('a', 'b')).toBe(2);
    expect(dropHeld('a', 'b')).toBe(0);
    expect(allHolds()).toEqual([]);
    expect(volley(1, LOOP_AFTER + 2)).toEqual(['held']);
  });

  it('a removed session takes its threads with it, on either side', () => {
    volley(LOOP_AFTER + 1);
    threadGate('c', 'a', 'hi', at(0), idle);
    threadGate('c', 'd', 'hi', at(0), idle);
    withDb((d) => purgeSessionRows(d, 'a'));
    expect(withDb((d) => d.prepare('SELECT a, b FROM message_threads').all())).toEqual([{ a: 'c', b: 'd' }]);
  });
});

describe('didWork', () => {
  it('a checkpoint taken after it is a change (one is only kept when the trees differ); one at or before is not', () => {
    const since = '2026-12-22T10:00:00.000Z';
    expect(didWork([], since)).toBe(false);
    expect(didWork([{ ts: '2026-12-22T09:59:59.000Z' }, { ts: since }], since)).toBe(false);
    expect(didWork([{ ts: '2026-12-22T10:00:01.000Z' }], since)).toBe(true);
  });
});
