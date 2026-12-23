import { beforeEach, describe, expect, it } from 'vitest';
import {
  allHolds,
  beginRelease,
  didWork,
  dropHeld,
  DUPLICATE_MS,
  endRelease,
  heldCounts,
  LOOP_AFTER,
  LOOP_WINDOW_MS,
  MAX_HELD,
  noteDelivered,
  noteFailed,
  releasedOne,
  RELEASING_MS,
  stillHeld,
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
const texts = () => (allHolds()[0]?.messages ?? []).map((m) => m.text);

// Each test from no threads: the pairs every session of this file's own temp database has.
beforeEach(() => withDb((d) => ['a', 'b', 'c', 'd'].forEach((id) => purgeSessionRows(d, id))));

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
    expect(threadGate('b', 'a', 'later', at(LOOP_AFTER * 60_000 + LOOP_WINDOW_MS), idle).kind).toBe('deliver');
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

  it('work anywhere between two messages counts, not only before the one that would be held (a coordinator and a child that works)', () => {
    // The child (b) changes files in every round; its checkpoint is taken after its report, before the next step.
    const checkpoints: number[] = [];
    const worked = (id: string, since: string) => id === 'b' && checkpoints.some((ts) => ts > Date.parse(since));
    const got: string[] = [];
    for (let round = 0; round < 6; round++) {
      const t = round * 180_000;
      got.push(threadGate('a', 'b', `step ${round}`, at(t), worked).kind);
      got.push(threadGate('b', 'a', `done ${round}`, at(t + 120_000), worked).kind);
      checkpoints.push(T0 + t + 125_000);
    }
    expect(got).toEqual(Array<string>(12).fill('deliver'));
    // The same rounds with no file changed are a loop.
    withDb((d) => purgeSessionRows(d, 'a'));
    expect(volley(12).slice(LOOP_AFTER)).toEqual(Array<string>(12 - LOOP_AFTER).fill('held'));
  });

  it('only a change of direction is counted: one session writing many times in a row is no loop', () => {
    const got = Array.from({ length: 12 }, (_, i) => threadGate('b', 'a', `progress ${i}`, at(i * 30_000), idle).kind);
    expect(got).toEqual(Array<string>(12).fill('deliver'));
    expect(allHolds()).toEqual([]);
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

  it('the same text from the same sender within a minute is a repeat: how the first went, and when it was sent', () => {
    expect(threadGate('a', 'b', 'hello', at(0), idle).kind).toBe('deliver');
    // Before the first is known delivered: as "next turn".
    expect(threadGate('a', 'b', 'hello', at(1_000), idle)).toEqual({ kind: 'duplicate', how: 'next-turn', at: at(0).toISOString() });
    noteDelivered('a', 'b', 'hello', 'typed');
    expect(threadGate('a', 'b', 'hello', at(2_000), idle)).toEqual({ kind: 'duplicate', how: 'typed', at: at(0).toISOString() });
    // Not a repeat: the other sender, or later.
    expect(threadGate('b', 'a', 'hello', at(3_000), idle).kind).toBe('deliver');
    expect(threadGate('a', 'b', 'hello', at(3_000 + DUPLICATE_MS), idle).kind).toBe('deliver');
  });

  it('a message that could not be sent is as if it had not come: the retry is sent, and the failure is not counted', () => {
    volley(LOOP_AFTER - 1);
    const t = (LOOP_AFTER - 1) * 60_000;
    const sender = (LOOP_AFTER - 1) % 2 ? 'b' : 'a';
    const other = sender === 'a' ? 'b' : 'a';
    expect(threadGate(sender, other, 'did it arrive?', at(t), idle).kind).toBe('deliver');
    noteFailed(sender, other, 'did it arrive?');
    // Not a repeat told "queued" with nothing queued, and still the fifth, not the sixth.
    expect(threadGate(sender, other, 'did it arrive?', at(t + 5_000), idle).kind).toBe('deliver');
    noteDelivered(sender, other, 'did it arrive?', 'typed');
    // Once known sent, a failure report for it changes nothing.
    noteFailed(sender, other, 'did it arrive?');
    expect(threadGate(sender, other, 'did it arrive?', at(t + 6_000), idle).kind).toBe('duplicate');
  });

  it('a held message sent again is answered as held, and is not held twice', () => {
    volley(LOOP_AFTER);
    expect(threadGate('b', 'a', 'again?', at(LOOP_AFTER * 60_000), idle).kind).toBe('held');
    expect(threadGate('b', 'a', 'again?', at(LOOP_AFTER * 60_000 + 5_000), idle)).toMatchObject({ kind: 'duplicate', how: 'loop-held' });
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
  const NOW = at(60 * 60_000);
  const first = `message ${LOOP_AFTER}`;
  const second = `message ${LOOP_AFTER + 1}`;

  it('a release hands them over one by one: each waits until it is sent, and the pair starts again when none is left', () => {
    volley(LOOP_AFTER + 2);
    const waiting = beginRelease('b', 'a', NOW);
    if (waiting === 'busy') throw new Error('busy');
    expect(waiting.map((m) => m.text)).toEqual([first, second]);
    // Still in the row: nothing is lost if dirigent web stops here.
    expect(texts()).toEqual([first, second]);
    releasedOne('a', 'b', waiting[0].id);
    expect(texts()).toEqual([second]);
    releasedOne('a', 'b', waiting[1].id);
    endRelease('a', 'b');
    expect(allHolds()).toEqual([]);
    expect(beginRelease('a', 'b', NOW)).toEqual([]);
    expect(volley(1, LOOP_AFTER + 2)).toEqual(['deliver']);
  });

  it('a message that comes during a release is held behind the others, never delivered ahead of them', () => {
    volley(LOOP_AFTER + 2);
    const waiting = beginRelease('a', 'b', NOW);
    if (waiting === 'busy') throw new Error('busy');
    releasedOne('a', 'b', waiting[0].id);
    expect(threadGate('a', 'b', 'meanwhile', NOW, () => true).kind).toBe('held');
    releasedOne('a', 'b', waiting[1].id);
    endRelease('a', 'b');
    // It still waits, and so the pair is still held.
    expect(texts()).toEqual(['meanwhile']);
    expect(threadGate('b', 'a', 'and then', at(61 * 60_000), idle).kind).toBe('held');
  });

  it('what could not be sent stays held, in its place', () => {
    volley(LOOP_AFTER + 2);
    const waiting = beginRelease('a', 'b', NOW);
    if (waiting === 'busy') throw new Error('busy');
    releasedOne('a', 'b', waiting[0].id);
    endRelease('a', 'b');
    expect(texts()).toEqual([second]);
    expect(volley(1, LOOP_AFTER + 2)).toEqual(['held']);
  });

  it('one release of a pair at a time; one that died is taken over after a minute', () => {
    volley(LOOP_AFTER + 1);
    expect(beginRelease('a', 'b', NOW)).toHaveLength(1);
    expect(beginRelease('a', 'b', new Date(NOW.getTime() + 1_000))).toBe('busy');
    expect(beginRelease('a', 'b', new Date(NOW.getTime() + RELEASING_MS))).toHaveLength(1);
    endRelease('a', 'b');
    expect(beginRelease('a', 'b', new Date(NOW.getTime() + RELEASING_MS + 1))).toHaveLength(1);
  });

  it('a release with nothing held changes nothing: the count goes on', () => {
    volley(LOOP_AFTER);
    expect(beginRelease('a', 'b', NOW)).toEqual([]);
    endRelease('a', 'b');
    // The next is the one too many still.
    expect(volley(1, LOOP_AFTER)).toEqual(['held']);
  });

  it('a drop during a release is not undone: what it took is not sent and does not come back', () => {
    volley(LOOP_AFTER + 2);
    const waiting = beginRelease('a', 'b', NOW);
    if (waiting === 'busy') throw new Error('busy');
    expect(dropHeld('a', 'b')).toBe(2);
    expect(stillHeld('a', 'b', waiting[0].id)).toBe(false);
    releasedOne('a', 'b', waiting[0].id);
    endRelease('a', 'b');
    expect(allHolds()).toEqual([]);
  });

  it('a session removed during a release leaves no row behind', () => {
    volley(LOOP_AFTER + 1);
    const waiting = beginRelease('a', 'b', NOW);
    if (waiting === 'busy') throw new Error('busy');
    withDb((d) => purgeSessionRows(d, 'b'));
    releasedOne('a', 'b', waiting[0].id);
    endRelease('a', 'b');
    expect(withDb((d) => d.prepare('SELECT a, b FROM message_threads').all())).toEqual([]);
  });

  it('drop forgets them; the count stays, so the next is held again — and it is a new message, not a repeat of a held one', () => {
    volley(LOOP_AFTER + 2);
    expect(dropHeld('a', 'b')).toBe(2);
    expect(dropHeld('a', 'b')).toBe(0);
    expect(allHolds()).toEqual([]);
    // The last held text again, within the minute: held anew (one waits), not "held" with nothing held.
    const sender = (LOOP_AFTER + 1) % 2 ? 'b' : 'a';
    expect(threadGate(sender, sender === 'a' ? 'b' : 'a', second, at((LOOP_AFTER + 1) * 60_000 + 5_000), idle).kind).toBe('held');
    expect(texts()).toEqual([second]);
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
