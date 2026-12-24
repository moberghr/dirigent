import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeAgent } from '../../../../src/core/agents/claude/adapter.js';
import { CHAT_MIN_VERSION, claudeChatProtocol as protocol } from '../../../../src/core/agents/claude/chat-protocol.js';
import { claudeStatusEvent } from '../../../../src/core/agents/claude/hooks.js';
import type { HeldAsk } from '../../../../src/core/agents/types.js';
import type { ChatAnswer, ChatAsk } from '../../../../src/core/chat/chat-live.js';

/**
 * Claude Code without a terminal, both directions (agents/claude/chat-protocol.ts). The lines are made up, in the shapes
 * recorded on 2.1.356 and 2.1.357 (docs/specs/2026-12-22-session-chat.md, "The lines themselves").
 */

const A = '0a1b2c3d-1111-4222-8333-444455556666';
const B = '0a1b2c3d-7777-4222-8333-444455556666';
const read = protocol.read;

/** What it answers `hello` with: more than a page may be told. */
const started = (over: Record<string, unknown> = {}) => ({
  type: 'control_response',
  response: {
    subtype: 'success',
    request_id: 'r1',
    response: {
      commands: [
        { name: 'compact', description: 'Free up context', argumentHint: '<instructions>', builtin: true },
        { name: 'clear', description: 'Start anew', argumentHint: '', aliases: ['reset', 'new'], builtin: true },
        { name: 'plain' },
      ],
      agents: [{ name: 'Explore', description: 'Search' }],
      models: [
        { value: 'default', resolvedModel: 'claude-big-1', displayName: 'Default', description: 'Big 1', supportsAutoMode: true },
        { value: 'small', resolvedModel: 'claude-small-1', displayName: 'Small 1' },
        { value: 'claude-big-0', displayName: 'Big 0', overflow: true, supportsAutoMode: true },
      ],
      account: { email: 'ana@example.com', organization: 'Acme Secret Org', subscriptionType: 'max' },
      stored_login_organization_uuid: '99999999-8888-4777-8666-555544443333',
      user_output_styles_dir: '/home/ana/.claude/output-styles',
      pid: 4242,
      current_permission_mode: 'default',
      ...over,
    },
  },
});

const asks = (request: Record<string, unknown>, id = 'ask-1') => ({
  type: 'control_request',
  request_id: id,
  request: { subtype: 'can_use_tool', ...request },
});

/** The one ask a line says. */
function askIn(line: unknown): HeldAsk {
  const events = read(line);
  expect(events).toHaveLength(1);
  const [e] = events;
  if (e.type !== 'ask') throw new Error(`not an ask: ${e.type}`);
  return e.ask;
}

const editsAllowed = { type: 'setMode', mode: 'acceptEdits', destination: 'session' };
const writeInput = { file_path: '/w/api/a.txt', content: '1' };
const write = (suggestions?: unknown) =>
  asks({
    tool_name: 'Write',
    display_name: 'Write',
    input: writeInput,
    description: 'a.txt',
    tool_use_id: 'toolu_1',
    ...(suggestions === undefined ? {} : { permission_suggestions: suggestions }),
  });

const twoQuestions = {
  questions: [
    {
      question: 'Which size?',
      header: 'Size',
      options: [{ label: 'Small', description: 'A small one' }, { label: 'Large' }],
      multiSelect: false,
    },
    { question: 'Which colours?', options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }], multiSelect: true },
  ],
};
const menu = (input: unknown = twoQuestions) =>
  asks({ tool_name: 'AskUserQuestion', input, tool_use_id: 'toolu_2', requires_user_interaction: true }, 'ask-2');

/** The `response` of an answer to an ask, once it is one to that ask. */
function answered(line: unknown, id: string): unknown {
  const { response, ...rest } = line as { response: { response: unknown } };
  const { response: inner, ...head } = response;
  expect(rest).toEqual({ type: 'control_response' });
  expect(head).toEqual({ subtype: 'success', request_id: id });
  return inner;
}

describe('what is written to it', () => {
  it('its arguments: lines both ways, and prompts asked over them; nothing that skips a check', () => {
    expect(protocol.args.join(' ')).toBe(
      '-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --replay-user-messages --permission-prompt-tool stdio',
    );
    expect(CHAT_MIN_VERSION).toBe('2.1.355');
    expect(claudeAgent.chat?.protocol).toBe(protocol);
  });

  it('the first line, and an interrupt', () => {
    expect(protocol.hello('r1')).toEqual({ type: 'control_request', request_id: 'r1', request: { subtype: 'initialize' } });
    expect(protocol.interrupt('r2')).toEqual({ type: 'control_request', request_id: 'r2', request: { subtype: 'interrupt' } });
  });

  it('a message: as you wrote it, its pictures first', () => {
    const text = '  Fix this:\n\n"quoted" \\ and `code`\n';
    expect(protocol.message({ text, pictures: [] })).toEqual({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text }] },
    });
    expect(
      protocol.message({
        text: 'What is this?',
        pictures: [
          { mediaType: 'image/png', data: 'iVBORw0KGgo=' },
          { mediaType: 'image/webp', data: 'UklGRg==' },
        ],
      }),
    ).toEqual({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
          { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'UklGRg==' } },
          { type: 'text', text: 'What is this?' },
        ],
      },
    });
  });

  it('a picture alone has no empty text beside it, which the API refuses', () => {
    expect(protocol.message({ text: ' ', pictures: [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }] })).toMatchObject({
      message: { content: [{ type: 'image' }] },
    });
  });

  it('with its id only when that is a UUID', () => {
    expect(protocol.message({ text: 'hi', id: A, pictures: [] })).toHaveProperty('uuid', A);
    for (const id of [undefined, '', 'm1', `${A}x`, '../../x']) {
      expect(protocol.message({ text: 'hi', ...(id === undefined ? {} : { id }), pictures: [] }), String(id)).not.toHaveProperty('uuid');
    }
  });

  it('a model, and the modes that keep the checks; never one that skips them, nor one it does not know', () => {
    const asked = (request: Record<string, unknown>) => ({ type: 'control_request', request_id: 'r3', request });
    expect(protocol.set('r3', { model: 'small' })).toEqual(asked({ subtype: 'set_model', model: 'small' }));
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto']) {
      expect(protocol.set('r3', { mode })).toEqual(asked({ subtype: 'set_permission_mode', mode }));
    }
    for (const mode of ['bypassPermissions', 'dontAsk', 'nonsense', '', 'Plan', 'constructor']) {
      expect(protocol.set('r3', { mode }), mode).toBeNull();
    }
  });
});

describe('the answer to a permission prompt', () => {
  it('allow: the call as it asked for it', () => {
    const line = protocol.answer(askIn(write([editsAllowed])), { askId: 'ask-1', answer: 'allow' });
    expect(answered(line, 'ask-1')).toEqual({ behavior: 'allow', updatedInput: writeInput });
  });

  it('allow and do not ask again: with the very suggestions Claude made', () => {
    const line = protocol.answer(askIn(write([editsAllowed])), { askId: 'ask-1', answer: 'always' });
    expect(answered(line, 'ask-1')).toEqual({ behavior: 'allow', updatedInput: writeInput, updatedPermissions: [editsAllowed] });
  });

  it('do not ask again is no answer where nothing was suggested', () => {
    expect(protocol.answer(askIn(write()), { askId: 'ask-1', answer: 'always' })).toBeNull();
    expect(protocol.answer(askIn(write([])), { askId: 'ask-1', answer: 'always' })).toBeNull();
  });

  it('deny: ends the turn, as Esc does', () => {
    const line = protocol.answer(askIn(write()), { askId: 'ask-1', answer: 'deny' });
    expect(answered(line, 'ask-1')).toEqual({ behavior: 'deny', message: 'The user said no.', interrupt: true });
  });

  it('null for what is no answer to a prompt', () => {
    expect(protocol.answer(askIn(write()), { askId: 'ask-1', answers: [{ picks: [1] }] })).toBeNull();
    expect(protocol.answer(askIn(write()), { askId: 'ask-1', answer: 'sure' } as unknown as ChatAnswer)).toBeNull();
  });
});

describe('the answer to a question menu', () => {
  const answer = (answers: Extract<ChatAnswer, { answers: unknown }>['answers']) =>
    protocol.answer(askIn(menu()), { askId: 'ask-2', answers });
  const said = (answers: Parameters<typeof answer>[0]) =>
    (answered(answer(answers), 'ask-2') as { updatedInput: { answers: unknown } }).updatedInput.answers;

  it('goes back with the questions, each answer under its text', () => {
    expect(answered(answer([{ picks: [2] }, { picks: [1, 3] }]), 'ask-2')).toEqual({
      behavior: 'allow',
      updatedInput: { ...twoQuestions, answers: { 'Which size?': 'Large', 'Which colours?': 'Red, Blue' } },
    });
  });

  it('your own words as you wrote them, alone or after what you picked', () => {
    expect(said([{ text: ' something else, "entirely"\n' }, { picks: [3, 1], text: 'and black' }])).toEqual({
      'Which size?': ' something else, "entirely"\n',
      'Which colours?': 'Red, Blue, and black',
    });
    expect(
      said([
        { picks: [1], text: 'but not tiny' },
        { picks: [2], text: '  ' },
      ]),
    ).toEqual({
      'Which size?': 'Small, but not tiny',
      'Which colours?': 'Green',
    });
  });

  it('a question named like a property of every object keeps its answer', () => {
    const input = JSON.parse('{"questions":[{"question":"__proto__","options":[{"label":"Yes"}]}]}') as unknown;
    const line = protocol.answer(askIn(menu(input)), { askId: 'ask-2', answers: [{ picks: [1] }] });
    expect(JSON.stringify(line)).toContain('"answers":{"__proto__":"Yes"}');
  });

  it('null when an answer is not one to its question', () => {
    const colours = { picks: [1] };
    expect(answer([{ picks: [3] }, colours]), 'no such option').toBeNull();
    expect(answer([{ picks: [0] }, colours]), 'counted from 1').toBeNull();
    expect(answer([{ picks: [-1] }, colours]), 'below them all').toBeNull();
    expect(answer([{ picks: [1.5] }, colours]), 'between two').toBeNull();
    expect(answer([{ picks: [1, 2] }, colours]), 'two where one is asked').toBeNull();
    expect(answer([{ picks: [1] }, { picks: [1, 9] }]), 'one of several').toBeNull();
    expect(answer([{}, colours]), 'nothing').toBeNull();
    expect(answer([{ picks: [], text: ' \n' }, colours]), 'blank').toBeNull();
    expect(answer([colours]), 'one is missing').toBeNull();
    expect(answer([colours, colours, colours]), 'one too many').toBeNull();
    expect(answer([]), 'none').toBeNull();
  });

  it('null for a prompt’s decision', () => {
    for (const decision of ['allow', 'always', 'deny'] as const) {
      expect(protocol.answer(askIn(menu()), { askId: 'ask-2', answer: decision }), decision).toBeNull();
    }
  });
});

describe('what it says at its start', () => {
  it('its models, commands and mode', () => {
    expect(read(started())).toEqual([
      {
        type: 'ready',
        mode: 'default',
        about: {
          models: [
            { value: 'default', resolved: 'claude-big-1', name: 'Default', description: 'Big 1' },
            { value: 'small', resolved: 'claude-small-1', name: 'Small 1' },
          ],
          modes: ['default', 'acceptEdits', 'plan', 'auto'],
          commands: [
            { name: 'compact', description: 'Free up context', argumentHint: '<instructions>' },
            { name: 'clear', description: 'Start anew', aliases: ['reset', 'new'] },
            { name: 'plain' },
          ],
        },
      },
    ]);
  });

  it('never the account, its organization, a folder or anything else it says there', () => {
    const line = started();
    // Also where it would be in what does go on.
    Object.assign(line.response.response.models[0], { account: 'ana@example.com' });
    Object.assign(line.response.response.commands[0], { path: '/home/ana/.claude/commands/compact.md' });
    const [event] = read(line);
    expect(event.type).toBe('ready');
    const told = JSON.stringify(event);
    for (const secret of ['ana', 'example.com', 'Acme', '99999999', '.claude', '4242', 'supportsAutoMode', 'account', 'organization']) {
      expect(told, secret).not.toContain(secret);
    }
    expect(Object.keys(event).sort()).toEqual(['about', 'mode', 'type']);
  });

  it('auto only where a model has it; never a mode that skips the checks', () => {
    const modes = (models: unknown) => {
      const [e] = read(started({ models, current_permission_mode: undefined }));
      return e.type === 'ready' ? e.about.modes : null;
    };
    expect(modes([{ value: 'small', displayName: 'Small 1', supportsAutoMode: false }])).toEqual(['default', 'acceptEdits', 'plan']);
    expect(modes([{ value: 'small', supportsAutoMode: 'yes' }])).toEqual(['default', 'acceptEdits', 'plan']);
    expect(modes([{ value: 'big', supportsAutoMode: true }])).toEqual(['default', 'acceptEdits', 'plan', 'auto']);
    expect(modes(undefined)).toEqual(['default', 'acceptEdits', 'plan']);
  });

  it('leaves out what it can not read there, and still is ready', () => {
    expect(
      read(
        started({ models: [null, 'x', { displayName: 'No value' }, { value: 'bare' }], commands: [7, {}, { name: 'ok', aliases: 'no' }] }),
      ),
    ).toEqual([
      {
        type: 'ready',
        mode: 'default',
        about: { models: [{ value: 'bare', name: 'bare' }], modes: ['default', 'acceptEdits', 'plan'], commands: [{ name: 'ok' }] },
      },
    ]);
  });
});

describe('its answers to our requests', () => {
  const reply = (response: Record<string, unknown>) => read({ type: 'control_response', response });

  it('what was set, by our id', () => {
    expect(reply({ subtype: 'success', request_id: 'r4', response: { model: 'claude-small-1' } })).toEqual([
      { type: 'reply', id: 'r4', model: 'claude-small-1' },
    ]);
    expect(reply({ subtype: 'success', request_id: 'r5', response: { mode: 'plan' } })).toEqual([
      { type: 'reply', id: 'r5', mode: 'plan' },
    ]);
    expect(reply({ subtype: 'success', request_id: 'r6', response: { still_queued: [] } })).toEqual([{ type: 'reply', id: 'r6' }]);
    expect(reply({ subtype: 'success', request_id: 'r7' })).toEqual([{ type: 'reply', id: 'r7' }]);
  });

  it('a refusal, in its words', () => {
    expect(
      reply({ subtype: 'error', request_id: 'r8', error: "Model 'claude-x' not found", error_code: 'not_found', model: 'claude-small-1' }),
    ).toEqual([{ type: 'reply', id: 'r8', error: "Model 'claude-x' not found" }]);
    // Without words it is still a refusal, not a success.
    expect(reply({ subtype: 'error', request_id: 'r8' })).toEqual([{ type: 'reply', id: 'r8', error: expect.stringMatching(/refused/) }]);
  });

  it('our own answer to an ask, said back: a reply to an id nobody waits for', () => {
    const echo = protocol.answer(askIn(menu()), { askId: 'ask-2', answers: [{ picks: [1] }, { picks: [2] }] });
    expect(read(echo)).toEqual([{ type: 'reply', id: 'ask-2' }]);
  });
});

describe('a turn', () => {
  const init = (over: Record<string, unknown> = {}) => ({
    type: 'system',
    subtype: 'init',
    cwd: '/w/api',
    session_id: A,
    tools: ['Write'],
    model: 'claude-small-1',
    permissionMode: 'default',
    slash_commands: ['compact', 'doctor'],
    terminal_slash_commands: ['doctor', 'color'],
    ...over,
  });

  it('starts, with its conversation, model, mode and the commands that need a terminal', () => {
    expect(read(init())).toEqual([
      { type: 'turn', conversation: A, model: 'claude-small-1', mode: 'default', terminalCommands: ['doctor', 'color'] },
    ]);
    expect(read(init({ terminal_slash_commands: [] }))).toEqual([
      { type: 'turn', conversation: A, model: 'claude-small-1', mode: 'default', terminalCommands: [] },
    ]);
  });

  it('starts whatever else it says: a conversation only by a UUID', () => {
    for (const id of [undefined, null, 7, '', '../../x', `${A}.jsonl`]) {
      expect(read(init({ session_id: id }))[0], String(id)).not.toHaveProperty('conversation');
    }
    expect(read({ type: 'system', subtype: 'init' })).toEqual([{ type: 'turn' }]);
  });

  it('ends, however it did', () => {
    expect(read({ type: 'result', subtype: 'success', is_error: false, queued_turn_count: 0 })).toEqual([{ type: 'turn-end' }]);
    expect(read({ type: 'result', subtype: 'error_during_execution', is_error: true })).toEqual([{ type: 'turn-end' }]);
  });

  it('what became of a message, by the id we gave it: taken once it is started, done once it is completed; any other end of it is lost', () => {
    const lifecycle = (state: unknown, command_uuid: unknown = B) =>
      read({ type: 'command_lifecycle', command_uuid, state, uuid: A, session_id: A });
    expect(lifecycle('queued')).toEqual([]);
    expect(lifecycle('started')).toEqual([{ type: 'sent', id: B, is: 'taken' }]);
    expect(lifecycle('completed')).toEqual([{ type: 'sent', id: B, is: 'done' }]);
    // Recorded after its start, where the turn was stopped: whoever holds the message knows that it had been taken.
    expect(lifecycle('cancelled')).toEqual([{ type: 'sent', id: B, is: 'lost' }]);
    expect(lifecycle('something_new')).toEqual([{ type: 'sent', id: B, is: 'lost' }]);
    for (const odd of [undefined, null, 7, '', {}]) {
      expect(lifecycle(odd), String(odd)).toEqual([]);
      expect(lifecycle('started', odd ?? null), String(odd)).toEqual([]);
    }
  });

  it('a /clear: the new conversation comes with the next turn, never from the line that says it was cleared', () => {
    expect(read({ type: 'conversation_reset', new_conversation_id: B, uuid: B, trigger: 'clear', session_id: A })).toEqual([]);
    expect(read(init({ session_id: B }))[0]).toMatchObject({ type: 'turn', conversation: B });
  });

  it('a change of mode; a status without one says nothing', () => {
    expect(read({ type: 'system', subtype: 'status', status: null, permissionMode: 'plan', session_id: A })).toEqual([
      { type: 'mode', mode: 'plan' },
    ]);
    expect(read({ type: 'system', subtype: 'status', status: 'requesting', session_id: A })).toEqual([]);
    expect(read({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50, permissionMode: 'plan' })).toEqual([]);
  });
});

describe('what it writes', () => {
  const stream = (event: unknown, parent: unknown = null) => ({ type: 'stream_event', event, session_id: A, parent_tool_use_id: parent });
  const block = (type: string) => ({ type: 'content_block_start', index: 0, content_block: { type } });
  const delta = (d: Record<string, unknown>) => ({ type: 'content_block_delta', index: 0, delta: d });

  it('its text as it comes', () => {
    const lines = [
      stream({ type: 'message_start', message: { role: 'assistant', content: [] } }),
      stream(block('thinking')),
      stream(delta({ type: 'thinking_delta', thinking: '', estimated_tokens: 50 })),
      stream(delta({ type: 'signature_delta', signature: 'abc' })),
      stream({ type: 'content_block_stop', index: 0 }),
      stream(block('text')),
      stream(delta({ type: 'text_delta', text: 'One' })),
      stream(delta({ type: 'text_delta', text: '\nTwo' })),
      stream(delta({ type: 'text_delta', text: '' })),
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'One\nTwo' }] }, parent_tool_use_id: null },
      stream({ type: 'content_block_stop', index: 1 }),
      stream({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }),
      stream({ type: 'message_stop' }),
    ];
    expect(lines.flatMap((l) => read(l))).toEqual([
      { type: 'live', kind: 'thinking' },
      { type: 'live-end' },
      { type: 'live', kind: 'text' },
      { type: 'text', text: 'One' },
      { type: 'text', text: '\nTwo' },
      { type: 'entry' },
      { type: 'live-end' },
    ]);
  });

  it('nothing of a tool call being written', () => {
    expect(read(stream(block('tool_use')))).toEqual([]);
    expect(read(stream(delta({ type: 'input_json_delta', partial_json: '{"file_path": "/w' })))).toEqual([]);
  });

  it('a whole message, yours and its: read the file', () => {
    expect(read({ type: 'assistant', message: { content: [] }, parent_tool_use_id: null })).toEqual([{ type: 'entry' }]);
    expect(read({ type: 'user', message: { role: 'user', content: '/clear' }, uuid: A, isReplay: true })).toEqual([{ type: 'entry' }]);
  });

  it('nothing of a subagent’s', () => {
    expect(read({ type: 'assistant', message: { content: [] }, parent_tool_use_id: 'toolu_9' })).toEqual([]);
    expect(read({ type: 'user', message: { content: [] }, parent_tool_use_id: 'toolu_9' })).toEqual([]);
    for (const event of [block('text'), delta({ type: 'text_delta', text: 'hi' }), { type: 'content_block_stop', index: 0 }]) {
      expect(read(stream(event, 'toolu_9')), event.type).toEqual([]);
    }
  });
});

describe('what it asks', () => {
  it('a permission prompt: the call, its whole input, and when is left to whoever holds it', () => {
    expect(askIn(write()).ask).toEqual({
      id: 'ask-1',
      at: '',
      toolId: 'toolu_1',
      request: { tool: 'Write', detail: '/w/api/a.txt' },
      input: writeInput,
    });
  });

  it('worded as the Inbox words the same call, so an answer from there finds it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-protocol-'));
    try {
      for (const [name, input] of [
        ['Bash', { command: 'npm test\n  && npm run build', description: 'Test it' }],
        ['Bash', { command: 'x'.repeat(900) }],
        ['Edit', writeInput],
        ['WebFetch', { url: 'https://example.com/a', prompt: 'read it' }],
        ['mcp__jira__search', { jql: 'project = X', max: 5 }],
        ['ExitPlanMode', {}],
      ] as const) {
        const file = path.join(dir, 'conversation.jsonl');
        fs.writeFileSync(
          file,
          JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name, input }] } }) +
            '\n',
        );
        const hook = claudeStatusEvent('notify', { transcript_path: file, notification_type: 'permission_prompt' });
        const inbox = hook?.kind === 'notification' ? hook.request : undefined;
        expect(inbox, name).toBeDefined();
        expect(askIn(asks({ tool_name: name, input })).ask.request, name).toEqual(inbox);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a question menu: its questions, and no prompt', () => {
    const { ask } = askIn(menu());
    expect(ask).toEqual({
      id: 'ask-2',
      at: '',
      toolId: 'toolu_2',
      questions: [
        {
          question: 'Which size?',
          header: 'Size',
          multiSelect: false,
          options: [{ label: 'Small', description: 'A small one' }, { label: 'Large' }],
        },
        { question: 'Which colours?', multiSelect: true, options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] },
      ],
    } satisfies ChatAsk);
  });

  it('one whose questions can not be read is a prompt, which can be allowed or denied', () => {
    const input = { questions: [{ question: 'Which?', options: [] }] };
    const held = askIn(menu(input));
    expect(held.ask.questions).toBeUndefined();
    expect(held.ask.request).toEqual({ tool: 'AskUserQuestion', detail: JSON.stringify(input) });
    expect(answered(protocol.answer(held, { askId: 'ask-2', answer: 'allow' }), 'ask-2')).toEqual({
      behavior: 'allow',
      updatedInput: input,
    });
  });

  it('one it no longer waits on', () => {
    expect(read({ type: 'control_cancel_request', request_id: 'ask-1' })).toEqual([{ type: 'ask-gone', id: 'ask-1' }]);
    expect(read({ type: 'control_cancel_request' })).toEqual([]);
  });
});

describe('"don’t ask again", from what Claude suggests', () => {
  const rule = (over: Record<string, unknown> = {}) => ({
    type: 'addRules',
    rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
    behavior: 'allow',
    destination: 'localSettings',
    ...over,
  });
  const always = (...suggestions: unknown[]) => askIn(write(suggestions)).ask.always;
  const passedOn = (...suggestions: unknown[]) => {
    const line = protocol.answer(askIn(write(suggestions)), { askId: 'ask-1', answer: 'always' });
    return line === null ? null : (answered(line, 'ask-1') as { updatedPermissions: unknown }).updatedPermissions;
  };

  it('says what it does, and where that is kept', () => {
    expect(always(editsAllowed)).toBe('allow all edits for this session');
    expect(always(rule())).toBe('allow Bash "npm test:*" in this project, for you alone (.claude/settings.local.json)');
    expect(
      always(rule({ rules: [{ toolName: 'WebSearch' }, { toolName: 'Read', ruleContent: '//tmp/**' }], destination: 'session' })),
    ).toBe('allow all WebSearch calls, Read "//tmp/**" for this session');
    expect(always(rule({ destination: 'projectSettings' }))).toContain('for everyone who works on it');
    expect(always(rule({ destination: 'userSettings' }))).toContain('in all your projects');
  });

  it('several: each said, all passed on', () => {
    expect(always(rule({ destination: 'session' }), editsAllowed)).toBe(
      'allow Bash "npm test:*" for this session; allow all edits for this session',
    );
    expect(passedOn(rule({ destination: 'session' }), editsAllowed)).toEqual([rule({ destination: 'session' }), editsAllowed]);
  });

  it('never a mode that skips the checks, alone or beside another', () => {
    for (const mode of ['bypassPermissions', 'dontAsk']) {
      const skips = { type: 'setMode', mode, destination: 'session' };
      expect(always(skips), mode).toBeUndefined();
      expect(passedOn(skips), mode).toBeNull();
      expect(always(skips, editsAllowed), mode).toBe('allow all edits for this session');
      expect(passedOn(skips, editsAllowed), mode).toEqual([editsAllowed]);
    }
  });

  it('a folder beside its own, each one named (recorded: an edit outside the session, together with all edits)', () => {
    const folders = { type: 'addDirectories', directories: ['/srv/shared', '/srv/other'], destination: 'session' };
    expect(always(editsAllowed, folders)).toBe(
      'allow all edits for this session; count /srv/shared, /srv/other among its folders for this session',
    );
    expect(passedOn(editsAllowed, folders)).toEqual([editsAllowed, folders]);
  });

  it('nor one it can not put in words', () => {
    for (const odd of [
      null,
      'setMode',
      {},
      [editsAllowed],
      { type: 'setMode', mode: 'acceptEdits' },
      { type: 'setMode', mode: 'acceptEdits', destination: 'elsewhere' },
      { type: 'setMode', mode: 'nonsense', destination: 'session' },
      { type: 'addDirectories', directories: ['/etc'] },
      { type: 'addDirectories', directories: [], destination: 'session' },
      { type: 'addDirectories', directories: ['/etc', 7], destination: 'session' },
      { type: 'addDirectories', directories: '/etc', destination: 'session' },
      rule({ type: 'replaceRules' }),
      rule({ behavior: 'deny' }),
      rule({ behavior: undefined }),
      rule({ rules: [] }),
      rule({ rules: 'Bash' }),
      rule({ rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }, { ruleContent: 'rm:*' }] }),
      rule({ rules: [{ toolName: 'Bash', ruleContent: 7 }] }),
      rule({ rules: [{ toolName: 'Bash', ruleContent: '' }] }),
      rule({ rules: [null] }),
    ]) {
      expect(always(odd), JSON.stringify(odd)).toBeUndefined();
      expect(passedOn(odd), JSON.stringify(odd)).toBeNull();
    }
    for (const suggestions of [null, 'x', 7, { 0: editsAllowed }]) {
      expect(askIn(write(suggestions)).ask, JSON.stringify(suggestions)).not.toHaveProperty('always');
    }
  });
});

describe('what it does not know', () => {
  const refused = (id: string) => [
    {
      type: 'unknown',
      answer: { type: 'control_response', response: { subtype: 'error', request_id: id, error: expect.stringMatching(/does not know/) } },
    },
  ];

  it('another request is answered with an error, so Claude never waits on it', () => {
    expect(read({ type: 'control_request', request_id: 'q1', request: { subtype: 'hook_callback', callback_id: 'h' } })).toEqual(
      refused('q1'),
    );
    expect(read({ type: 'control_request', request_id: 'q2', request: { subtype: 'mcp_message' } })).toEqual(refused('q2'));
    expect(read({ type: 'control_request', request_id: 'q3' })).toEqual(refused('q3'));
    expect(read({ type: 'control_request', request_id: 'q4', request: 'can_use_tool' })).toEqual(refused('q4'));
  });

  it('a prompt that does not say what it asks is refused the same way, never shown half', () => {
    expect(read(asks({ input: {} }))).toEqual(refused('ask-1'));
    expect(read(asks({ tool_name: 'Write' }))).toEqual(refused('ask-1'));
    expect(read(asks({ tool_name: 'Write', input: 'a.txt' }))).toEqual(refused('ask-1'));
    expect(read(asks({ tool_name: 'Write', input: [writeInput] }))).toEqual(refused('ask-1'));
    const round: Record<string, unknown> = {};
    round.self = round; // one that can't be written out
    expect(read(asks({ tool_name: 'mcp__x__y', input: round }))).toEqual(refused('ask-1'));
  });

  it('a request without an id can not be answered, and says nothing', () => {
    expect(read({ type: 'control_request', request: { subtype: 'can_use_tool', tool_name: 'Write', input: {} } })).toEqual([]);
    expect(read({ type: 'control_request', request_id: 7, request: { subtype: 'hook_callback' } })).toEqual([]);
  });

  it('any other line says nothing', () => {
    for (const line of [
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } },
      { type: 'command_lifecycle', state: 'queued' },
      { type: 'system', subtype: 'background_tasks_changed', tasks: [] },
      { type: 'keep_alive' },
      { type: 'brand_new', message: { content: [] } },
      { type: 'constructor' },
      {},
    ]) {
      expect(read(line), JSON.stringify(line)).toEqual([]);
    }
  });

  it('a broken shape says nothing, and never throws', () => {
    for (const line of [undefined, null, true, 0, 7, NaN, '', 'result', [], [{ type: 'result' }], () => 1, Symbol('x'), 10n]) {
      expect(read(line), String(line)).toEqual([]);
    }
    const nonsense: unknown[] = [
      undefined,
      null,
      7,
      'x',
      [],
      [[null]],
      {},
      { a: { b: [{ c: null }] } },
      { type: {}, subtype: [], event: 3 },
    ];
    for (const n of nonsense) {
      for (const line of [
        { type: n },
        { type: 'control_response', response: n },
        { type: 'control_response', response: { subtype: n, request_id: 'r1', response: n } },
        { type: 'stream_event', event: n },
        { type: 'system', subtype: n },
        { type: 'user', message: 'x' },
        { type: 'assistant' },
      ]) {
        expect(read(line)).toEqual([]);
      }
      for (const line of [
        { type: 'control_response', response: { subtype: 'success', request_id: 'r1', response: { commands: n, models: [n] } } },
        { type: 'control_response', response: { subtype: 'error', request_id: 'r1', error: n } },
        {
          type: 'control_request',
          request_id: 'q1',
          request: { subtype: 'can_use_tool', tool_name: 'Write', input: { n }, permission_suggestions: [n] },
        },
        {
          type: 'control_request',
          request_id: 'q1',
          request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: n } },
        },
        {
          type: 'control_request',
          request_id: 'q1',
          request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [n] } },
        },
        { type: 'system', subtype: 'init', session_id: n, model: n, permissionMode: n, terminal_slash_commands: n },
        { type: 'result', subtype: n },
      ]) {
        expect(read(line)).toHaveLength(1);
      }
      for (const event of [
        { type: 'content_block_start', content_block: n },
        { type: 'content_block_delta', delta: n },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: n === 'x' ? 7 : n } },
      ]) {
        expect(read({ type: 'stream_event', event })).toEqual([]);
      }
    }
  });
});
