/**
 * PURE — shared by the SPA, the demo and the server; keep it import-free.
 *
 * A conversation in Dirigent's own terms. An agent's adapter reads its
 * conversation file into `ChatRecord`s — what was said, by whom, which tool
 * ran (Claude's: agents/claude/chat.ts) — chat-page.ts gives them out a page
 * at a time, and `chatItems` turns the pages at hand into items to draw: each
 * tool call with its result, whatever the tool. What the adapter doesn't know
 * comes as a `raw` record and is shown raw, so an agent's update shows up
 * plainer, never missing.
 */

/** The pictures a message may carry. Never svg: it can hold scripts. */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type PictureType = (typeof PICTURE_TYPES)[number];

/** `denied`: you refused the call, so it never ran, which is no failure. `background`: it only began, and goes on beside the turn. */
type CallResult = { text: string; isError: boolean; denied?: true; background?: true };

/** How something that ran in the background ended, and the call that started it. */
export type ChatTaskEnd = { toolId: string; is: 'done' | 'failed' | 'stopped' };

/** One thing in a conversation. Only `you`, `picture` and `command` are the user's own. */
export type ChatRecord =
  /** Your message, as you typed it. */
  | { kind: 'you'; text: string }
  /** A picture of your message (`data`: base64). */
  | { kind: 'picture'; mediaType: PictureType; data: string }
  /** A command you typed, as you typed it: `/model opus`, `!npm test`. */
  | { kind: 'command'; text: string }
  /** What a command printed (`isError`: on its error output). */
  | { kind: 'command-output'; text: string; isError: boolean }
  /** The agent's text. */
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  /** A tool call; its result comes later as a `tool-result` naming this id ('': it has none, nothing can name it). */
  | { kind: 'tool'; id: string; name: string; input: unknown }
  | ({ kind: 'tool-result'; toolId: string } & CallResult)
  /** A short line of the agent's program, nobody's words: "Interrupted", "Conversation compacted". */
  | { kind: 'notice'; text: string; ended?: ChatTaskEnd }
  /** Something the adapter doesn't know, as it came. */
  | { kind: 'raw'; label: string; raw: unknown };

/** What one line of the conversation file says. */
export interface ChatMessage {
  /** Where its line starts in the file, in bytes: its order, and the same whichever page brought it. */
  at: number;
  /** When it was written (ISO); absent: its line doesn't say. */
  time?: string;
  /** Yours: the id it was sent with, so the page knows the one it showed at once is here now. */
  id?: string;
  records: ChatRecord[];
}

/** One page of a conversation (chat-page.ts). A cursor is opaque: hand it back as it came. */
export interface ChatPage {
  /** Oldest first; a line that says nothing isn't among them. */
  messages: ChatMessage[];
  /** Ask `before` this for what stands above the page; null: the conversation starts here. */
  before: string | null;
  /** Ask `after` this for what was written since. */
  after: string;
  /** An `after` page only: there was more than one page of news, ask `after` again. */
  more: boolean;
  /** Your cursor doesn't fit this conversation (another one, a rewritten file): this is its newest page, drop what you had. */
  reset: boolean;
}

type ToolRecord = Extract<ChatRecord, { kind: 'tool' }>;

/**
 * A record to draw. `key` stays the same when older pages are put in front.
 * A `tool` carries its result (null: none yet), and for one that went on in the
 * background (`result.background`) how that ended (absent: it hasn't, or its end
 * isn't loaded); a `tool-result` by itself is one whose call is on an older page
 * that isn't loaded. `time`: its message's.
 */
export type ChatItem = { key: string; time?: string } & (
  Exclude<ChatRecord, ToolRecord> | (ToolRecord & { result: CallResult | null; ended?: ChatTaskEnd['is'] })
);

/** Terminal colour and cursor codes, which read as garbage outside a terminal. */
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-B]/g;
export const stripAnsi = (text: string): string => text.replace(ANSI, '');

/** The messages at hand (every page loaded, in the file's order) as items to draw. */
export function chatItems(messages: readonly ChatMessage[]): ChatItem[] {
  const items: ChatItem[] = [];
  const calls = new Map<string, Extract<ChatItem, { kind: 'tool' }>>();
  for (const m of messages) {
    m.records.forEach((r, i) => {
      const place = { key: `${m.at}:${i}`, ...(m.time && { time: m.time }) };
      if (r.kind === 'tool') {
        const call = { ...r, ...place, result: null };
        if (r.id) calls.set(r.id, call);
        items.push(call);
        return;
      }
      if (r.kind === 'notice' && r.ended) {
        const started = calls.get(r.ended.toolId);
        if (started) started.ended = r.ended.is;
      }
      const call = r.kind === 'tool-result' ? calls.get(r.toolId) : undefined;
      if (r.kind === 'tool-result' && call) {
        const { text, isError, denied, background } = r;
        call.result = { text, isError, ...(denied && { denied }), ...(background && { background }) };
      } else items.push({ ...r, ...place });
    });
  }
  return items;
}
