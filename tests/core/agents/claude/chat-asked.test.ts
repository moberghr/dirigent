import { describe, expect, it } from 'vitest';
import { claudeChatProtocol as protocol } from '../../../../src/core/agents/claude/chat-protocol.js';
import type { ChatAct, ChatQuery } from '../../../../src/core/chat/chat-live.js';

/**
 * What a page asks of Claude Code and has it do (agents/claude/chat-asked.ts): the requests, and what of each answer goes on.
 * The answers are made up, in the shapes recorded on 2.1.358 (docs/specs/2026-12-24-chat-complete.md).
 */

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
const what = (line: unknown) => {
  const { request, ...rest } = line as { request: unknown };
  expect(rest).toEqual({ type: 'control_request', request_id: 'r1' });
  return request;
};

describe('the requests', () => {
  it.each<[ChatQuery, unknown]>([
    [{ ask: 'context' }, { subtype: 'get_context_usage', detail: 'summary' }],
    [{ ask: 'usage' }, { subtype: 'get_usage', skip_behaviors: true }],
    [
      { ask: 'files', query: 'src/a' },
      { subtype: 'file_suggestions', query: 'src/a' },
    ],
    [
      { ask: 'output', taskId: 'b1' },
      { subtype: 'get_task_output', task_id: 'b1' },
    ],
    [{ ask: 'mcp' }, { subtype: 'mcp_status' }],
    [{ ask: 'rules' }, { subtype: 'list_permission_rules' }],
    [
      { ask: 'rewind', messageId: ID },
      { subtype: 'rewind_files', user_message_id: ID, dry_run: true },
    ], // only looked at
  ])('%o', (query, request) => {
    expect(what(protocol.ask('r1', query))).toEqual(request);
  });

  it.each<[ChatAct, unknown]>([
    [
      { do: 'stop-task', taskId: 'b1' },
      { subtype: 'stop_task', task_id: 'b1' },
    ],
    [
      { do: 'background', toolId: 'toolu_1' },
      { subtype: 'background_tasks', tool_use_id: 'toolu_1' },
    ],
    [
      { do: 'take-back', messageId: ID },
      { subtype: 'cancel_async_message', message_uuid: ID },
    ],
    [
      { do: 'rewind', messageId: ID },
      { subtype: 'rewind_files', user_message_id: ID, dry_run: false },
    ],
    [
      { do: 'mcp-reconnect', server: 'my tools' },
      { subtype: 'mcp_reconnect', serverName: 'my tools' },
    ],
    [
      { do: 'mcp-toggle', server: 'my tools', on: false },
      { subtype: 'mcp_toggle', serverName: 'my tools', enabled: false },
    ],
  ])('%o', (act, request) => {
    expect(what(protocol.act('r1', act))).toEqual(request);
  });
});

describe('what of its answers goes on', () => {
  it('its context: how full, when it compacts, and of what', () => {
    const said = {
      totalTokens: 21000,
      maxTokens: 200000,
      rawMaxTokens: 200000,
      percentage: 11,
      autoCompactThreshold: 167000,
      isAutoCompactEnabled: true,
      model: 'claude-small-1',
      categories: [
        { name: 'System prompt', tokens: 3000, color: 'promptBorder', kind: 'used' },
        { name: 'Messages', tokens: 900, kind: 'used' },
        { name: 'Later', tokens: 12, kind: 'something_new' },
        { name: 'Free space', tokens: 146000, kind: 'free' },
      ],
      memoryFiles: [{ path: '/home/ana/.claude/CLAUDE.md', tokens: 12 }],
    };
    const parts = [
      { name: 'System prompt', tokens: 3000, kind: 'used' },
      { name: 'Messages', tokens: 900, kind: 'used' },
      { name: 'Free space', tokens: 146000, kind: 'free' },
    ];
    expect(protocol.told({ ask: 'context' }, said)).toEqual({ used: 21000, window: 200000, compactAt: 167000, parts });
    expect(protocol.told({ ask: 'context' }, { ...said, isAutoCompactEnabled: false })).not.toHaveProperty('compactAt');
    for (const odd of [undefined, null, [], {}, { totalTokens: 1, maxTokens: 0 }, { totalTokens: 'some', maxTokens: 10 }])
      expect(protocol.told({ ask: 'context' }, odd)).toBeNull();
  });

  it('what it used: the plan, the cost, each model — never whose account it is', () => {
    const said = {
      session: {
        total_cost_usd: 0.42,
        total_api_duration_ms: 900,
        total_duration_ms: 60000,
        model_usage: {
          'claude-small-1': {
            inputTokens: 10,
            outputTokens: 20,
            cacheReadInputTokens: 300,
            cacheCreationInputTokens: 40,
            costUSD: 0.4,
            contextWindow: 200000,
          },
          odd: 7,
        },
      },
      subscription_type: 'max',
      account: { email: 'ana@example.com' },
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 25, resets_at: '2026-12-24T15:00:00Z' },
        seven_day: { utilization: 100, resets_at: null },
        extra_usage: { is_enabled: true, monthly_limit: 5000 },
      },
    };
    const answer = protocol.told({ ask: 'usage' }, said);
    expect(answer).toEqual({
      limits: [
        { window: 'five_hour', used: 0.25, resetsAt: '2026-12-24T15:00:00.000Z' },
        { window: 'seven_day', used: 1, resetsAt: null, reached: true },
      ],
      costUsd: 0.42,
      ms: 60000,
      models: [{ name: 'claude-small-1', input: 350, output: 20, costUsd: 0.4 }],
    });
    // A plan it says nothing of, as an API key has none.
    expect(protocol.told({ ask: 'usage' }, {})).toEqual({ limits: [], models: [] });
  });

  it('the files of what is typed, only their paths', () => {
    const said = {
      suggestions: [{ path: 'src/a.ts', score: 0.9 }, { path: 'src/dir/' }, { score: 1 }, { path: 'x'.repeat(2000) }],
      total: 2,
    };
    expect(protocol.told({ ask: 'files', query: 'a' }, said)).toEqual({ files: ['src/a.ts', 'src/dir/'] });
    expect(protocol.told({ ask: 'files', query: 'a' }, { suggestions: 'none' })).toBeNull();
  });

  it('what a command printed, as a terminal would leave it: no codes, a line written over is its last', () => {
    const output = '\u001b[32mok\u001b[0m a\r\n10%\r50%\r100%\nbell\u0007 and\ttab\n';
    expect(protocol.told({ ask: 'output', taskId: 'b1' }, { output, truncated: true, output_file: '/tmp/ana/b1' })).toEqual({
      text: 'ok a\n100%\nbell and\ttab\n',
      cut: true,
    });
    expect(protocol.told({ ask: 'output', taskId: 'b1' }, { output: '' })).toEqual({ text: '', cut: false });
    expect(protocol.told({ ask: 'output', taskId: 'b1' }, {})).toBeNull();
  });

  it('an MCP server: its name, state, error and how many tools — never its settings, which hold tokens', () => {
    const said = {
      mcpServers: [
        {
          name: 'tiny',
          status: 'connected',
          config: { command: 'node', args: ['--key', 'hush'], env: { TOKEN: 'hush' }, headers: { Authorization: 'Bearer hush' } },
          scope: 'user',
          tools: [{ name: 'a', description: 'hush' }, { name: 'b' }],
          serverInfo: { name: 'hush', version: '1' },
        },
        { name: 'far', status: 'failed', error: 'connect https://ana:hush@mcp.example.com/sse?token=hush#hush refused' },
        { name: 'new', status: 'needs-auth', authUrl: 'https://login.example.com/?code=hush' },
        { status: 'connected' },
      ],
    };
    const answer = protocol.told({ ask: 'mcp' }, said);
    expect(answer).toEqual({
      servers: [
        { name: 'tiny', is: 'connected', tools: 2 },
        { name: 'far', is: 'failed', error: 'connect https://mcp.example.com/sse refused' },
        { name: 'new', is: 'needs-auth' },
      ],
    });
    expect(JSON.stringify(answer)).not.toContain('hush');
  });

  it('its permission rules: the rule to the letter, what it does, and where it stands in words', () => {
    const said = {
      state: {
        rules: [
          { behavior: 'ask', source: 'projectSettings', rule: 'Bash(git push:*)', description: { prefix: 'x' }, editability: 'editable' },
          { behavior: 'allow', source: 'cliArg', rule: 'Read' },
          { behavior: 'deny', source: 'brand_new', rule: 'Read(\u202e.env)' },
          { behavior: 'allow', source: 'userSettings', rule: 'Write', notInEffect: true },
          { behavior: 'something_new', source: 'session', rule: 'Edit' },
          { behavior: 'allow', source: 'session' },
        ],
        path: '/home/ana/.claude/settings.json',
      },
    };
    expect(protocol.told({ ask: 'rules' }, said)).toEqual({
      rules: [
        { rule: 'Bash(git push:*)', does: 'ask', where: 'this project, for everyone (.claude/settings.json)' },
        { rule: 'Read', does: 'allow', where: 'Dirigent, as it started this session' },
        { rule: 'Read(\\u202e.env)', does: 'deny', where: 'somewhere else' },
      ],
    });
    expect(protocol.told({ ask: 'rules' }, { state: {} })).toBeNull();
  });

  it('what going back would change, or why it can’t', () => {
    const rewind = (said: unknown) => protocol.told({ ask: 'rewind', messageId: ID }, said);
    expect(rewind({ canRewind: true, filesChanged: ['/w/api/a.txt'], insertions: 3, deletions: 1 })).toEqual({
      can: true,
      files: ['/w/api/a.txt'],
      added: 3,
      removed: 1,
    });
    expect(rewind({ canRewind: false, error: 'No file checkpoint found for this message.' })).toEqual({
      can: false,
      why: 'No file checkpoint found for this message.',
      files: [],
      added: 0,
      removed: 0,
    });
    expect(rewind({ canRewind: true, filesChanged: [], skippedForFailedBackup: 2 })).toMatchObject({ can: true, files: [], stay: 2 });
    expect(rewind({})).toBeNull();
  });
});

describe('whether it did it', () => {
  it('how many files it left as they were, though the rest went back', () => {
    const left = (said: unknown, act: ChatAct = { do: 'rewind', messageId: ID }) => protocol.left(act, said);
    expect(left({ canRewind: true, filesChanged: ['/w/a.txt'] })).toBeNull();
    expect(left({ canRewind: true, skippedLinks: 0 })).toBeNull();
    expect(left({ canRewind: true, skippedLinks: 1 })).toBe("1 file was left as it is: it is a link, or what was in it before wasn't kept");
    expect(left({ canRewind: true, skippedLinks: 3 })).toMatch(/^3 files were left as they are: each is a link/);
    expect(left({ skippedLinks: 3 }, { do: 'stop-task', taskId: 'b1' })).toBeNull();
    expect(left(null)).toBeNull();
  });

  it('a yes that did nothing is said, in words', () => {
    const undone = (act: ChatAct, said: unknown) => protocol.undone(act, said);
    expect(undone({ do: 'background', toolId: 'toolu_1' }, { backgrounded: true })).toBeNull();
    expect(undone({ do: 'background', toolId: 'toolu_1' }, { backgrounded: false })).toMatch(/background/);
    expect(undone({ do: 'take-back', messageId: ID }, { cancelled: true })).toBeNull();
    expect(undone({ do: 'take-back', messageId: ID }, { cancelled: false })).toMatch(/too late/);
    expect(undone({ do: 'rewind', messageId: ID }, { canRewind: true, filesChanged: [] })).toBeNull();
    expect(undone({ do: 'rewind', messageId: ID }, { canRewind: false, error: 'No file checkpoint found' })).toBe(
      'No file checkpoint found',
    );
    expect(undone({ do: 'rewind', messageId: ID }, {})).toMatch(/could not be put back/);
    // These say no by an error.
    expect(undone({ do: 'stop-task', taskId: 'b1' }, {})).toBeNull();
    expect(undone({ do: 'mcp-toggle', server: 'tiny', on: true }, undefined)).toBeNull();
  });
});
