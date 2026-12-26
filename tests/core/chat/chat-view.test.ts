import { describe, expect, it } from 'vitest';
import { chatItems, stripAnsi, UNSEEN, type ChatMessage, type ChatRecord } from '../../../src/core/chat/chat-view.js';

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

  it('your command stands before what it did, also where its line was written after that', () => {
    const at = (s: number) => `2026-12-24T09:15:0${s}.000Z`;
    const compacted: ChatRecord = { kind: 'notice', text: 'Conversation compacted' };
    const command: ChatRecord = { kind: 'command', text: '/compact' };
    const said = (...lines: Array<[time: string | undefined, record: ChatRecord]>) =>
      chatItems(lines.map(([time, r], i) => ({ at: i, ...(time && { time }), records: [r] }))).map((i) => (i as { text: string }).text);
    const mango: ChatRecord = { kind: 'text', text: 'mango' };
    expect(said([at(1), mango], [at(7), compacted], [at(2), command])).toEqual(['mango', '/compact', 'Conversation compacted']);
    // Only what the program said by itself, and only where both say when.
    expect(said([at(7), mango], [at(2), command])).toEqual(['mango', '/compact']);
    expect(said([at(1), compacted], [at(2), command])).toEqual(['Conversation compacted', '/compact']);
    expect(said([undefined, compacted], [at(2), command])).toEqual(['Conversation compacted', '/compact']);
    expect(said([at(7), compacted], [undefined, command])).toEqual(['Conversation compacted', '/compact']);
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

describe('UNSEEN', () => {
  const unseen = (text: string) => [...text.matchAll(UNSEEN)].map((m) => m[0].codePointAt(0)!.toString(16));

  it('is every character that is drawn as nothing, turns the text around, or ends a line only for a program', () => {
    for (const c of [
      ...['\u00ad', '\u034f', '\u061c', '\u115f', '\u17b4', '\u180e', '\u200b', '\u200e', '\u202e', '\u2060', '\u2067', '\u3164'],
      ...['\ufeff', '\uffa0', '\u{e0001}', '\u{e0041}', '\u{e007f}', '\u{e0100}', '\u2028', '\u2029', '\u0085', '\r'],
      // Controls: whether one is drawn as a box or as nothing depends on the font.
      ...['\u0000', '\u0007', '\u0008', '\u000b', '\u000c', '\u001b', '\u001d', '\u007f'],
    ])
      expect(unseen(`a${c}b`), c.codePointAt(0)!.toString(16)).toEqual([c.codePointAt(0)!.toString(16)]);
    // Where they shape nothing, the ones that join or say what an emoji looks like are nothing too.
    expect(unseen('a\u200db \u0444\u200d\u0439 \u200c x\ufe0f 8\ufe0f')).toEqual(['200d', '200d', '200c', 'fe0f', 'fe0f']);
    expect(unseen('\u0645\u200d\u200d\u0645')).toEqual(['200d', '200d']);
    // Between two that join, not after one: a sign of several scripts, a Persian letter before a Latin one.
    expect(unseen('\u02bc\u200db \u0645\u200cb')).toEqual(['200d', '200c']);
    // Letters no script joins, and emoji held apart.
    expect(unseen('か\u200dな 가\u200c나 א\u200dב \u{1f600}\u200c\u{1f600}')).toEqual(['200d', '200c', '200d', '200c']);
  });

  it('is nothing of a text you can read: accents, other letters, emoji, a line’s end', () => {
    for (const text of [
      'a\tb\r\nc\n',
      'e\u0301 š ありがとう שלום',
      // Persian and Hindi join their letters with them.
      '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645',
      '\u0915\u094d\u200d\u0937',
      // A woman at a computer, a heart on fire, a key, a sign.
      '\u{1f469}\u{1f3fd}\u200d\u{1f4bb} \u2764\ufe0f\u200d\u{1f525} 1\ufe0f\u20e3 \u2714\ufe0f \u{1f1ed}\u{1f1f7}',
    ])
      expect(unseen(text), JSON.stringify(text)).toEqual([]);
  });
});

describe('stripAnsi', () => {
  it('takes out colours and links of a terminal', () => {
    expect(stripAnsi('\u001b[1;31mred\u001b[0m \u001b]8;;http://x\u0007link\u001b]8;;\u0007')).toBe('red link');
  });
});
