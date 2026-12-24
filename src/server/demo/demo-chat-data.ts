import type { SessionQuestion } from '../../core/api-types.js';
import type { ChatAbout, ChatForm, ChatQueryAnswers, ChatTask, ChatWorkflowAgent } from '../../core/chat/chat-live.js';
import type { ChatRecord } from '../../core/chat/chat-view.js';

/** What the demo's played agent says, runs and asks (demo-chat.ts). All of it made up. */

const EFFORTS = ['low', 'medium', 'high'];

export const ABOUT: ChatAbout = {
  models: [
    {
      value: 'default',
      resolved: 'claude-sonnet',
      name: 'Default (recommended)',
      description: 'The model your plan suggests',
      efforts: EFFORTS,
    },
    { value: 'opus', resolved: 'claude-opus', name: 'Opus', description: 'Most capable, for complex work', efforts: [...EFFORTS, 'max'] },
    { value: 'sonnet', resolved: 'claude-sonnet', name: 'Sonnet', description: 'Best for everyday tasks', efforts: EFFORTS },
    { value: 'haiku', resolved: 'claude-haiku', name: 'Haiku', description: 'Fastest, for quick answers' },
  ],
  modes: ['default', 'acceptEdits', 'plan', 'auto'],
  commands: [
    { name: 'clear', description: 'Start a new conversation with an empty context', aliases: ['reset', 'new'] },
    { name: 'code-review', description: 'Review the current diff for bugs', argumentHint: '[level] [target]' },
    { name: 'compact', description: 'Summarize the conversation to free up context', argumentHint: '[what to keep]' },
    { name: 'context', description: 'Show what fills the context' },
    { name: 'cost', description: 'Show what this session used' },
    { name: 'init', description: 'Write a CLAUDE.md for this codebase' },
    { name: 'model', description: 'Set the model', argumentHint: '[model]' },
    { name: 'pr-comments', description: 'Get the comments of a pull request', argumentHint: '[number]' },
    { name: 'release-notes', description: 'Show what is new in Claude Code' },
    { name: 'review', description: 'Review a pull request', argumentHint: '[number]' },
    { name: 'security-review', description: 'Look for security problems in the changes of this branch' },
    { name: 'simplify', description: 'Look for changed code that could be simpler, and fix it' },
  ],
};

export const TESTS = { command: 'npm test', description: 'Run the tests' };
export const CHECKS: SessionQuestion[] = [
  {
    question: 'Which checks should run before I push?',
    header: 'Checks',
    multiSelect: true,
    options: [
      { label: 'Unit tests', description: 'About a minute' },
      { label: 'Lint and types', description: 'Half a minute' },
      { label: 'Browser tests', description: 'Six minutes' },
    ],
  },
];

export const PLAN = [
  '## Follow a redirect once',
  '',
  'A probe that is answered with a redirect counts as a failure today, so a webhook whose endpoint moved never comes back.',
  '',
  '1. `probe.ts`: follow one redirect, to the same host only.',
  '2. `deliver.ts`: keep refusing them for a delivery: the body would go to an address nobody entered.',
  '3. Tests for a 301 to the same host, to another one, and two in a row.',
  '',
  '**Not in it:** changing the address a webhook has.',
].join('\n');

/** The issue it wants to file, and what the server asks before it does. */
export const ISSUE = { team: 'Payments', title: 'Webhooks: follow a redirect once' };
export const FORM: ChatForm = {
  server: 'linear',
  message: 'A few things are missing before this issue can be filed.',
  fields: [
    { key: 'title', label: 'Title', is: 'text', required: true, first: ISSUE.title },
    { key: 'estimate', label: 'Estimate', about: 'In points', is: 'number' },
    {
      key: 'priority',
      label: 'Priority',
      is: 'pick',
      required: true,
      options: [
        { value: '1', label: 'Urgent' },
        { value: '2', label: 'High' },
        { value: '3', label: 'Medium' },
      ],
    },
    {
      key: 'labels',
      label: 'Labels',
      is: 'picks',
      options: [
        { value: 'bug', label: 'Bug' },
        { value: 'webhooks', label: 'Webhooks' },
        { value: 'customer', label: 'Asked for by a customer' },
      ],
    },
    { key: 'notify', label: 'Tell the team', is: 'yes-no', first: true },
  ],
};
export const PAGE_TO_OPEN: ChatForm = {
  server: 'linear',
  message: 'Sign in to Linear in your browser, then come back here.',
  url: 'https://linear.example.com/oauth/authorize?client_id=dirigent-demo&scope=read,write',
};

/** Prints as it runs, a line at a time. */
export const LONG_OUTPUT = [
  'Running 14 tests using 2 workers',
  '',
  '  ok  1 a delivery that fails is tried again (1.2s)',
  '  ok  2 each try waits twice as long (0.9s)',
  '  ok  3 never more than an hour between two tries (0.4s)',
  '  ok  4 a webhook is disabled after a day of failures (2.1s)',
  '  ok  5 a disabled one is probed every hour (1.8s)',
  '  ok  6 a probe answered with a 200 enables it (1.1s)',
  '  ok  7 a probe answered with a 301 does not (0.7s)',
  '  ok  8 its deliveries go out again, oldest first (3.4s)',
  '  ok  9 the list says when the next try is (0.8s)',
  '  ok 10 Retry now tries at once (1.0s)',
  '  ok 11 a removed webhook is not tried (0.6s)',
  '  ok 12 two servers do not deliver one event twice (4.2s)',
  '  ok 13 the event log keeps each try (0.9s)',
  '  ok 14 a webhook of another shop is not touched (0.5s)',
  '',
  '  14 passed (31.6s)',
];

/** What a subagent does, a step at a time, and what it says it does. */
export const LOOKING: { now: string; records: ChatRecord[] }[] = [
  { now: 'Reading the question', records: [{ kind: 'you', text: 'Find every place that sends a request to a customer’s endpoint.' }] },
  {
    now: 'Searching for fetch(',
    records: [{ kind: 'tool', id: 'toolu_look_1', name: 'Grep', input: { pattern: 'fetch\\(', path: 'src' } }],
  },
  {
    now: 'Reading src/webhooks/deliver.ts',
    records: [
      {
        kind: 'tool-result',
        toolId: 'toolu_look_1',
        text: 'src/webhooks/deliver.ts:9\nsrc/webhooks/probe.ts:14\nsrc/payments/gateway.ts:52',
        isError: false,
      },
      { kind: 'tool', id: 'toolu_look_2', name: 'Read', input: { file_path: 'src/webhooks/deliver.ts' } },
    ],
  },
  {
    now: 'Reading src/webhooks/probe.ts',
    records: [
      {
        kind: 'tool-result',
        toolId: 'toolu_look_2',
        text: "9\t  const res = await fetch(hook.url, { method: 'POST', redirect: 'error' });",
        isError: false,
      },
      { kind: 'tool', id: 'toolu_look_3', name: 'Read', input: { file_path: 'src/webhooks/probe.ts' } },
    ],
  },
  {
    now: 'Writing its answer',
    records: [
      {
        kind: 'tool-result',
        toolId: 'toolu_look_3',
        text: "14\t  const res = await fetch(hook.url, { method: 'HEAD', redirect: 'manual' });",
        isError: false,
      },
    ],
  },
  {
    now: 'Writing its answer',
    records: [
      {
        kind: 'text',
        text: 'Two places send one: `deliver.ts:9`, which refuses a redirect, and `probe.ts:14`, which looks at it by hand. `gateway.ts:52` is our own payment provider.',
      },
    ],
  },
];
export const FOUND = 'Two places send one: deliver.ts:9, which refuses a redirect, and probe.ts:14, which looks at it by hand.';

type Workflow = NonNullable<ChatTask['workflow']>;
export const REVIEW: Workflow = {
  phases: ['Look', 'Check', 'Write up'],
  agents: [
    { label: 'Bugs', phase: 'Look', is: 'waiting' },
    { label: 'Security', phase: 'Look', is: 'waiting' },
    { label: 'Tests', phase: 'Look', is: 'waiting' },
    { label: 'Is it a real bug?', phase: 'Check', is: 'waiting' },
    { label: 'Can it be reached?', phase: 'Check', is: 'waiting' },
    { label: 'Report', phase: 'Write up', is: 'waiting' },
  ],
};
/** What each of its agents answers, in their order. */
export const REVIEW_ANSWERS = [
  'One: a probe that times out is never closed.',
  'Nothing: a redirect to another host is refused.',
  'No test has two servers probe the same webhook.',
  'Yes: the socket stays open for two minutes.',
  'Only by a webhook that is disabled already.',
  'One bug to fix, one test to add. Nothing that must hold the pull request.',
];
/** Its state after so many steps: they go in their phases, and each phase waits for the one before. */
export function reviewAfter(steps: number, idOf: (agent: number) => string): Workflow {
  let step = 0;
  const agents = REVIEW.phases.flatMap((phase) => {
    const of = REVIEW.agents.flatMap((a, i) => (a.phase === phase ? [{ ...a, i }] : []));
    const begins = step;
    step += of.length;
    return of.map(({ i, ...a }, n): ChatWorkflowAgent => {
      if (steps < begins) return a;
      const done = steps > begins + n;
      return {
        ...a,
        id: idOf(i),
        is: done ? 'done' : 'running',
        tokens: done ? 14_000 + 2_300 * i : 3_000 + 900 * (steps - begins),
        toolUses: done ? 6 + i : 2,
        ...(done ? { ms: 9_000 + 1_700 * i, result: REVIEW_ANSWERS[i] } : {}),
      };
    });
  });
  return { phases: REVIEW.phases, agents };
}

/** What fills a context, as shares of what is used. */
const PARTS: [name: string, share: number][] = [
  ['Messages', 0.72],
  ['System tools', 0.14],
  ['MCP tools', 0.07],
  ['Memory files', 0.04],
  ['System prompt', 0.03],
];
export const contextOf = ({ used, window }: { used: number; window: number }): ChatQueryAnswers['context'] => ({
  used,
  window,
  compactAt: Math.round(window * 0.92),
  parts: [
    ...PARTS.map(([name, share]) => ({ name, tokens: Math.round(used * share), kind: 'used' as const })),
    { name: 'Kept free to compact', tokens: Math.round(window * 0.08), kind: 'buffer' },
    { name: 'Free', tokens: Math.max(0, Math.round(window * 0.92) - used), kind: 'free' },
  ],
});

export const USED: Omit<ChatQueryAnswers['usage'], 'limits'> = {
  costUsd: 1.84,
  ms: 14 * 60_000,
  models: [
    { name: 'Sonnet', input: 412_000, output: 21_400, costUsd: 1.71 },
    { name: 'Haiku', input: 38_000, output: 2_100, costUsd: 0.13 },
  ],
};

export const SERVERS: ChatQueryAnswers['mcp']['servers'] = [
  { name: 'github', is: 'connected', tools: 26 },
  { name: 'linear', is: 'needs-auth' },
  { name: 'postgres', is: 'failed', error: 'connect ECONNREFUSED 127.0.0.1:5432' },
];

export const RULES: ChatQueryAnswers['rules']['rules'] = [
  { rule: 'Bash(npm test:*)', does: 'allow', where: '.claude/settings.json' },
  { rule: 'Bash(git push:*)', does: 'ask', where: '.claude/settings.json' },
  { rule: 'Read(.env)', does: 'deny', where: '.claude/settings.json' },
  { rule: 'WebFetch(domain:docs.example.com)', does: 'allow', where: 'your own settings' },
];

export const FILES = [
  'README.md',
  'package.json',
  'src/',
  'src/webhooks/',
  'src/webhooks/backoff.ts',
  'src/webhooks/deliver.ts',
  'src/webhooks/probe.ts',
  'src/webhooks/queue.ts',
  'src/payments/gateway.ts',
  'tests/webhooks/backoff.test.ts',
  'tests/webhooks/probe.test.ts',
];

/** Other conversations of the same folder: how long ago, and what was said. */
export const EARLIER: { hoursAgo: number; records: ChatRecord[][] }[] = [
  {
    hoursAgo: 26,
    records: [
      [{ kind: 'you', text: 'Why does the webhook list take four seconds to open?' }],
      [{ kind: 'text', text: 'It counts the deliveries of each webhook with a query of its own. One query for all of them takes 40 ms.' }],
    ],
  },
  {
    hoursAgo: 73,
    records: [
      [{ kind: 'you', text: 'What would it take to sign our webhooks?' }],
      [
        {
          kind: 'text',
          text: 'A secret for each webhook, a header with the signature of the body, and a page that shows how to check it. About a day.',
        },
      ],
    ],
  },
];
