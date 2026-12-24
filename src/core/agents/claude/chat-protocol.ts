import { isConversationId } from '../../platform/ai-launcher.js';
import type { SessionQuestion } from '../../api-types.js';
import type { ChatAbout, ChatAsk, ChatQuestionAnswer } from '../../chat/chat-live.js';
import type { ChatEvent, ChatProtocol } from '../types.js';
import { actRequest, askedOf, askRequest, leftOf, limitsOf, undoneBecause, withoutSecrets } from './chat-asked.js';
import { formContent, formOf, type HeldForm } from './chat-form.js';
import { isObj, isoOf, num, objects, str, strings, words, type Obj } from './chat-json.js';
import { taskEvents } from './chat-tasks.js';
import { describeToolUse } from './entries.js';
import { parseQuestions } from './questions.js';

/**
 * Claude Code without a terminal (a session in Chat): what is written to its input and what its output says, one JSON
 * value per line each way. Pure. The process is core/pty/chat-process.ts's.
 *
 * It is what the Agent SDK speaks to Claude Code; the command's help names the flags, not the lines. So they were recorded
 * (2.1.355 to 2.1.358, 2026-12: docs/specs/2026-12-22-session-chat.md, "The lines themselves", and
 * 2026-12-24-chat-complete.md) and are read strictly: a shape not known here says nothing, and a request not known is
 * answered with an error, so Claude never waits on us.
 */

/** The Claude Code Chat was measured on: an older one isn't started this way (version.ts). */
export const CHAT_MIN_VERSION = '2.1.355';

const ARGS = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--include-partial-messages',
  '--replay-user-messages',
  '--permission-prompt-tool',
  'stdio',
] as const;

/** The permission modes a session may be put in from Chat. Claude Code has two more, which skip its checks or refuse
 *  without asking (`bypassPermissions`, `dontAsk`): never offered, never sent. `auto` only where a model has it. */
const MODES = ['default', 'acceptEdits', 'plan', 'auto'];

/** How hard it can be told to think. It says yes to any other word too, and does nothing (measured). */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** What a denied call's result says. The turn ends with it, as with Esc in the terminal. */
const DENIED = 'The user said no.';

/**
 * What stands before your words where you say what to do instead: Claude Code's own, for "No, and tell Claude what to do
 * differently" in the terminal. In words of ours the model took yours for a note from the tool and asked you again (measured).
 */
export const DENIED_WITH_WORDS =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\n";

/** What only the answer to an ask needs (`HeldAsk.held`): the call's input as it came, and which of Claude's suggestions "don't ask again" passes on. */
interface Held {
  input: Obj;
  suggested: Obj[];
  /** An MCP server's form: then the other two are empty. */
  form?: HeldForm;
}

const request = (id: string, what: Obj) => ({ type: 'control_request', request_id: id, request: what });

export const claudeChatProtocol: ChatProtocol = {
  args: ARGS,
  // What it started in the background goes on after an interrupt only for one who says that it can stop each by itself: the page
  // can (`stop-task`). Measured with it, 2.1.358: Stop leaves its commands and subagents there running.
  hello: (id) => request(id, { subtype: 'initialize', perTaskStopAffordance: true }),
  message({ text, id, pictures }) {
    const content = [
      ...pictures.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } })),
      // Pictures alone are a message; an empty text beside them is one the API refuses.
      ...(text.trim() ? [{ type: 'text', text }] : []),
    ];
    return { type: 'user', message: { role: 'user', content }, ...(isConversationId(id) ? { uuid: id } : {}) };
  },
  answer({ ask, held }, a) {
    const { input, suggested, form } = held as Held; // as `askOf` made it
    const answer = (response: Obj) => ({ type: 'control_response', response: { subtype: 'success', request_id: ask.id, response } });
    if (form) {
      if ('decline' in a) return answer({ action: 'decline' });
      const content = 'form' in a ? formContent(form, a.form) : null;
      return content && answer({ action: 'accept', ...('fields' in form.form ? { content } : {}) });
    }
    if ('form' in a || 'decline' in a) return null;
    if ('answers' in a) {
      const answers = ask.questions ? answersOf(ask.questions, a.answers) : null;
      return answers && answer({ behavior: 'allow', updatedInput: { ...input, answers } });
    }
    if (ask.questions) return null;
    switch (a.answer) {
      case 'allow':
        return answer({ behavior: 'allow', updatedInput: input });
      case 'always':
        return suggested.length ? answer({ behavior: 'allow', updatedInput: input, updatedPermissions: suggested }) : null;
      case 'deny':
        return a.words?.trim()
          ? answer({ behavior: 'deny', message: `${DENIED_WITH_WORDS}${a.words}` })
          : answer({ behavior: 'deny', message: DENIED, interrupt: true });
      default:
        return null;
    }
  },
  interrupt: (id) => request(id, { subtype: 'interrupt' }),
  set(id, setting) {
    if ('model' in setting) return request(id, { subtype: 'set_model', model: setting.model });
    if ('effort' in setting) {
      const { effort } = setting;
      return EFFORTS.includes(effort) ? request(id, { subtype: 'apply_flag_settings', settings: { effortLevel: effort } }) : null;
    }
    return MODES.includes(setting.mode) ? request(id, { subtype: 'set_permission_mode', mode: setting.mode }) : null;
  },
  ask: (id, query) => request(id, askRequest(query)),
  told: askedOf,
  act: (id, act) => request(id, actRequest(act)),
  undone: undoneBecause,
  left: leftOf,
  holds: {
    ask: (id) => request(id, { subtype: 'get_settings' }),
    // All your settings come with it: these two words are what is read of them.
    read(said) {
      const applied = isObj(said) && isObj(said.applied) ? said.applied : null;
      const model = words(applied?.model);
      return applied && { effort: EFFORTS.find((e) => e === applied.effort) ?? null, ...(model ? { model } : {}) };
    },
  },
  read: (line) => (isObj(line) ? eventsOf(line) : []),
};

/** Each question's answer under its text, as Claude Code takes them; null: one of them isn't an answer to its question. */
function answersOf(questions: readonly SessionQuestion[], answers: readonly ChatQuestionAnswer[]): Record<string, string> | null {
  if (answers.length !== questions.length) return null;
  const out: Array<[string, string]> = [];
  for (const [i, q] of questions.entries()) {
    const text = answerText(q, answers[i]);
    if (text === null) return null;
    out.push([q.question, text]);
  }
  return Object.fromEntries(out);
}

/** One question's answer in words: the labels picked, in the options' order, then your own words as you wrote them. */
function answerText(q: SessionQuestion, { picks = [], text = '' }: ChatQuestionAnswer): string | null {
  if (picks.length > 1 && !q.multiSelect) return null;
  if (!picks.every((n) => q.options[n - 1])) return null;
  const labels = q.options.filter((_, i) => picks.includes(i + 1)).map((o) => o.label);
  const said = text.trim() ? [...labels, text] : labels;
  return said.length ? said.join(', ') : null;
}

/** A line of a subagent's: its own work, not this conversation's. */
const isSubagents = (line: Obj): boolean => line.parent_tool_use_id != null;

function eventsOf(line: Obj): ChatEvent[] {
  switch (line.type) {
    case 'control_response':
      return isObj(line.response) ? replyEvents(line.response) : [];
    case 'control_request':
      return requestEvents(line);
    case 'control_cancel_request': {
      const id = str(line.request_id);
      return id ? [{ type: 'ask-gone', id }] : [];
    }
    case 'system':
      return systemEvents(line);
    case 'command_lifecycle':
      return sentEvents(line);
    case 'result': {
      // Its `queued_turn_count` is 0 also while messages wait: which ones do is known from `command_lifecycle`.
      const ms = num(line.duration_ms);
      return [{ type: 'turn-end', ...(ms !== undefined ? { ms } : {}) }];
    }
    case 'rate_limit_event': {
      const info = isObj(line.rate_limit_info) ? line.rate_limit_info : {};
      const limits = limitsOf(info.unifiedWindows, (w) => ({
        used: num(w.utilization),
        resetsAt: isoOf((num(w.resetsAt) ?? NaN) * 1000) ?? null, // in seconds
        reached: w.status === 'rejected',
      }));
      return limits.length ? [{ type: 'limits', limits }] : [];
    }
    case 'stream_event':
      return isObj(line.event) && !isSubagents(line) ? liveEvents(line.event) : [];
    case 'assistant':
    case 'user':
      return isObj(line.message) && !isSubagents(line) ? [{ type: 'entry' }] : [];
    default:
      // `conversation_reset` (a /clear) too: the id it names is not the new conversation's. The next turn's start has that.
      return [];
  }
}

/**
 * What becomes of a message, by the id we gave it: queued, started, then completed, or `cancelled` where its turn was stopped.
 * One sent during a turn is started once that is over, or as soon as a tool of the turn is done, and then has no turn of its
 * own. Of several it takes into one turn each is named here, though that turn's `result` and the conversation file name only
 * the last.
 */
function sentEvents(line: Obj): ChatEvent[] {
  const id = str(line.command_uuid);
  const state = str(line.state);
  if (!id || !state || state === 'queued') return [];
  return [{ type: 'sent', id, is: state === 'started' ? 'taken' : state === 'completed' ? 'done' : 'lost' }];
}

/** The answer to one of our requests; the one to `hello` is the start's. An answer of ours to an ask comes back this way too, as a `reply` nobody waits for. */
function replyEvents(r: Obj): ChatEvent[] {
  const id = str(r.request_id);
  if (!id) return [];
  if (r.subtype === 'error')
    return [{ type: 'reply', id, error: words(withoutSecrets(str(r.error)), 500) || 'Claude Code refused it and did not say why' }];
  if (r.subtype !== 'success') return [];
  const said = isObj(r.response) ? r.response : {};
  if (Array.isArray(said.commands) || Array.isArray(said.models)) return [readyEvent(said)];
  const model = str(said.model);
  const mode = str(said.mode);
  return [{ type: 'reply', id, ...(model ? { model } : {}), ...(mode ? { mode } : {}), said }];
}

/** What it says at its start. That holds the account (email, organization), folders and more: only what is named here goes on, since a page is told it. */
function readyEvent(said: Obj): ChatEvent {
  const named = objects(said.models).filter((m) => str(m.value));
  const models = named
    .filter((m) => !m.overflow) // the older ones, which its own menu folds away
    .map((m) => ({
      value: str(m.value),
      ...(str(m.resolvedModel) && m.resolvedModel !== m.value ? { resolved: str(m.resolvedModel) } : {}),
      name: str(m.displayName) || str(m.value),
      ...(str(m.description) ? { description: str(m.description) } : {}),
      ...effortsOf(m),
    }));
  const listed = objects(said.commands).filter((c) => str(c.name));
  // Its own, by name. An older one can name yours twice, and then runs its own. One that marks none doesn't say whose they are.
  const itsOwn = new Set(listed.filter((c) => c.builtin === true).map((c) => c.name));
  const commands = listed
    // Its inner ones, and those that are only there to say that they are gone.
    .filter((c) => !str(c.name).startsWith('__') && !str(c.description).startsWith('(removed)'))
    .map((c) => ({
      name: str(c.name),
      ...(str(c.description) ? { description: str(c.description) } : {}),
      ...(str(c.argumentHint) ? { argumentHint: str(c.argumentHint) } : {}),
      ...(strings(c.aliases).length ? { aliases: strings(c.aliases) } : {}),
      ...(itsOwn.size && !itsOwn.has(c.name) ? { yours: true as const } : {}),
    }));
  const auto = named.some((m) => m.supportsAutoMode === true);
  const about: ChatAbout = { models, modes: MODES.filter((m) => m !== 'auto' || auto), commands };
  const mode = str(said.current_permission_mode);
  return { type: 'ready', about, ...(mode ? { mode } : {}) };
}

/** Those we know, least first; one that can't be told has none. */
function effortsOf(model: Obj): { efforts?: string[] } {
  const said = strings(model.supportedEffortLevels);
  const efforts = model.supportsEffort === true ? EFFORTS.filter((e) => said.includes(e)) : [];
  return efforts.length ? { efforts } : {};
}

function systemEvents(line: Obj): ChatEvent[] {
  const mode = str(line.permissionMode);
  switch (line.subtype) {
    case 'init':
      break;
    case 'status': {
      // `requesting` or nothing: whatever it was compacting or waiting for is over.
      const doing: ChatEvent[] =
        'status' in line ? [{ type: 'doing', doing: line.status === 'compacting' ? { is: 'compacting' } : null }] : [];
      return [...(mode ? [{ type: 'mode' as const, mode }] : []), ...doing];
    }
    case 'thinking_tokens': {
      const tokens = num(line.estimated_tokens);
      return tokens === undefined || isSubagents(line) ? [] : [{ type: 'thinking', tokens }];
    }
    case 'compact_boundary':
      return isSubagents(line) ? [] : [{ type: 'compacted' }];
    case 'api_retry':
      return isSubagents(line) ? [] : retryEvents(line);
    default:
      return taskEvents(line) ?? [];
  }
  const model = str(line.model);
  return [
    {
      type: 'turn',
      ...(isConversationId(line.session_id) ? { conversation: line.session_id } : {}),
      ...(model ? { model } : {}),
      ...(mode ? { mode } : {}),
      ...(Array.isArray(line.terminal_slash_commands) ? { terminalCommands: strings(line.terminal_slash_commands) } : {}),
    },
  ];
}

/** Its API refused it for now (measured, 2.1.358, on one that answered 529). That it got through later no line says (`answers`). */
function retryEvents(line: Obj): ChatEvent[] {
  const [attempt, of, inMs] = [line.attempt, line.max_retries, line.retry_delay_ms].map(num);
  if (attempt === undefined || of === undefined || inMs === undefined) return [];
  const status = num(line.error_status);
  const why = RETRY_REASONS.get(line.error) ?? (status ? `Claude's API answered with error ${status}` : "Claude's API can't be reached");
  return [{ type: 'doing', doing: { is: 'retrying', attempt, of, inMs, why } }];
}

const RETRY_REASONS = new Map<unknown, string>([
  ['overloaded', "Claude's API is busy"],
  ['rate_limit', "Claude's API takes no more for now, by a limit of your plan or your organization"],
  ['server_error', "Claude's API had an error of its own"],
  ['authentication_failed', "Claude's API didn't accept the login"],
]);

/** The text being written. A tool call's input is written the same way and says nothing here: its message has it whole. */
function liveEvents(event: Obj): ChatEvent[] {
  switch (event.type) {
    case 'message_start':
      return [{ type: 'answers' }];
    case 'content_block_start': {
      const kind = isObj(event.content_block) ? event.content_block.type : null;
      return kind === 'text' || kind === 'thinking' ? [{ type: 'live', kind }] : [];
    }
    case 'content_block_delta': {
      const text = isObj(event.delta) && event.delta.type === 'text_delta' ? str(event.delta.text) : '';
      return text ? [{ type: 'text', text }] : [];
    }
    case 'content_block_stop':
      // It doesn't say which kind of block: after a tool call's too, where nothing is live and this changes nothing.
      return [{ type: 'live-end' }];
    default:
      return [];
  }
}

function requestEvents(line: Obj): ChatEvent[] {
  const id = str(line.request_id);
  if (!id) return []; // nothing to answer it by
  const what = isObj(line.request) ? line.request : {};
  const ask = what.subtype === 'can_use_tool' ? askOf(id, what) : what.subtype === 'elicitation' ? formAskOf(id, what) : null;
  if (ask) return [ask];
  const error =
    what.subtype === 'elicitation'
      ? "Dirigent can't show this form or link, so nobody can answer it"
      : `Dirigent does not know this request: ${str(what.subtype) || 'it has no name'}`;
  return [{ type: 'unknown', answer: { type: 'control_response', response: { subtype: 'error', request_id: id, error } }, why: error }];
}

/** A permission prompt or a question menu, with `at` left '' for the process to stamp (a pure reader has no clock); null: it doesn't say what it asks. */
function askOf(id: string, r: Obj): ChatEvent | null {
  const tool = str(r.tool_name);
  const { input } = r;
  if (!tool || !isObj(input)) return null;
  const toolId = str(r.tool_use_id);
  const about: ChatAsk = { id, at: '', ...(toolId ? { toolId } : {}) };
  const held = (suggested: Obj[]): Held => ({ input, suggested });

  const questions = tool === 'AskUserQuestion' ? parseQuestions(input) : null;
  if (questions) return { type: 'ask', ask: { ask: { ...about, questions }, held: held([]) } };

  let detail: string;
  try {
    // The very words of the Inbox's prompt (permission.ts `pendingToolUse`): an answer from there is matched on them.
    detail = describeToolUse(tool, input);
  } catch {
    return null; // nested deeper than can be written out: it can't be shown, so it isn't asked
  }
  // It suggests something also where it says that nobody may be offered it: one odd path would open every edit after it.
  const suggested =
    r.suppress_always_allow_rule === true ? [] : objects(r.permission_suggestions).filter((s) => suggestionInWords(s) !== null);
  const always = suggested.map(suggestionInWords).join('; ');
  const why = words(r.decision_reason, 300);
  const ask = { ...about, request: { tool, detail }, input, ...(why ? { why } : {}), ...(always ? { always } : {}) };
  return { type: 'ask', ask: { ask, held: held(suggested) } };
}

/** What an MCP server asks you for. One that can't be shown whole isn't asked: it is told that nobody can answer it, never that you said no. */
function formAskOf(id: string, r: Obj): ChatEvent | null {
  const form = formOf(r);
  const held: Held = { input: {}, suggested: [], ...(form ? { form } : {}) };
  return form && { type: 'ask', ask: { ask: { id, at: '', form: form.form }, held } };
}

/** Where Claude Code keeps what a suggestion changes (its `destination`), in words. */
const KEPT = new Map([
  ['session', 'for this session'],
  ['localSettings', 'in this project, for you alone (.claude/settings.local.json)'],
  ['projectSettings', 'in this project, for everyone who works on it (.claude/settings.json)'],
  ['userSettings', 'in all your projects (your Claude Code settings)'],
]);

/**
 * What one of Claude's suggestions for a prompt would do, in words; null: it isn't passed on. Only what these words can
 * say is: all edits allowed, rules that allow, folders beside its own. Never another mode (one skips every check), nor a rule
 * that denies.
 */
function suggestionInWords(s: Obj): string | null {
  const where = KEPT.get(str(s.destination));
  if (!where) return null;
  if (s.type === 'setMode') return s.mode === 'acceptEdits' ? `allow all edits ${where}` : null;
  if (s.type === 'addDirectories') {
    const folders = strings(s.directories);
    const all = folders.length > 0 && folders.length === (s.directories as unknown[]).length;
    return all ? `count ${folders.join(', ')} among its folders ${where}` : null;
  }
  if (s.type !== 'addRules' || s.behavior !== 'allow' || !Array.isArray(s.rules) || !s.rules.length) return null;
  const rules = s.rules.map(ruleInWords);
  return rules.every(Boolean) ? `allow ${rules.join(', ')} ${where}` : null;
}

/** `Bash "npm test:*"`, or `all WebSearch calls` for a rule with no more than the tool; '' for one that can't be read. */
function ruleInWords(rule: unknown): string {
  if (!isObj(rule) || !str(rule.toolName)) return '';
  if (rule.ruleContent === undefined) return `all ${str(rule.toolName)} calls`;
  return str(rule.ruleContent) ? `${str(rule.toolName)} "${str(rule.ruleContent)}"` : '';
}
