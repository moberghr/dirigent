import fs from 'node:fs';
import type { ChatMessage, ChatPage, ChatRecord } from './chat-view.js';

/**
 * A conversation file a page at a time, by byte range: conversations get
 * large, and only the newest part is on the screen. What a line means is the
 * agent's (`read`, its adapter's).
 *
 * A cursor is `<conversation id>:<byte offset>`, the offset always a line's
 * start. It comes back from the page, so it is only compared: the file is the
 * caller's, never taken from the cursor.
 */

/** How much of the file is read for a page; more when not one whole line fits. */
export const CHAT_PAGE_BYTES = 512 * 1024;

export interface ChatPageRequest {
  /** The conversation's file; a missing one is an empty conversation. */
  file: string;
  conversationId: string;
  /** One line (parsed JSON) in Dirigent's terms; none for a line that says nothing. */
  read: (line: unknown) => ChatRecord[];
  /** The id a message of yours on that line was sent with. */
  sentId: (line: unknown) => string | undefined;
  /** When a line was written (ISO). */
  time?: (line: unknown) => string | undefined;
  /** A cursor: the page that ends there. Neither: the newest page. */
  before?: string;
  /** A cursor: what was written since. */
  after?: string;
  /** Instead of `CHAT_PAGE_BYTES` (tests). */
  bytes?: number;
}

type Handle = fs.promises.FileHandle;

/** Whole lines of the file: the bytes from `start` to `end`. */
interface Lines {
  start: number;
  end: number;
  buf: Buffer;
}

/** A line ends at this byte. It never occurs inside a UTF-8 character, so cutting there never splits one. */
const NEWLINE = 0x0a;

export async function readChatPage(req: ChatPageRequest): Promise<ChatPage> {
  const bytes = req.bytes ?? CHAT_PAGE_BYTES;
  const cursor = (at: number) => `${req.conversationId}:${at}`;
  const above = (at: number) => (at > 0 ? cursor(at) : null);
  const fh = await openIfThere(req.file);
  try {
    const size = fh ? (await fh.stat()).size : 0;
    const asked = req.before ?? req.after;
    const at = asked === undefined ? null : await placeOf(fh, asked, req.conversationId);

    // Either way a page has a message whenever there is one to have: a stretch of lines that say nothing
    // (Claude Code's bookkeeping) would otherwise be an empty page with nothing to scroll.
    if (at !== null && req.before === undefined) {
      let lines = await linesAfter(fh, at, size, bytes);
      let messages = messagesIn(lines, req);
      while (!messages.length && lines.more) {
        lines = await linesAfter(fh, lines.end, size, bytes);
        messages = messagesIn(lines, req);
      }
      return { messages, before: above(at), after: cursor(lines.end), more: lines.more, reset: false };
    }

    let lines = await linesBefore(fh, at ?? size, bytes);
    const end = lines.end;
    let messages = messagesIn(lines, req);
    while (!messages.length && lines.start > 0) {
      lines = await linesBefore(fh, lines.start, bytes);
      messages = messagesIn(lines, req);
    }
    return { messages, before: above(lines.start), after: cursor(end), more: false, reset: asked !== undefined && at === null };
  } finally {
    await fh?.close();
  }
}

/** null when there is no such file (a conversation not written yet, or removed); any other failure is the caller's to say. */
async function openIfThere(file: string): Promise<Handle | null> {
  try {
    return await fs.promises.open(file, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** The offset a cursor names; null when it isn't a line's start in this conversation (another's, malformed, past the end, a rewritten file). */
async function placeOf(fh: Handle | null, cursor: string, conversationId: string): Promise<number | null> {
  const m = /^(.+):(\d{1,15})$/.exec(cursor);
  if (!m || m[1] !== conversationId) return null;
  const at = Number(m[2]);
  return at === 0 || (await readRange(fh, at - 1, at))[0] === NEWLINE ? at : null;
}

/** The whole lines in the last `bytes` before `end`, going further back until there is one. A line not ended yet is left out: it is being written. */
async function linesBefore(fh: Handle | null, end: number, bytes: number): Promise<Lines> {
  for (let want = bytes; ; want *= 2) {
    const start = Math.max(0, end - want);
    const buf = await readRange(fh, start, end);
    // Past the file's start the first line is taken as cut: it belongs to the page above.
    const from = start === 0 ? 0 : buf.indexOf(NEWLINE) + 1;
    const to = buf.lastIndexOf(NEWLINE) + 1;
    if (from < to || start === 0) return { start: start + from, end: start + to, buf: buf.subarray(from, to) };
  }
}

/** The whole lines in the `bytes` from `start` on, going further until there is one; `more`: the file goes on after them. */
async function linesAfter(fh: Handle | null, start: number, size: number, bytes: number): Promise<Lines & { more: boolean }> {
  for (let want = bytes; ; want *= 2) {
    const stop = Math.min(size, start + want);
    const buf = await readRange(fh, start, stop);
    const to = buf.lastIndexOf(NEWLINE) + 1;
    if (to > 0 || stop === size) return { start, end: start + to, buf: buf.subarray(0, to), more: stop < size };
  }
}

/** The bytes from `from` to `to`; fewer when the file ends before (it shrank since its size was read). */
async function readRange(fh: Handle | null, from: number, to: number): Promise<Buffer> {
  const buf = Buffer.alloc(Math.max(0, to - from));
  let got = 0;
  while (fh && got < buf.length) {
    const { bytesRead } = await fh.read(buf, got, buf.length - got, from + got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return buf.subarray(0, got);
}

function messagesIn(lines: Lines, of: Pick<ChatPageRequest, 'read' | 'sentId' | 'time'>): ChatMessage[] {
  const out: ChatMessage[] = [];
  let from = 0;
  for (let nl = lines.buf.indexOf(NEWLINE); nl >= 0; nl = lines.buf.indexOf(NEWLINE, from)) {
    const line = parsed(lines.buf.toString('utf-8', from, nl));
    const records = of.read(line);
    const id = records.some((r) => r.kind === 'you' || r.kind === 'picture' || r.kind === 'command') ? of.sentId(line) : undefined;
    const time = records.length ? of.time?.(line) : undefined;
    if (records.length) out.push({ at: lines.start + from, ...(time ? { time } : {}), ...(id ? { id } : {}), records });
    from = nl + 1;
  }
  return out;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null; // an empty line, or one a crash cut short: the rest of the conversation still reads
  }
}
