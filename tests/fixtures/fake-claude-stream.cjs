/**
 * A stand-in for Claude Code without a terminal (`claude -p --input-format stream-json --output-format stream-json
 * --permission-prompt-tool stdio …`), for tests of a session in Chat. It speaks the lines recorded from the real one
 * (2.1.356, 2026-12-22, and what becomes of a message 2.1.357, 2026-12-23; docs/specs/2026-12-22-session-chat.md, "The
 * lines themselves"; tasks, questions and acts 2.1.358, 2026-12-24-chat-complete.md) in their recorded order, with made-up ids, and no model behind it: what it does is chosen by words in
 * the message.
 *
 * Starting it. Put it on a PATH as `claude`: on Windows a `claude.cmd` beside a copy of this file, holding
 * `@node "%~dp0fake-claude-stream.cjs" %*`; elsewhere an executable `claude`: `#!/bin/sh`, `exec node <this file> "$@"`.
 * Of its arguments it reads `--version` and `--resume <id>` (no such conversation: said on stderr, exit 1).
 *
 * Words in a message (several may be combined where that makes sense: "stay slow"):
 *   (none of these)    answers "You said: <the message>", piece by piece; says how many pictures came with it
 *   think              a thinking block first (its text is empty, as the real one's), and how much it thinks
 *   slow               counts "1 2 3 …" until it is interrupted
 *   ask                asks to write a.txt, then says what became of it
 *   two asks           two calls in one message, a.txt and b.txt: the second is asked once the first is answered
 *   background         as a subagent that works on in the background would: asks to write a.txt, and its turn ends all the
 *                      same, that ask still waiting (NOT recorded)
 *   question           a question menu: "Which size?" (one) and "Which colours?" (several); then repeats the answers
 *   form               an MCP server's form (`city`, `nights`), then says what it was answered
 *   task               starts a command that runs on in the background, and its turn ends; "task ends" ends them all by
 *                      themselves, "task fails" too, but as failed
 *   subagent           a subagent its turn waits for, until it is stopped or put in the background
 *   compact            compacts its context
 *   retry              its API refuses it once, for 50 ms
 *   limits             says what is used of the plan
 *   unknown request    asks something of its own that nobody knows, waits for the answer, and says it
 *   garbage            lines that aren't JSON, and JSON of no known shape, before it answers
 *   huge               answers with one line of 8 MB, of two-byte letters
 *   locale             says the LC_CTYPE it was started with
 *   join               sent during a turn: taken into that turn, with no turn of its own (the real one does so with any
 *                      message once a tool of the turn is done)
 *   lose               never heard of again (NOT recorded)
 *   drop               cancelled without ever being started: no turn follows (NOT recorded)
 *   stay               from now on it ignores the end of its input
 *   die [n] [quietly]  writes a little, says why on stderr (not with "quietly"), ends with exit code n (3)
 *   start a child      starts a process that runs on and holds its output, and says so
 *   leave a child      the same, and ends with exit code 0
 *   /clear             a new conversation; the id in `conversation_reset` is NOT its id, as the real one's isn't
 *   /context           answers without a model; /permissions: "isn't available in this environment"
 * A message during a turn waits for its end. All that wait then are ONE turn, one line in the conversation under the last
 * one's id, and each is said to be started and completed; a / command is a turn of its own. A turn that is cut ends with
 * `cancelled` for its messages. A denied call ends the turn when the answer says `interrupt`.
 * An interrupt before the turn of a message has started is answered like any other, and stops nothing. What runs in the
 * background ends with an interrupt, unless `initialize` said `perTaskStopAffordance`.
 * The end of its input ends it: at once when idle, in the middle of a turn only 5.1 s later.
 *
 * Requests it answers: initialize, interrupt, set_permission_mode, set_model (the model "no-answer": never answered;
 * "slow-answer": the small one, 200 ms later), apply_flag_settings (an effort), get_settings, get_context_usage (1000 tokens
 * more with each turn), get_usage, file_suggestions, get_task_output, list_permission_rules, mcp_status, mcp_toggle,
 * mcp_reconnect (the server "slow": never answered), stop_task, background_tasks, cancel_async_message, rewind_files (only
 * with file checkpoints on); anything else with an error, and so a mode or a model it doesn't have. What it says holds what
 * the real one's does and nobody may be told: the marked "hush". "Don't
 * ask again" (`updatedPermissions` with a `setMode`) puts it in that mode; in acceptEdits it asks before no write. It never
 * writes the files it is asked for.
 *
 * Its conversation is kept as Claude Code keeps it, for the page to read: `<config folder>/projects/<folder>/<id>.jsonl`,
 * the config folder being CLAUDE_CONFIG_DIR or ~/.claude. Give it a HOME of its own (tests/setup/isolate-home.ts does).
 *
 * FAKE_CLAUDE_PIDS  a file: its pid, and that of a child it leaves, a line each, for the test to sweep
 * FAKE_CLAUDE_LOG   a file: `{"argv", "cwd", "port", "claudeEnv": <names of the CLAUDE… variables it was given>}` as it
 *                   starts, then `{"in": <line>}` for each line it is sent
 * FAKE_CLAUDE_NO_HELLO  set: it refuses `initialize`, as it does a request it doesn't know, and takes messages all the same
 */
'use strict';
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { setTimeout: sleep } = require('node:timers/promises');

const VERSION = '2.1.356';
/** Between two pieces of a text. */
const PIECE_MS = 10;
/** Between a message and the start of its turn, as measured. */
const TAKE_MS = 5;
/** What the end of its input takes in the middle of a turn, as measured. */
const END_IN_TURN_MS = 5100;

const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log(`${VERSION} (Claude Code)`);
  return;
}

const append = (file, text) => file && fs.appendFileSync(file, `${text}\n`);
append(process.env.FAKE_CLAUDE_PIDS, process.pid);
const inherited = Object.keys(process.env).filter((name) => name.startsWith('CLAUDE'));
append(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ argv: args, cwd: process.cwd(), port: process.env.PORT, claudeEnv: inherited }));

// ---- What it is: its conversation, model and mode --------------------------------------------------------------------

const MODELS = [
  {
    value: 'default',
    resolvedModel: 'claude-large-1',
    displayName: 'Default (recommended)',
    description: 'Large 1',
    supportsAutoMode: true,
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'max'],
  },
  { value: 'small', resolvedModel: 'claude-small-1', displayName: 'Small 1', description: 'Fastest for quick answers' },
  { value: 'claude-large-0', resolvedModel: 'claude-large-0', displayName: 'Large 0', description: 'The one before', overflow: true },
];
const MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'default', 'dontAsk', 'plan'];
const COMMANDS = [
  {
    name: 'clear',
    description: 'Start a new session with empty context',
    argumentHint: '[name]',
    aliases: ['reset', 'new'],
    builtin: true,
  },
  {
    name: 'compact',
    description: 'Free up context by summarizing the conversation so far',
    argumentHint: '<optional instructions>',
    builtin: true,
  },
  { name: 'context', description: 'Show what fills the context', argumentHint: '', builtin: true },
  { name: 'doctor', description: 'Check the installation', argumentHint: '', builtin: true },
];
const TERMINAL_COMMANDS = ['doctor', 'color'];

const resumed = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null;
let session = resumed ?? randomUUID();
let model = 'claude-large-1';
let mode = 'default';
let effort = 'high';
/** Whoever talks to it can stop each task by itself. */
let stopsEach = false;
/** Its MCP servers: whether each is on. */
const servers = new Map([['tiny', true]]);
let turns = 0;

const projectDir = path.join(
  process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
  'projects',
  process.cwd().replace(/[^A-Za-z0-9]/g, '-'),
);
const conversationFile = () => path.join(projectDir, `${session}.jsonl`);
if (resumed && !fs.existsSync(conversationFile())) {
  console.error(`No conversation found with session ID: ${resumed}`);
  process.exitCode = 1;
  return;
}

/** The line written last: each names the one before it. */
let parentUuid = null;
/** Put a line in the conversation file. */
function keep(line) {
  fs.mkdirSync(projectDir, { recursive: true });
  const uuid = line.uuid ?? randomUUID();
  const about = { sessionId: session, cwd: process.cwd(), version: VERSION, entrypoint: 'sdk-cli', userType: 'external' };
  const whole = { parentUuid, isSidechain: false, ...line, uuid, timestamp: new Date().toISOString(), ...about };
  append(conversationFile(), JSON.stringify(whole));
  parentUuid = uuid;
}

// ---- What it writes --------------------------------------------------------------------------------------------------

const out = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
/** A line of the conversation's: with its id, and one of its own. */
const say = (line) => out({ ...line, session_id: session, uuid: line.uuid ?? randomUUID() });
const stream = (event) => say({ type: 'stream_event', event, parent_tool_use_id: null });

const init = () =>
  say({
    type: 'system',
    subtype: 'init',
    cwd: process.cwd(),
    tools: ['Write', 'AskUserQuestion'],
    mcp_servers: [],
    model,
    permissionMode: mode,
    slash_commands: COMMANDS.map((c) => c.name),
    terminal_slash_commands: TERMINAL_COMMANDS,
    claude_code_version: VERSION,
  });
const status = (what) => say({ type: 'system', subtype: 'status', status: null, ...what });
const lifecycle = (m, state) => m.uuid && say({ type: 'command_lifecycle', command_uuid: m.uuid, state });
/** The end of a turn. `type` comes late in the real line too, and its count is 0 also while a message waits (recorded). */
const result = (what) =>
  say({
    subtype: 'success',
    is_error: false,
    num_turns: 1,
    permission_denials: [],
    ...(turn ? { duration_ms: Date.now() - turn.since } : {}),
    ...what,
    type: 'result',
    queued_turn_count: 0,
  });

const messageId = () => `msg_${randomUUID().replaceAll('-', '')}`;
/** One block of the agent's: its whole line, and the same in the conversation file. */
function agentBlock(id, block, from = model) {
  const message = { model: from, id, type: 'message', role: 'assistant', content: [block], stop_reason: null };
  say({ type: 'assistant', message, parent_tool_use_id: null });
  keep({ type: 'assistant', message });
}
/** A line in your name that you didn't write: a tool's result, an interrupt. */
function userLine(content, more = {}) {
  const message = { role: 'user', content };
  say({ type: 'user', message, parent_tool_use_id: null, ...more });
  keep({ type: 'user', message, ...more });
}
const toolResult = (toolId, content, isError) =>
  userLine([{ type: 'tool_result', content, tool_use_id: toolId, ...(isError ? { is_error: true } : {}) }]);

const messageStart = (id) => stream({ type: 'message_start', message: { model, id, type: 'message', role: 'assistant', content: [] } });
function messageStop(reason) {
  stream({ type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null } });
  stream({ type: 'message_stop' });
}

/** A message of one text, written piece by piece. Interrupted: what there is so far is the message. */
async function write(pieces, { thinking = false } = {}) {
  const id = messageId();
  messageStart(id);
  let index = 0;
  if (thinking) {
    stream({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
    stream({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: '', estimated_tokens: 50 } });
    for (const n of [50, 100, 150]) {
      say({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: n, estimated_tokens_delta: 50 });
      await pause(PIECE_MS);
    }
    await pause(2 * PIECE_MS);
    agentBlock(id, { type: 'thinking', thinking: '', signature: 'c2lnbmF0dXJl' });
    stream({ type: 'content_block_stop', index });
    index++;
  }
  stream({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
  let text = '';
  try {
    for (const piece of pieces) {
      text += piece;
      stream({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } });
      await pause(PIECE_MS);
    }
  } finally {
    agentBlock(id, { type: 'text', text });
    stream({ type: 'content_block_stop', index });
    messageStop(turn.stop.signal.aborted ? null : 'end_turn');
  }
}
const words = (text) => text.split(/(?<= )/);
function* counting() {
  for (let n = 1; ; n++) yield `${n} `;
}

/** A call of a tool, as it is written. */
function toolBlock(id, index, call) {
  stream({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } });
  stream({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } });
  agentBlock(id, { type: 'tool_use', id: call.id, name: call.name, input: call.input });
  stream({ type: 'content_block_stop', index });
}

// ---- What it asks ----------------------------------------------------------------------------------------------------

/** The request it waits on: one at a time. */
let waiting = null;
/** Ask, and wait for the answer (`control_response`'s `response`). */
function request(what) {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    waiting = { id, resolve };
    turn.stop.signal.addEventListener('abort', () => reject(turn.stop.signal.reason), { once: true });
    out({ type: 'control_request', request_id: id, request: what });
  });
}

const REJECTED = "The user doesn't want to proceed with this tool use. The tool use was rejected. STOP what you are doing.";
/** Ask whether a call may run. Null: it may; else why not. */
async function permission(call, suggestions) {
  const { response } = await request({
    subtype: 'can_use_tool',
    tool_name: call.name,
    display_name: call.name,
    input: call.input,
    ...(suggestions ? { description: path.basename(call.input.file_path), permission_suggestions: suggestions } : {}),
    tool_use_id: call.id,
  });
  if (response.behavior === 'allow') {
    call.input = response.updatedInput;
    for (const p of response.updatedPermissions ?? []) if (p.type === 'setMode') setMode(p.mode);
    return null;
  }
  if (response.interrupt) {
    turn.stop.abort();
    throw turn.stop.signal.reason;
  }
  return response.message;
}

/** An ask no turn waits for: neither the end of one nor what comes after it takes it back. */
function askInBackground() {
  const id = randomUUID();
  waiting = { id, resolve: () => {} };
  const input = { file_path: path.join(process.cwd(), 'a.txt'), content: '1' };
  const what = { subtype: 'can_use_tool', tool_name: 'Write', display_name: 'Write', input, tool_use_id: `toolu_${id}` };
  out({ type: 'control_request', request_id: id, request: what });
}

function setMode(to) {
  mode = to;
  status({ permissionMode: mode });
}

/** Write these files, each asked for first, and say what became of them. */
async function writeFiles(names) {
  const id = messageId();
  const calls = names.map((name, i) => ({
    id: `toolu_${randomUUID().replaceAll('-', '')}`,
    name: 'Write',
    input: { file_path: path.join(process.cwd(), name), content: String(i + 1) },
  }));
  turn.calls = [...calls];
  const said = [];
  messageStart(id);
  toolBlock(id, 0, calls[0]);
  for (const [i, call] of calls.entries()) {
    const asked = mode === 'acceptEdits' ? null : permission(call, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
    // The next call of the message is still being written while the first one is asked about.
    if (i === 0) {
      calls.slice(1).forEach((c, k) => toolBlock(id, k + 1, c));
      messageStop('tool_use');
    }
    const refused = await asked;
    turn.calls.shift();
    toolResult(call.id, refused ?? `File created successfully at: ${call.input.file_path}`, refused !== null);
    said.push(refused === null ? `Wrote ${names[i]}.` : `Not ${names[i]}: ${refused}`);
  }
  await write(words(said.join(' ')));
}

async function askQuestions() {
  const id = messageId();
  const option = (label) => ({ label, description: `${label}, that is` });
  const call = {
    id: `toolu_${randomUUID().replaceAll('-', '')}`,
    name: 'AskUserQuestion',
    input: {
      questions: [
        { question: 'Which size?', header: 'Size', options: ['Small', 'Large'].map(option), multiSelect: false },
        { question: 'Which colours?', header: 'Colours', options: ['Red', 'Green', 'Blue'].map(option), multiSelect: true },
      ],
    },
  };
  turn.calls = [call];
  messageStart(id);
  toolBlock(id, 0, call);
  const asked = permission(call);
  messageStop('tool_use');
  const refused = await asked;
  turn.calls = [];
  const answers = Object.entries(call.input.answers ?? {}).map(([q, a]) => `"${q}"="${a}"`);
  toolResult(call.id, refused ?? `The user answered: ${answers.join(', ')}.`, refused !== null);
  await write(words(refused ?? `You answered ${answers.join(', ')}`));
}

/** What an MCP server asks for. */
async function askForm() {
  const requested_schema = {
    type: 'object',
    properties: { city: { type: 'string', title: 'City' }, nights: { type: 'integer', minimum: 1 } },
    required: ['city'],
  };
  const what = { subtype: 'elicitation', mcp_server_name: 'tiny', message: 'Where to?', mode: 'form', requested_schema };
  const { response } = await request({ ...what, property_order: ['city', 'nights'] });
  await write(words(`The form was answered: ${JSON.stringify(response)}`));
}

// ---- What it runs beside its words -----------------------------------------------------------------------------------

/** Those that run: id → its lines' fields, whether in the background, and what it is that waits for it. */
const tasks = new Map();
const system = (subtype, what) => say({ type: 'system', subtype, ...what });
const listTasks = () =>
  system('background_tasks_changed', {
    tasks: [...tasks].filter(([, t]) => t.background).map(([task_id, { about }]) => ({ task_id, ...about, start_time: Date.now() })),
  });

function startTask(background, about, done = () => {}) {
  const id = `t${randomUUID().slice(0, 8)}`;
  const toolId = `toolu_${randomUUID().replaceAll('-', '')}`;
  tasks.set(id, { about, toolId, background, done });
  // The list is written before the one it lists is said to start, as recorded.
  if (background) listTasks();
  system('task_started', { task_id: id, tool_use_id: toolId, ...about, is_backgrounded: background });
  return id;
}

/** Its end: a notification for one its turn waited for; the change, the notification, then the list for one in the background. */
function endTask(id, status) {
  const { toolId, background, done } = tasks.get(id);
  tasks.delete(id);
  if (background)
    system('task_updated', { task_id: id, patch: { status: status === 'stopped' ? 'killed' : status, end_time: Date.now() } });
  system('task_notification', { task_id: id, tool_use_id: toolId, status, summary: 'It ended', output_file: '/tmp/hush' });
  if (background) listTasks();
  done(status);
}

const COMMAND = { task_type: 'local_bash', description: 'Watch the files' };
const AGENT = { task_type: 'local_agent', description: 'Look around', subagent_type: 'Explore' };

/** One its turn waits for: ended by a stop, or goes on without it. */
async function runSubagent() {
  let id;
  const over = new Promise((resolve) => (id = startTask(false, AGENT, resolve)));
  const cut = new Promise((_, reject) => {
    turn.stop.signal.addEventListener('abort', () => reject(turn.stop.signal.reason), { once: true });
  });
  const { toolId } = tasks.get(id);
  for (let n = 1; n <= 3; n++) {
    const usage = { total_tokens: 1000 * n, tool_uses: n, duration_ms: 10 * n };
    system('task_progress', { task_id: id, tool_use_id: toolId, description: `Reading ${n}.ts`, usage });
  }
  try {
    await write([`The subagent: ${await Promise.race([over, cut])}`]);
  } finally {
    if (!tasks.get(id)?.background) tasks.delete(id); // cut with its turn, and nothing said of it
  }
}

/** `background_tasks`: the one of that call. */
function putInBackground(toolId) {
  const [id, task] = [...tasks].find(([, t]) => t.toolId === toolId && !t.background) ?? [];
  if (!task) return false;
  task.background = true;
  listTasks();
  system('task_updated', { task_id: id, patch: { is_backgrounded: true } });
  task.done('goes on');
  return true;
}

// ---- A turn ----------------------------------------------------------------------------------------------------------

/** Messages that wait for the running turn to end. */
const queue = [];
/** It works through them. */
let busy = false;
/** The running turn: `stop` interrupts it, `calls` are the tool calls without a result yet. */
let turn = null;
/** Wait, unless the turn is interrupted. */
const pause = (ms) => sleep(ms, undefined, { signal: turn.stop.signal });

const blocks = (m) => (typeof m.message.content === 'string' ? [{ type: 'text', text: m.message.content }] : m.message.content);
const textOf = (m) =>
  blocks(m)
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
const has = (text, word) => new RegExp(`\\b${word}\\b`).test(text);

function receive(m) {
  lifecycle(m, 'queued');
  if (has(textOf(m), 'lose')) return;
  if (has(textOf(m), 'drop')) return lifecycle(m, 'cancelled');
  if (turn && has(textOf(m), 'join')) {
    say({ type: 'user', message: m.message, uuid: m.uuid, parent_tool_use_id: null, isReplay: true });
    lifecycle(m, 'started');
    keep({
      type: 'attachment',
      attachment: { type: 'queued_command', prompt: m.message.content, source_uuid: m.uuid, commandMode: 'prompt' },
    });
    turn.joined.push(m);
    return;
  }
  queue.push(m);
  if (!busy) void work();
}

const isCommand = (m) => textOf(m).startsWith('/');
/** What the next turn takes: a command alone, else all that wait before one. */
function nextGroup() {
  const end = queue.findIndex(isCommand);
  return queue.splice(0, end === 0 ? 1 : end < 0 ? queue.length : end);
}
/** Several messages as the one its turn is about: their texts a line each, under the last one's id. */
function asOne(group) {
  const last = group.at(-1);
  const content = group.flatMap((m) => blocks(m).map((b) => (m !== last && b.type === 'text' ? { ...b, text: `${b.text}\n` } : b)));
  return group.length === 1 ? last : { ...last, message: { ...last.message, content } };
}
/** What became of these: their turn is over, or it was cut. */
const ends = (group) => group.forEach((m) => lifecycle(m, turn.stop.signal.aborted ? 'cancelled' : 'completed'));

async function work() {
  busy = true;
  while (queue.length) {
    const group = nextGroup();
    await sleep(TAKE_MS);
    turns++;
    turn = { stop: new AbortController(), calls: [], joined: [], since: Date.now() };
    for (const m of group.slice(0, -1)) say({ type: 'user', message: m.message, uuid: m.uuid, parent_tool_use_id: null, isReplay: true });
    for (const m of group) lifecycle(m, 'started');
    await take(asOne(group));
    ends(group);
    turn = null;
  }
  busy = false;
  if (inputEnded) leave(0);
}

async function take(m) {
  const text = textOf(m);
  if (text.startsWith('/') && command(text, m.uuid)) return;
  init();
  status({ status: 'requesting' });
  const uuid = m.uuid ?? randomUUID();
  keep({ type: 'user', message: m.message, uuid });
  say({ type: 'user', message: m.message, uuid, parent_tool_use_id: null, isReplay: true });
  try {
    await act(text, blocks(m).filter((b) => b.type === 'image').length);
    ends(turn.joined);
    result({ result: 'done', terminal_reason: 'completed' });
  } catch (err) {
    if (!turn.stop.signal.aborted) throw err;
    for (const call of turn.calls) toolResult(call.id, REJECTED, true);
    const inTool = turn.calls.length > 0;
    userLine([{ type: 'text', text: `[Request interrupted by user${inTool ? ' for tool use' : ''}]` }]);
    ends(turn.joined);
    result({ subtype: 'error_during_execution', is_error: true, terminal_reason: inTool ? 'aborted_tools' : 'aborted_streaming' });
  }
}

async function act(text, pictures) {
  if (has(text, 'stay')) stayAlive ??= setInterval(() => {}, 1000);
  if (has(text, 'die')) return die(text);
  if (has(text, 'leave a child')) return (startAChild(), leave(0));
  if (has(text, 'start a child')) return (startAChild(), write(['Started one.']));
  if (has(text, 'slow')) return write(counting());
  if (has(text, 'background')) return (askInBackground(), write(['It works on.']));
  if (has(text, 'two asks')) return writeFiles(['a.txt', 'b.txt']);
  if (has(text, 'ask')) return writeFiles(['a.txt']);
  if (has(text, 'question')) return askQuestions();
  if (has(text, 'form')) return askForm();
  if (/\btask (ends|fails)\b/.test(text)) {
    for (const id of [...tasks.keys()]) endTask(id, has(text, 'fails') ? 'failed' : 'completed');
    return write(['Over.']);
  }
  if (has(text, 'task')) return (startTask(true, COMMAND), write(['It runs.']));
  if (has(text, 'subagent')) return runSubagent();
  if (has(text, 'compact')) {
    status({ status: 'compacting' });
    await pause(5 * PIECE_MS);
    system('compact_boundary', { compact_metadata: { trigger: 'manual', pre_tokens: 1000 * turns } });
    turns = 0;
    return status({ status: null, compact_result: 'success' });
  }
  if (has(text, 'retry')) {
    system('api_retry', { attempt: 1, max_retries: 10, retry_delay_ms: 50, error_status: 529, error: 'overloaded' });
    await pause(50);
  }
  if (has(text, 'limits')) {
    const five_hour = { status: 'allowed', utilization: 0.42, resetsAt: 1798124400 };
    say({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour } } });
  }
  if (has(text, 'huge')) return write([`-${'ž'.repeat(4 * 1024 * 1024)}`]);
  if (has(text, 'locale')) return write([process.env.LC_CTYPE || 'none']);
  if (has(text, 'unknown request')) {
    const answer = await request({ subtype: 'made_up_request', what: 'nobody knows' });
    return write(words(`It was answered: ${answer.error ?? JSON.stringify(answer.response)}`));
  }
  if (has(text, 'garbage')) {
    process.stdout.write('this is not JSON\n\n{"type":"assistant","message":{"content":[\n[1,2]\nnull\n"text"\n');
    say({ type: 'made_up_line', text: 'of no known shape' });
    out({ type: 'stream_event', event: null });
  }
  await write(words(`You said: ${text}${pictures ? ` (pictures: ${pictures})` : ''}`), { thinking: has(text, 'think') });
}

/** A command that needs no model. False: it isn't one, so it is a message like any other. */
function command(text, uuid) {
  const [name] = text.slice(1).split(' ');
  if (!['clear', 'context', 'permissions'].includes(name)) return false;
  if (name === 'clear') {
    const id = randomUUID();
    say({ type: 'conversation_reset', new_conversation_id: id, uuid: id, trigger: 'clear' });
    session = randomUUID();
    parentUuid = null;
  }
  init();
  const message = { role: 'user', content: `<command-name>/${name}</command-name>\n<command-args></command-args>` };
  const caveat = '<local-command-caveat>The command below was run directly, not sent to you as a request.</local-command-caveat>';
  keep({ type: 'user', message: { role: 'user', content: caveat }, isMeta: true });
  keep({ type: 'user', message, uuid });
  say({ type: 'user', message, uuid, parent_tool_use_id: null, isReplay: true });
  const printed = { clear: '', context: '## Context Usage\n\n12% used', permissions: "/permissions isn't available in this environment." }[
    name
  ];
  if (printed) {
    const answer = {
      id: randomUUID(),
      model: '<synthetic>',
      role: 'assistant',
      type: 'message',
      content: [{ type: 'text', text: printed }],
    };
    say({ type: 'assistant', message: answer, parent_tool_use_id: null });
  }
  keep({ type: 'system', subtype: 'local_command', content: `<local-command-stdout>${printed}</local-command-stdout>` });
  result({ num_turns: 0, result: printed, local_command: true });
  return true;
}

// ---- Its end ---------------------------------------------------------------------------------------------------------

let inputEnded = false;
/** With "stay": what keeps it running once its input has ended. */
let stayAlive = null;

/** End by letting go of everything, so what it wrote is out first (`process.exit` can cut it). */
function leave(code) {
  process.exitCode = code;
  clearInterval(stayAlive);
  process.stdin.destroy();
  return new Promise(() => {}); // the turn never ends
}

async function die(text) {
  stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Last words' } });
  if (!has(text, 'quietly')) process.stderr.write('\x1b[31mfake-claude: out of memory\x1b[39m\n  at the worst moment\n');
  return leave(Number(/\bdie (\d+)/.exec(text)?.[1] ?? 3));
}

function startAChild() {
  // Detached: on Windows a child of Node's ends with it otherwise. It ends by itself, should no test sweep it.
  const options = { stdio: ['ignore', 'inherit', 'inherit'], detached: true, windowsHide: true };
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], options);
  append(process.env.FAKE_CLAUDE_PIDS, child.pid);
  child.unref();
}

// ---- What it is told -------------------------------------------------------------------------------------------------

const succeed = (id, response) => out({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
const fail = (id, error, code, more) =>
  out({ type: 'control_response', response: { subtype: 'error', request_id: id, error, error_code: code, ...more } });

function control(id, what) {
  switch (what.subtype) {
    case process.env.FAKE_CLAUDE_NO_HELLO && 'initialize':
      return fail(id, 'Unsupported control request subtype: initialize', 'unsupported_request');
    case 'initialize':
      stopsEach = what.perTaskStopAffordance === true;
      return succeed(id, {
        commands: COMMANDS,
        models: MODELS,
        current_permission_mode: mode,
        // Nobody else's business: a page is never told these.
        account: { email: 'ana@example.com', organization: 'Example Ltd' },
        user_output_styles_dir: '/home/ana/.claude/output-styles',
        pid: process.pid,
      });
    case 'interrupt':
      if (waiting && turn) out({ type: 'control_cancel_request', request_id: waiting.id });
      waiting = null;
      succeed(id, { still_queued: queue.map((m) => m.uuid).filter(Boolean) });
      if (!stopsEach) for (const [task, { background }] of [...tasks]) if (background) endTask(task, 'stopped');
      return turn?.stop.abort();
    case 'set_permission_mode':
      if (!MODES.includes(what.mode)) return fail(id, `Cannot set permission mode: must be one of ${MODES.join(', ')}`, 'invalid_mode');
      succeed(id, { mode: what.mode });
      return setMode(what.mode);
    case 'set_model': {
      if (what.model === 'no-answer') return;
      if (what.model === 'slow-answer') return void setTimeout(() => control(id, { ...what, model: 'small' }), 200);
      const found = MODELS.find((m) => m.value === what.model || m.resolvedModel === what.model);
      if (!found) return fail(id, `Model '${what.model}' not found`, 'not_found', { model });
      model = found.resolvedModel;
      return succeed(id, { model });
    }
    case 'apply_flag_settings':
      effort = what.settings.effortLevel ?? effort;
      return succeed(id, {});
    case 'get_settings':
      return succeed(id, { applied: { model, effort, ultracode: false }, effective: { env: { TOKEN: 'hush' } }, sources: [] });
    case 'get_context_usage':
      return succeed(id, {
        categories: [{ id: 'messages', name: 'Messages', tokens: 1000 * turns, kind: 'used' }],
        totalTokens: 1000 * turns,
        maxTokens: 200_000,
        isAutoCompactEnabled: false,
        memoryFiles: [{ path: '/home/hush/CLAUDE.md' }],
      });
    case 'get_usage':
      return succeed(id, {
        session: { total_cost_usd: 0.01, total_duration_ms: 5, model_usage: { [model]: { inputTokens: 1, outputTokens: 2 } } },
        account: { email: 'hush@example.com' },
        rate_limits: { seven_day: { utilization: 12, resets_at: '2026-12-31T00:00:00Z' } },
      });
    case 'file_suggestions':
      return succeed(id, { suggestions: ['src/a.ts', 'src/b/'].filter((p) => p.includes(what.query)).map((p) => ({ path: p })) });
    case 'get_task_output':
      return tasks.has(what.task_id)
        ? succeed(id, { output: '\x1b[32mready\x1b[0m\r\n', total_bytes: 20, truncated: false })
        : fail(id, `No task found with ID: ${what.task_id}`);
    case 'list_permission_rules':
      return succeed(id, { state: { rules: [{ behavior: 'deny', source: 'projectSettings', rule: 'Read(./secrets/**)' }] } });
    case 'mcp_status':
      return succeed(id, {
        mcpServers: [...servers].map(([name, on]) => ({
          name,
          status: on ? 'connected' : 'disabled',
          config: { command: 'node', args: ['--token', 'hush'], env: { TOKEN: 'hush' } },
        })),
      });
    case 'mcp_toggle':
    case 'mcp_reconnect':
      if (what.serverName === 'slow') return;
      if (!servers.has(what.serverName)) return fail(id, `Server not found: ${what.serverName}`);
      if (what.subtype === 'mcp_toggle') servers.set(what.serverName, what.enabled);
      return succeed(id);
    case 'stop_task':
      if (tasks.has(what.task_id)) endTask(what.task_id, 'stopped');
      return succeed(id, {}); // to one it doesn't know too
    case 'background_tasks':
      return succeed(id, { backgrounded: putInBackground(what.tool_use_id) });
    case 'cancel_async_message': {
      const at = queue.findIndex((m) => m.uuid === what.message_uuid);
      if (at >= 0) lifecycle(queue.splice(at, 1)[0], 'cancelled');
      return succeed(id, { cancelled: at >= 0 });
    }
    case 'rewind_files': {
      if (!process.env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING)
        return succeed(id, { canRewind: false, error: 'File rewinding is not enabled.' });
      const files = ['a.txt', path.join('src', 'b.ts')].map((f) => path.join(process.cwd(), f));
      const left = { skippedForFailedBackup: 1, ...(what.dry_run ? {} : { skippedLinks: 2 }) };
      return succeed(id, {
        canRewind: true,
        filesChanged: [...files, path.resolve('/elsewhere.txt')],
        insertions: 3,
        deletions: 1,
        ...left,
      });
    }
    default:
      return fail(id, `Unsupported control request subtype: ${what.subtype}`, 'unsupported_request');
  }
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', (raw) => {
  const line = JSON.parse(raw); // a broken line of ours is a bug: it ends with what is wrong on its stderr
  append(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ in: line }));
  if (line.type === 'control_request') control(line.request_id, line.request);
  else if (line.type === 'user') receive(line);
  else if (line.type === 'control_response' && line.response.request_id === waiting?.id) {
    out(line); // it says our answer back
    const { resolve } = waiting;
    waiting = null;
    resolve(line.response);
  }
});
process.stdin.on('end', () => {
  if (stayAlive) return;
  inputEnded = true;
  if (!busy) void leave(0);
  // Whatever it waits on: it goes only then.
  else setTimeout(() => process.exit(0), END_IN_TURN_MS);
});
