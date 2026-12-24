import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeAgent } from '../../../../src/core/agents/claude/adapter.js';
import { CHAT_MIN_VERSION, claudeChatProtocol as protocol, DENIED_WITH_WORDS } from '../../../../src/core/agents/claude/chat-protocol.js';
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
    // Without the second word an interrupt would end what runs in the background too.
    const hello = { subtype: 'initialize', perTaskStopAffordance: true };
    expect(protocol.hello('r1')).toEqual({ type: 'control_request', request_id: 'r1', request: hello });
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

describe('a no with your words', () => {
  const said = (words?: string) =>
    answered(protocol.answer(askIn(write()), { askId: 'ask-1', answer: 'deny', ...(words === undefined ? {} : { words }) }), 'ask-1');

  it('is told to it as from its own terminal, and its turn goes on', () => {
    expect(said('Put it in docs/ instead.')).toEqual({ behavior: 'deny', message: `${DENIED_WITH_WORDS}Put it in docs/ instead.` });
  });

  it('without words the turn ends', () => {
    const plain = { behavior: 'deny', message: 'The user said no.', interrupt: true };
    expect([said(), said(''), said(' \n')]).toEqual([plain, plain, plain]);
  });
});

describe('what it is set to', () => {
  const what = (line: unknown) => (line as { request: unknown } | null)?.request ?? null;

  it('its effort, only one of the known: it says yes to any other word and does nothing', () => {
    expect(protocol.set('r1', { effort: 'xhigh' })).toEqual({
      type: 'control_request',
      request_id: 'r1',
      request: { subtype: 'apply_flag_settings', settings: { effortLevel: 'xhigh' } },
    });
    for (const effort of ['', 'ultra', 'HIGH', '__proto__']) expect(protocol.set('r1', { effort }), effort).toBeNull();
  });

  it('its effort and model are read from its settings, and nothing else of them', () => {
    expect(what(protocol.holds.ask('r1'))).toEqual({ subtype: 'get_settings' });
    const settings = { effective: { env: { TOKEN: 'hush' } }, sources: [{ source: 'userSettings', settings: { apiKeyHelper: 'hush' } }] };
    const { read: holds } = protocol.holds;
    expect(holds({ ...settings, applied: { model: 'claude-big-1', effort: 'high', ultracode: false } })).toEqual({
      effort: 'high',
      model: 'claude-big-1',
    });
    expect(holds({ ...settings, applied: { model: 'claude-small-1', effort: null } })).toEqual({ effort: null, model: 'claude-small-1' });
    expect(holds({ applied: { effort: 'more than ever' } })).toEqual({ effort: null });
    for (const odd of [undefined, null, 'x', settings, { applied: [] }]) expect(holds(odd)).toBeNull();
  });

  it('a model says how hard it can be told to think: those we know, least first', () => {
    const models = [
      { value: 'big', supportsEffort: true, supportedEffortLevels: ['max', 'low', 'medium', 'galactic', 'high', 'xhigh'] },
      { value: 'old', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
      { value: 'small' },
      { value: 'odd', supportsEffort: false, supportedEffortLevels: ['low'] },
    ];
    const [e] = read(started({ models }));
    expect(e.type === 'ready' && e.about.models.map((m) => m.efforts)).toEqual([
      ['low', 'medium', 'high', 'xhigh', 'max'],
      ['low', 'high'],
      undefined,
      undefined,
    ]);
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
            { name: 'plain', yours: true },
          ],
        },
      },
    ]);
  });

  const commandsOf = (...commands: object[]) => {
    const [e] = read(started({ commands }));
    return e.type === 'ready' ? e.about.commands : [];
  };

  it('which commands aren’t its own: only where the others are marked as its own, and none of that name is', () => {
    const own = { name: 'model', builtin: true };
    expect(commandsOf(own, { name: 'theme' }, { name: 'model' })).toEqual([
      { name: 'model' },
      { name: 'theme', yours: true },
      { name: 'model' },
    ]);
    // One that marks none (an older one): not known, so nothing is said to be yours.
    expect(commandsOf({ name: 'model' }, { name: 'theme' })).toEqual([{ name: 'model' }, { name: 'theme' }]);
    expect(commandsOf({ name: 'model', builtin: 'yes' }, { name: 'theme' })).toEqual([{ name: 'model' }, { name: 'theme' }]);
  });

  it('nothing of its own inner commands, nor of those it took out', () => {
    const removed = { name: 'agents', description: '(removed) Ask Claude to manage them instead', builtin: true };
    const kept = { name: 'tidy', description: 'Says what was (removed)', builtin: true };
    expect(commandsOf({ name: '__inner', description: 'Not for you', builtin: true }, removed, kept).map((c) => c.name)).toEqual(['tidy']);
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
      { type: 'reply', id: 'r4', model: 'claude-small-1', said: { model: 'claude-small-1' } },
    ]);
    expect(reply({ subtype: 'success', request_id: 'r5', response: { mode: 'plan' } })).toEqual([
      { type: 'reply', id: 'r5', mode: 'plan', said: { mode: 'plan' } },
    ]);
    expect(reply({ subtype: 'success', request_id: 'r7' })).toEqual([{ type: 'reply', id: 'r7', said: {} }]);
  });

  it('what it says to a question is only for whoever asked it, who reads it with `told`', () => {
    const said = { mcpServers: [{ name: 'tiny', status: 'connected' }] };
    expect(reply({ subtype: 'success', request_id: 'r6', response: said })).toEqual([{ type: 'reply', id: 'r6', said }]);
  });

  it('a refusal, in its words', () => {
    expect(
      reply({ subtype: 'error', request_id: 'r8', error: "Model 'claude-x' not found", error_code: 'not_found', model: 'claude-small-1' }),
    ).toEqual([{ type: 'reply', id: 'r8', error: "Model 'claude-x' not found" }]);
    // An MCP server's address may be in it, with a token.
    const failed = { subtype: 'error', request_id: 'r9', error: 'GET https://ana:hush@mcp.example.com/sse?key=hush failed: 401' };
    expect(reply(failed)).toEqual([{ type: 'reply', id: 'r9', error: 'GET https://mcp.example.com/sse failed: 401' }]);
    // Without words it is still a refusal, not a success.
    expect(reply({ subtype: 'error', request_id: 'r8' })).toEqual([{ type: 'reply', id: 'r8', error: expect.stringMatching(/refused/) }]);
  });

  it('our own answer to an ask, said back: a reply to an id nobody waits for', () => {
    const echo = protocol.answer(askIn(menu()), { askId: 'ask-2', answers: [{ picks: [1] }, { picks: [2] }] });
    expect(read(echo)).toMatchObject([{ type: 'reply', id: 'ask-2' }]);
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
    expect(read({ type: 'result', subtype: 'success', duration_ms: 4182 })).toEqual([{ type: 'turn-end', ms: 4182 }]);
    expect(read({ type: 'result', duration_ms: 'long' })).toEqual([{ type: 'turn-end' }]);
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

  const system = (subtype: string, more: Record<string, unknown> = {}) => read({ type: 'system', subtype, session_id: A, ...more });

  it('a change of mode', () => {
    expect(system('status', { permissionMode: 'plan' })).toEqual([{ type: 'mode', mode: 'plan' }]);
    expect(system('status', { status: null, permissionMode: 'plan' })).toContainEqual({ type: 'mode', mode: 'plan' });
    expect(system('thinking_tokens', { estimated_tokens: 50, permissionMode: 'plan' })).toEqual([{ type: 'thinking', tokens: 50 }]);
  });

  it('that it compacts its context, until its next status; and that it did', () => {
    expect(system('status', { status: 'compacting' })).toEqual([{ type: 'doing', doing: { is: 'compacting' } }]);
    expect(system('status', { status: 'requesting' })).toEqual([{ type: 'doing', doing: null }]);
    expect(system('status', { status: null, compact_result: 'success' })).toEqual([{ type: 'doing', doing: null }]);
    expect(system('compact_boundary', { compact_metadata: { trigger: 'auto', pre_tokens: 180000 } })).toEqual([{ type: 'compacted' }]);
  });

  it('how much it has thought so far; a subagent’s thinking is not its own', () => {
    expect(system('thinking_tokens', { estimated_tokens: 250, estimated_tokens_delta: 50 })).toEqual([{ type: 'thinking', tokens: 250 }]);
    for (const more of [{}, { estimated_tokens: '50' }, { estimated_tokens: -1 }, { estimated_tokens: 50, parent_tool_use_id: 'toolu_9' }])
      expect(system('thinking_tokens', more), JSON.stringify(more)).toEqual([]);
  });

  it('that its API refused it for now: which try, of how many, in how long, and why in plain words', () => {
    const retry = (more: Record<string, unknown> = {}) =>
      system('api_retry', { attempt: 2, max_retries: 10, retry_delay_ms: 1200, error_status: 529, error: 'overloaded', ...more });
    const doing = { is: 'retrying', attempt: 2, of: 10, inMs: 1200 };
    expect(retry()).toEqual([{ type: 'doing', doing: { ...doing, why: "Claude's API is busy" } }]);
    const why = (more: Record<string, unknown>) =>
      retry(more).map((e) => (e.type === 'doing' && e.doing?.is === 'retrying' ? e.doing.why : ''));
    expect(why({ error: 'something_new', error_status: 418 })).toEqual(["Claude's API answered with error 418"]);
    expect(why({ error: 'unknown', error_status: null })).toEqual(["Claude's API can't be reached"]);
    expect(retry({ attempt: undefined })).toEqual([]);
  });

  it('what is used of the plan: its two windows, whatever else the line says', () => {
    const limits = (windows: unknown) =>
      read({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: windows, account: 'ana@example.com' } });
    const resetsAt = Date.UTC(2026, 11, 24, 15) / 1000;
    expect(
      limits({
        five_hour: { status: 'allowed', resetsAt, utilization: 0.42 },
        seven_day: { status: 'rejected', resetsAt: null, utilization: 1.2 },
        seven_day_opus: { status: 'allowed', resetsAt, utilization: 0.9 },
      }),
    ).toEqual([
      {
        type: 'limits',
        limits: [
          { window: 'five_hour', used: 0.42, resetsAt: '2026-12-24T15:00:00.000Z' },
          { window: 'seven_day', used: 1, resetsAt: null, reached: true },
        ],
      },
    ]);
    for (const odd of [undefined, null, [], {}, { five_hour: null }, { five_hour: { utilization: 'much' } }])
      expect(limits(odd)).toEqual([]);
    expect(read({ type: 'rate_limit_event' })).toEqual([]);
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
      { type: 'answers' },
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
    const start = { type: 'message_start', message: { content: [] } };
    for (const event of [start, block('text'), delta({ type: 'text_delta', text: 'hi' }), { type: 'content_block_stop', index: 0 }]) {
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

  it('why it asks, where it says so: plain text on one line', () => {
    const why = (decision_reason: unknown) => askIn(asks({ tool_name: 'Write', input: writeInput, decision_reason })).ask.why;
    expect(why('Claude wants to edit .git/hooks/x, which is a sensitive file.')).toBe(
      'Claude wants to edit .git/hooks/x, which is a sensitive file.',
    );
    expect(why('\x1b[33mIt is outside\x1b[0m\n  the \u202efolders')).toBe('It is outside the folders');
    expect(why('x'.repeat(2000))).toHaveLength(300);
    for (const none of [undefined, null, 7, '', ' \n'])
      expect(askIn(asks({ tool_name: 'Write', input: writeInput, decision_reason: none })).ask).not.toHaveProperty('why');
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

  it('never where Claude says that it must not be offered, though it suggests something (recorded: a path its safety check flags)', () => {
    const folder = { type: 'addDirectories', directories: ['/srv/odd'], destination: 'session' };
    const flagged = (suppress_always_allow_rule: unknown) =>
      askIn(asks({ tool_name: 'Write', input: writeInput, permission_suggestions: [editsAllowed, folder], suppress_always_allow_rule }));
    const held = flagged(true);
    expect(held.ask).not.toHaveProperty('always');
    expect(protocol.answer(held, { askId: 'ask-1', answer: 'always' })).toBeNull();
    expect(answered(protocol.answer(held, { askId: 'ask-1', answer: 'allow' }), 'ask-1')).toEqual({
      behavior: 'allow',
      updatedInput: writeInput,
    });
    expect(flagged(false).ask.always).toContain('allow all edits for this session');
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
      why: expect.stringMatching(/does not know/),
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
      { type: 'system', subtype: 'hook_started', hook_name: 'Stop' },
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
