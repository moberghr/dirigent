import { isConversationId } from '../platform/ai-launcher.js';
import type { ChatAct, ChatFormValues, ChatQuery, ChatSetting } from './chat-live.js';

/**
 * PURE. What a page asks of an agent in Chat, off the wire: dirigent web checks it here, and the PTY host once more. Each is
 * one of the things named, with nothing beside it, or it is nothing (null): what comes in is never passed on as it came.
 */

type Body = Record<string, unknown>;
const bodyOf = (v: unknown): Body => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Body) : {});

/** An agent's id for a task, a call or a subagent: one check for what it names itself and for what a page asks about. */
export const isId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,128}$/.test(v);
/** A name of yours or its (a model, an MCP server): what it knows it by, so nothing is cut from it. */
const isName = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 200 && !/[\u0000-\u001f\u007f]/.test(v);
/** What a file's name begins with, as it is typed. */
const QUERY_MAX = 500;

export function chatQueryFrom(v: unknown): ChatQuery | null {
  const { ask, query, taskId, messageId } = bodyOf(v);
  switch (ask) {
    case 'context':
    case 'usage':
    case 'mcp':
    case 'rules':
      return { ask };
    case 'files':
      return typeof query === 'string' && query.length <= QUERY_MAX && !/[\u0000-\u001f\u007f]/.test(query) ? { ask, query } : null;
    case 'output':
      return isId(taskId) ? { ask, taskId } : null;
    case 'rewind':
      return isConversationId(messageId) ? { ask, messageId } : null; // a message's id is a UUID too
    default:
      return null;
  }
}

export function chatActFrom(v: unknown): ChatAct | null {
  const { do: act, taskId, toolId, messageId, server, on } = bodyOf(v);
  switch (act) {
    case 'stop-task':
      return isId(taskId) ? { do: act, taskId } : null;
    case 'background':
      return isId(toolId) ? { do: act, toolId } : null;
    case 'take-back':
    case 'rewind':
      return isConversationId(messageId) ? { do: act, messageId } : null;
    case 'mcp-reconnect':
      return isName(server) ? { do: act, server } : null;
    case 'mcp-toggle':
      return isName(server) && typeof on === 'boolean' ? { do: act, server, on } : null;
    default:
      return null;
  }
}

/** A model, a mode or an effort: one of the three. */
export function chatSettingFrom(v: unknown): ChatSetting | null {
  const { model, mode, effort } = bodyOf(v);
  if ([model, mode, effort].filter((x) => x !== undefined).length !== 1) return null;
  if (isName(model)) return { model };
  if (isName(mode)) return { mode };
  return isName(effort) ? { effort } : null;
}

/** A form's values, by the keys of its fields; whether they fit is the agent's protocol's to say. */
export function chatFormFrom(v: unknown): ChatFormValues | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const isValue = (x: unknown): boolean =>
    ['string', 'boolean'].includes(typeof x) || Number.isFinite(x) || (Array.isArray(x) && x.every((s) => typeof s === 'string'));
  return Object.values(v).every(isValue) ? (v as ChatFormValues) : null;
}
