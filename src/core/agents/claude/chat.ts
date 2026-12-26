import { isId } from '../../chat/chat-requests.js';
import { PICTURE_TYPES, stripAnsi, type ChatRecord, type ChatTaskEnd } from '../../chat/chat-view.js';
import { isObj, str, type Obj } from './chat-json.js';
import { DENIED_WITH_WORDS } from './chat-protocol.js';
import { isMetaLine, NOT_TYPED } from './entries.js';
import type { TranscriptEntry } from './transcript-entry.js';

/**
 * Claude Code's transcript lines as the Chat shows them (`ChatRecord`s,
 * chat-view.ts). Pure. It reads the format, not Claude's features: a tool call
 * is a tool call whatever the tool, and a block or a message it doesn't know
 * comes back `raw`.
 *
 * What you didn't type never comes back as yours: Claude Code writes its own
 * things as "user" lines too (`NOT_TYPED`, `isMetaLine`: entries.ts).
 */

/** Lines about the run, not of the conversation: a hook's summary, a turn's length, a request Claude Code sent again by itself. */
const NOISE_SYSTEM = new Set(['stop_hook_summary', 'turn_duration', 'api_error']);

/** One transcript line in Dirigent's terms; none when it says nothing to a reader (meta, a subagent's, bookkeeping). */
export const claudeChatRecords = (line: unknown): ChatRecord[] => (isObj(line) && line.isSidechain !== true ? recordsOf(line) : []);

/** The same for a line of a subagent's own file, where every line is one. What `you` said there is what it was asked. */
export const claudeSubagentRecords = (line: unknown): ChatRecord[] => (isObj(line) ? recordsOf(line) : []);

function recordsOf(line: Obj): ChatRecord[] {
  if (isMetaLine(line as TranscriptEntry)) return [];
  switch (line.type) {
    case 'user':
      return userRecords(isObj(line.message) ? line.message.content : null, line.toolUseResult);
    case 'assistant':
      return assistantRecords(isObj(line.message) ? line.message.content : null);
    case 'system':
      return systemRecords(line);
    case 'attachment':
      return attachmentRecords(line.attachment);
    case 'progress':
      return [];
    default:
      // The conversation's own lines have an id (each names the one before it); titles, file snapshots, the
      // queue and the like have none. So a new kind of message shows, and new bookkeeping doesn't.
      return typeof line.uuid === 'string' ? [{ kind: 'raw', label: str(line.type) || 'message', raw: line }] : [];
  }
}

/**
 * The id a message of yours was sent with: its line's, or for one Claude took into a running turn the one its attachment
 * names (recorded, 2.1.356). A line of a tool's result is Claude's own.
 */
export function claudeSentId(line: unknown): string | undefined {
  if (!isObj(line)) return undefined;
  const { attachment } = line;
  if (line.type === 'attachment')
    return isObj(attachment) && attachment.type === 'queued_command' ? str(attachment.source_uuid) || undefined : undefined;
  return line.type === 'user' ? str(line.uuid) || undefined : undefined;
}

/** When a line was written: ISO, as Claude Code writes it. */
export const claudeLineTime = (line: unknown): string | undefined =>
  isObj(line) && !Number.isNaN(Date.parse(str(line.timestamp))) ? str(line.timestamp) : undefined;

/**
 * The call only began something that runs on beside the turn: a command (also one you sent there), a subagent, a workflow
 * (recorded, 2.1.358). Its result says no more than that; its end comes as a notification.
 */
const wentOn = (result: unknown): boolean =>
  isObj(result) && (!!str(result.backgroundTaskId) || result.isAsync === true || result.status === 'async_launched');

/**
 * What a subagent answered. Its result's text has that among what is said to Claude alone (a head, its id, how to write to it:
 * recorded, 2.1.358). '': it only began. Null: this doesn't say it, and the text is shown as it is.
 */
function answerOf(result: unknown): string | null {
  if (!isObj(result) || !isId(result.agentId)) return null;
  if (result.status === 'async_launched') return '';
  return (result.status === 'completed' && resultText(result.content).trim()) || null;
}

/** A message's content as blocks (a plain string is one text block). */
function blocksOf(content: unknown): Obj[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter(isObj) : [];
}

/** `result`: of a line with a tool's result, that result as Claude Code keeps it for itself. */
function userRecords(content: unknown, result?: unknown): ChatRecord[] {
  const blocks = blocksOf(content);
  // A line with a tool's result is Claude's own loop: a text beside it isn't yours.
  const loop = blocks.some((b) => b.type === 'tool_result');
  return blocks.flatMap((b): ChatRecord[] => {
    switch (b.type) {
      case 'tool_result':
        return [resultRecord(b, result)];
      case 'text': {
        const text = str(b.text);
        if (!text.trim()) return [];
        if (NOT_TYPED.test(text)) return ownRecords(text);
        return [{ kind: loop ? 'notice' : 'you', text: stripAnsi(text) }];
      }
      case 'image':
        return [pictureRecord(b.source)];
      default:
        return [{ kind: 'raw', label: `user ${str(b.type) || 'block'}`, raw: b }];
    }
  });
}

/**
 * What Claude Code tells Claude of a call you refused, in a terminal or in Chat, and of one whose subagent's call you refused
 * (recorded, 2.1.356). To the reader it is an error like any other.
 */
const REFUSED = /^(The user doesn't want to proceed with this tool use\.|\[Request interrupted by user for tool use\]$)/;

function resultRecord(b: Obj, result: unknown): ChatRecord {
  const isError = b.is_error === true;
  const text = (isError ? null : answerOf(result)) ?? resultText(b.content);
  const denied = isError && REFUSED.test(text);
  return {
    kind: 'tool-result',
    toolId: str(b.tool_use_id),
    // Where you said what to do instead, only that: the rest is for Claude.
    text: denied && text.startsWith(DENIED_WITH_WORDS) ? text.slice(DENIED_WITH_WORDS.length) : text,
    isError,
    ...(denied && { denied }),
    ...(!isError && wentOn(result) && { background: true }),
  };
}

function pictureRecord(source: unknown): ChatRecord {
  const s = isObj(source) ? source : {};
  const mediaType = PICTURE_TYPES.find((t) => t === s.media_type);
  if (s.type === 'base64' && mediaType && str(s.data)) return { kind: 'picture', mediaType, data: str(s.data) };
  return { kind: 'notice', text: "A picture that can't be shown here" };
}

function assistantRecords(content: unknown): ChatRecord[] {
  return blocksOf(content).flatMap((b): ChatRecord[] => {
    switch (b.type) {
      case 'text': {
        const text = stripAnsi(str(b.text));
        return text.trim() ? [{ kind: 'text', text }] : [];
      }
      case 'thinking': {
        const text = str(b.thinking);
        return text.trim() ? [{ kind: 'thinking', text }] : [];
      }
      case 'redacted_thinking':
        return []; // nothing readable
      case 'tool_use':
      case 'server_tool_use':
        return [{ kind: 'tool', id: str(b.id), name: str(b.name) || 'tool', input: b.input }];
      default:
        return [{ kind: 'raw', label: str(b.type) || 'block', raw: b }];
    }
  });
}

function systemRecords(line: Obj): ChatRecord[] {
  const subtype = str(line.subtype);
  if (NOISE_SYSTEM.has(subtype)) return [];
  if (subtype === 'compact_boundary') return [{ kind: 'notice', text: 'Conversation compacted' }];
  const text = str(line.content);
  if (!text.trim()) return [{ kind: 'raw', label: `system ${subtype}`.trim(), raw: line }];
  // A `/` command's lines are written here as well as in "user" lines.
  return NOT_TYPED.test(text) ? ownRecords(text) : [{ kind: 'notice', text: stripAnsi(text) }];
}

/** Of what Claude Code hands Claude beside your message, only one is a message: what you sent while it worked, which has no line of its own. */
function attachmentRecords(attachment: unknown): ChatRecord[] {
  if (!isObj(attachment) || attachment.type !== 'queued_command' || attachment.isMeta === true) return [];
  return userRecords(attachment.prompt);
}

/** A tool result's content as text (a string, or text blocks; another block is named), without terminal codes. */
function resultText(content: unknown): string {
  if (content == null) return '';
  if (typeof content === 'string') return stripAnsi(content);
  if (!Array.isArray(content)) return JSON.stringify(content);
  return stripAnsi(content.filter(isObj).map(blockText).join('\n'));
}

function blockText(b: Obj): string {
  if (b.type === 'text') return str(b.text);
  // A tool that a search for tools found (recorded, 2.1.358).
  return (b.type === 'tool_reference' && str(b.tool_name)) || `[${str(b.type) || 'block'}]`;
}

const ENDS = new Map<string | undefined, ChatTaskEnd['is']>([
  ['completed', 'done'],
  ['failed', 'failed'],
  ['killed', 'stopped'],
  ['stopped', 'stopped'],
]);

/** Which call's work ended, and how, where a notification says both. */
function endOf(notification: string): { ended?: ChatTaskEnd } {
  const toolId = inTag(notification, 'tool-use-id');
  const is = ENDS.get(inTag(notification, 'status'));
  return isId(toolId) && is ? { ended: { toolId, is } } : {};
}

/** What `/compact` prints (recorded, 2.1.358; in a terminal with a key's name behind it): its `compact_boundary` line says it already. */
const COMPACTED = /^Compacted(?: \([^()\n]+ to see full summary\))?$/;

const TAGGED = /<([a-z][\w-]*)>([\s\S]*?)<\/\1>/g;
const inTag = (text: string, tag: string): string | undefined => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1].trim();

/**
 * A text Claude Code wrote as yours (`NOT_TYPED`): a `/` or `!` command and
 * what it printed, a background task's end, an interrupt. Whatever is left
 * over is a notice — kept, and never your words: a command's output can hold
 * a closing tag of its own.
 */
function ownRecords(text: string): ChatRecord[] {
  if (/^\s*\[Request interrupted/.test(text)) return [{ kind: 'notice', text: 'Interrupted' }];
  const out: ChatRecord[] = [];
  const rest = text.replace(TAGGED, (_all, tag: string, inside: string) => {
    const body = stripAnsi(inside).trim();
    switch (tag) {
      case 'command-name':
        out.push({ kind: 'command', text: [body, inTag(text, 'command-args')].filter(Boolean).join(' ') });
        break;
      case 'bash-input':
        out.push({ kind: 'command', text: `!${body}` });
        break;
      case 'bash-stdout':
      case 'bash-stderr':
      case 'local-command-stdout':
      case 'local-command-stderr':
        if (!body || (tag === 'local-command-stdout' && COMPACTED.test(body))) break;
        out.push({ kind: 'command-output', text: body, isError: tag.endsWith('stderr') });
        break;
      case 'task-notification':
        out.push({ kind: 'notice', text: inTag(body, 'summary') || `Background task ${inTag(body, 'status') || 'ended'}`, ...endOf(body) });
        break;
      case 'command-message': // the command's name again
      case 'command-args': // said with its name
      case 'local-command-caveat': // for Claude, as is a reminder
      case 'system-reminder':
        break;
      default:
        if (body) out.push({ kind: 'notice', text: body });
    }
    return '';
  });
  const left = stripAnsi(rest).trim();
  if (left) out.push({ kind: 'notice', text: left });
  return out;
}
