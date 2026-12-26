import { describe, expect, it } from 'vitest';
import { inOrder } from '../../../src/core/chat/chat-order.js';

/** One after the other per session, as their requests came; what came behind a refused one is refused with it. */

type Result = { ok: true; how: string } | { ok: false; status: 409 | 502; error: string };

/** A message on its way: it is sent when its turn comes, and stays on its way until the test says what became of it. */
function message(id: string, name: string, order: string[]) {
  let settle!: (r: Result) => void;
  let fail!: (err: Error) => void;
  const became = new Promise<Result>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  const result = inOrder(id, () => {
    order.push(name);
    return became;
  });
  return { result, settle, fail };
}
const sent: Result = { ok: true, how: 'sent' };
const refused: Result = { ok: false, status: 502, error: 'its agent could not be started' };
const behind = (why: string) => ({
  ok: false,
  status: 409,
  error: `not sent, because a message before it was refused: “${why}”`,
});
/** Long enough for whatever could go on now to have gone on. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('inOrder', () => {
  it('one goes on only once the one before it is there; another session does not wait for it', async () => {
    const order: string[] = [];
    const a = message('s', 'a', order);
    const b = message('s', 'b', order);
    const other = message('other', 'other', order);
    await settled();
    expect(order).toEqual(['a', 'other']);
    b.settle(sent); // it isn't its turn yet
    other.settle(sent);
    await settled();
    expect(order).toEqual(['a', 'other']);
    a.settle(sent);
    expect(await Promise.all([a.result, b.result])).toEqual([sent, sent]);
    expect(order).toEqual(['a', 'other', 'b']);
  });

  it('refused, those that came behind it meanwhile are refused with it, each with the reason of the first, and never sent', async () => {
    const order: string[] = [];
    const a = message('s', 'a', order);
    const b = message('s', 'b', order);
    const c = message('s', 'c', order);
    a.settle(refused);
    expect(await a.result).toEqual(refused);
    expect([await b.result, await c.result]).toEqual([behind(refused.error), behind(refused.error)]);
    expect(order).toEqual(['a']);
  });

  it('one that comes once the refusal is known goes on by itself', async () => {
    const order: string[] = [];
    const a = message('s', 'a', order);
    const b = message('s', 'b', order);
    a.settle(refused);
    await b.result;
    await settled();
    const c = message('s', 'c', order);
    c.settle(sent);
    expect(await c.result).toEqual(sent);
    expect(order).toEqual(['a', 'c']);
  });

  it('one that fails is told so itself, and holds up nobody: those behind it are refused with its words', async () => {
    const order: string[] = [];
    const a = message('s', 'a', order);
    const b = message('s', 'b', order);
    a.fail(new Error('database is locked'));
    await expect(a.result).rejects.toThrow('database is locked');
    expect(await b.result).toEqual(behind('database is locked'));
    await settled();
    const c = message('s', 'c', order);
    c.settle(sent);
    expect(await c.result).toEqual(sent);
  });
});
