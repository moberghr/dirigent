import { describe, expect, it } from 'vitest';
import { chatItems, stripAnsi, type ChatMessage, type ChatRecord } from '../../../src/core/chat/chat-view.js';

/** A conversation in Dirigent's terms: records an adapter read, as items to draw, whatever the agent. */

/** Lines of a file, each 100 bytes long, the first at `from`. */
const page = (from: number, ...lines: ChatRecord[][]): ChatMessage[] => lines.map((records, i) => ({ at: from + i * 100, records }));

const call = (id: string, name = 'Bash'): ChatRecord => ({ kind: 'tool', id, name, input: { x: 1 } });
const result = (toolId: string, text: string, isError = false): ChatRecord => ({ kind: 'tool-result', toolId, text, isError });

describe('chatItems', () => {
  it('gives every record an item in order, each with its own key', () => {
    const records: ChatRecord[] = [
      { kind: 'picture', mediaType: 'image/png', data: 'AAAA' },
      { kind: 'you', text: 'Fix the login bug' },
      { kind: 'thinking', text: 'hm' },
      { kind: 'text', text: 'On it.' },
      { kind: 'command', text: '!npm test' },
      { kind: 'command-output', text: 'ok', isError: false },
      { kind: 'notice', text: 'Interrupted' },
      { kind: 'raw', label: 'something_new', raw: { a: 1 } },
    ];
    const items = chatItems(page(0, records.slice(0, 2), records.slice(2, 4), records.slice(4)));
    expect(items).toEqual(records.map((r) => ({ ...r, key: expect.any(String) })));
    expect(new Set(items.map((i) => i.key)).size).toBe(records.length);
  });

  it('puts each result with its call, whatever the tool and in whatever order they end', () => {
    const items = chatItems(
      page(0, [call('t1', 'SomeNewTool')], [call('t2')], [result('t2', 'second', true)], [result('t1', 'first')], [call('t3')]),
    );
    expect(items).toMatchObject([
      { kind: 'tool', name: 'SomeNewTool', input: { x: 1 }, result: { text: 'first', isError: false } },
      { kind: 'tool', id: 't2', result: { text: 'second', isError: true } },
      { kind: 'tool', id: 't3', result: null }, // still runs
    ]);
    expect(items).toHaveLength(3);
  });

  it('a call that went on in the background: how that ended, once it is said; the notice stays too', () => {
    const began: ChatRecord = { kind: 'tool-result', toolId: 't1', text: 'Started', isError: false, background: true };
    const lines = [[call('t1')], [began], [{ kind: 'text', text: 'Meanwhile' } as const]];
    const [running] = chatItems(page(0, ...lines));
    expect(running).toMatchObject({ kind: 'tool', result: { background: true } });
    expect(running).not.toHaveProperty('ended');
    const over: ChatRecord = { kind: 'notice', text: '"npm test" failed', ended: { toolId: 't1', is: 'failed' } };
    const items = chatItems(page(0, ...lines, [over]));
    expect(items[0]).toMatchObject({ kind: 'tool', ended: 'failed' });
    expect(items.at(-1)).toMatchObject({ kind: 'notice', text: '"npm test" failed' });
    // Its call is on a page that isn't loaded.
    expect(chatItems(page(0, [over]))).toMatchObject([{ kind: 'notice' }]);
  });

  it('each says when its message was written, where that is known', () => {
    const time = '2026-12-24T09:15:00.000Z';
    const [first, second, third] = chatItems([
      { at: 0, time, records: [{ kind: 'you', text: 'Hi' }, call('t1')] },
      { at: 100, records: [{ kind: 'text', text: 'Hello' }] },
    ]);
    expect([first.time, second.time]).toEqual([time, time]);
    expect(third).not.toHaveProperty('time');
  });

  it('a call you refused says so', () => {
    const [refused, failed] = chatItems(
      page(
        0,
        [call('t1'), call('t2')],
        [{ kind: 'tool-result', toolId: 't1', text: 'no', isError: true, denied: true }],
        [result('t2', 'no', true)],
      ),
    );
    expect(refused).toMatchObject({ result: { text: 'no', isError: true, denied: true } });
    expect(failed).toMatchObject({ result: { text: 'no', isError: true } });
    expect((failed as { result: object }).result).not.toHaveProperty('denied');
  });

  it('keeps a result whose call is on a page not loaded, and pairs it once that page is there', () => {
    const newest = page(1000, [result('t1', 'done', true)], [{ kind: 'text', text: 'That failed.' }]);
    const alone = chatItems(newest);
    expect(alone).toMatchObject([
      { kind: 'tool-result', toolId: 't1', text: 'done', isError: true },
      { kind: 'text', text: 'That failed.' },
    ]);
    const both = chatItems([...page(0, [call('t1')]), ...newest]);
    expect(both).toMatchObject([
      { kind: 'tool', id: 't1', result: { text: 'done', isError: true } },
      { kind: 'text', text: 'That failed.' },
    ]);
  });

  it('keeps every key when older pages are put in front', () => {
    const newest = page(1000, [{ kind: 'you', text: 'a' }], [{ kind: 'text', text: 'b' }, call('t9')]);
    const before = chatItems(newest).map((i) => i.key);
    const older = page(0, [{ kind: 'you', text: 'x' }], [{ kind: 'text', text: 'y' }]);
    expect(chatItems([...older, ...newest]).map((i) => i.key)).toEqual([expect.any(String), expect.any(String), ...before]);
  });

  it('a call without an id is its own card, and no result is taken for its', () => {
    const items = chatItems(page(0, [call('')], [call('')], [result('', 'whose?')]));
    expect(items).toMatchObject([
      { kind: 'tool', result: null },
      { kind: 'tool', result: null },
      { kind: 'tool-result', text: 'whose?' },
    ]);
    expect(new Set(items.map((i) => i.key)).size).toBe(3);
  });

  it('leaves the messages it was given as they are', () => {
    const messages = page(0, [call('t1')], [result('t1', 'done')]);
    const copy = structuredClone(messages);
    chatItems(messages);
    expect(messages).toEqual(copy);
  });
});

describe('stripAnsi', () => {
  it('takes out colours and links of a terminal', () => {
    expect(stripAnsi('\u001b[1;31mred\u001b[0m \u001b]8;;http://x\u0007link\u001b]8;;\u0007')).toBe('red link');
  });
});
