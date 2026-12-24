import { describe, expect, it } from 'vitest';
import { chatActFrom, chatFormFrom, chatQueryFrom, chatSettingFrom } from '../../../src/core/chat/chat-requests.js';

/** What a page asks of an agent in Chat, off the wire (core/chat/chat-requests.ts): one of the things named, or nothing. */

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
const NO_ID = [undefined, null, 7, '', ' ', 'a b', '../../x', 'a/b', 'x'.repeat(129), ['b1'], { id: 'b1' }];
const NO_UUID = [...NO_ID, 'b1', `${ID}.jsonl`, `${ID} `];

describe('a question', () => {
  it('one of those there are, and nothing that came beside it', () => {
    for (const ask of ['context', 'usage', 'mcp', 'rules'] as const) expect(chatQueryFrom({ ask, more: 'x', query: 'y' })).toEqual({ ask });
    expect(chatQueryFrom({ ask: 'files', query: 'src/a b', taskId: 'b1' })).toEqual({ ask: 'files', query: 'src/a b' });
    expect(chatQueryFrom({ ask: 'files', query: '' })).toEqual({ ask: 'files', query: '' });
    expect(chatQueryFrom({ ask: 'output', taskId: 'b1_x-2' })).toEqual({ ask: 'output', taskId: 'b1_x-2' });
    expect(chatQueryFrom({ ask: 'rewind', messageId: ID, dry_run: false })).toEqual({ ask: 'rewind', messageId: ID });
  });

  it('anything else is none', () => {
    for (const ask of ['get_settings', 'initialize', 'settings', 'toString', '__proto__', '', undefined, null, 7, ['context'], { a: 1 }])
      expect(chatQueryFrom({ ask }), String(ask)).toBeNull();
    for (const body of [undefined, null, 'context', 7, [], [{ ask: 'context' }]]) expect(chatQueryFrom(body)).toBeNull();
    for (const query of [undefined, 7, 'x'.repeat(501), 'a\nb', 'a\u0000']) expect(chatQueryFrom({ ask: 'files', query })).toBeNull();
    for (const taskId of NO_ID) expect(chatQueryFrom({ ask: 'output', taskId }), String(taskId)).toBeNull();
    for (const messageId of NO_UUID) expect(chatQueryFrom({ ask: 'rewind', messageId }), String(messageId)).toBeNull();
  });
});

describe('an act', () => {
  it('one of those there are, and nothing that came beside it', () => {
    expect(chatActFrom({ do: 'stop-task', taskId: 'b1', toolId: 'x' })).toEqual({ do: 'stop-task', taskId: 'b1' });
    expect(chatActFrom({ do: 'background', toolId: 'toolu_1' })).toEqual({ do: 'background', toolId: 'toolu_1' });
    expect(chatActFrom({ do: 'take-back', messageId: ID })).toEqual({ do: 'take-back', messageId: ID });
    expect(chatActFrom({ do: 'rewind', messageId: ID, ask: 'rewind' })).toEqual({ do: 'rewind', messageId: ID });
    expect(chatActFrom({ do: 'mcp-reconnect', server: 'my tools' })).toEqual({ do: 'mcp-reconnect', server: 'my tools' });
    expect(chatActFrom({ do: 'mcp-toggle', server: 'x', on: false, config: {} })).toEqual({ do: 'mcp-toggle', server: 'x', on: false });
  });

  it('anything else is none', () => {
    for (const act of ['set_permission_mode', 'mcp-add', 'bypassPermissions', 'interrupt', 'constructor', '', undefined, null, 7])
      expect(chatActFrom({ do: act, taskId: 'b1', toolId: 'b1', messageId: ID, server: 'x', on: true }), String(act)).toBeNull();
    for (const id of NO_ID) {
      expect(chatActFrom({ do: 'stop-task', taskId: id }), String(id)).toBeNull();
      expect(chatActFrom({ do: 'background', toolId: id }), String(id)).toBeNull();
    }
    for (const messageId of NO_UUID) {
      expect(chatActFrom({ do: 'take-back', messageId }), String(messageId)).toBeNull();
      expect(chatActFrom({ do: 'rewind', messageId }), String(messageId)).toBeNull();
    }
    for (const server of [undefined, 7, '', ' ', 'x'.repeat(201), 'a\nb']) {
      expect(chatActFrom({ do: 'mcp-reconnect', server }), String(server)).toBeNull();
      expect(chatActFrom({ do: 'mcp-toggle', server, on: true }), String(server)).toBeNull();
    }
    for (const on of [undefined, 'true', 1, null]) expect(chatActFrom({ do: 'mcp-toggle', server: 'x', on }), String(on)).toBeNull();
  });
});

describe('a setting', () => {
  it('a model, a mode or an effort, exactly one of them', () => {
    expect(chatSettingFrom({ model: 'opus' })).toEqual({ model: 'opus' });
    expect(chatSettingFrom({ mode: 'plan', x: 1 })).toEqual({ mode: 'plan' });
    expect(chatSettingFrom({ effort: 'high' })).toEqual({ effort: 'high' });
    for (const odd of [
      {},
      null,
      [],
      'opus',
      { model: '' },
      { mode: 7 },
      { effort: ' ' },
      { model: 'x', mode: 'y' },
      { model: 'x', effort: 'high' },
    ])
      expect(chatSettingFrom(odd), JSON.stringify(odd)).toBeNull();
    expect(chatSettingFrom({ model: 'x'.repeat(201) })).toBeNull();
  });
});

describe("a form's values", () => {
  it('texts, numbers, yes or no, and lists of texts; nothing deeper', () => {
    const values = { a: 'x', b: 1.5, c: false, d: ['x', 'y'], e: '' };
    expect(chatFormFrom(values)).toEqual(values);
    expect(chatFormFrom({})).toEqual({});
    for (const odd of [undefined, null, 'x', [], { a: null }, { a: { b: 1 } }, { a: [1] }, { a: NaN }, { a: [['x']] }])
      expect(chatFormFrom(odd), JSON.stringify(odd)).toBeNull();
  });
});
