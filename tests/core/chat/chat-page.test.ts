import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_PAGE_BYTES, readChatPage, type ChatPageRequest } from '../../../src/core/chat/chat-page.js';
import type { ChatPage, ChatRecord } from '../../../src/core/chat/chat-view.js';

/** Pages of a conversation file by byte range (chat-page.ts), with an agent whose lines are `{"say": "…"}`. */

const ID = '3f0c1a52-6f0e-4b52-9a35-0d6c5a1f7e11';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-page-'));
  file = path.join(dir, `${ID}.jsonl`);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Its messages; any other line says nothing. */
const read = (line: unknown): ChatRecord[] => {
  const say = (line as { say?: unknown } | null)?.say;
  return typeof say === 'string' ? [{ kind: 'text', text: say }] : [];
};
const sentId = (line: unknown) => (line as { id?: string }).id;
const ask = (more: Partial<ChatPageRequest> = {}) => readChatPage({ file, conversationId: ID, read, sentId, ...more });

const line = (say: string) => JSON.stringify({ say });
const write = (...says: string[]) => fs.writeFileSync(file, says.map((s) => line(s) + '\n').join(''));
const said = (p: ChatPage) => p.messages.map((m) => (m.records[0] as { text: string }).text);

/** Every page from the newest up, put together as the page does it. */
async function readAllUp(bytes: number): Promise<{ says: string[]; ats: number[]; pages: number }> {
  let p = await ask({ bytes });
  let messages = p.messages;
  let pages = 1;
  while (p.before) {
    p = await ask({ bytes, before: p.before });
    expect(p.reset).toBe(false);
    messages = [...p.messages, ...messages];
    pages++;
  }
  return { says: messages.map((m) => (m.records[0] as { text: string }).text), ats: messages.map((m) => m.at), pages };
}

describe('the newest page', () => {
  it('a message of yours says the id it was sent with; nothing else does', async () => {
    fs.writeFileSync(
      file,
      ['you', 'picture', 'command', 'text', 'tool-result'].map((kind) => JSON.stringify({ kind, id: 'sent-1' }) + '\n').join(''),
    );
    const { messages } = await ask({ read: (l) => [l as ChatRecord] });
    expect(messages.map((m) => m.id)).toEqual(['sent-1', 'sent-1', 'sent-1', undefined, undefined]);
    expect(messages[3]).not.toHaveProperty('id');
  });

  it('a message says when it was written, where its line does', async () => {
    const at = '2026-12-24T09:15:00.000Z';
    fs.writeFileSync(file, [{ say: 'one', at }, { say: 'two' }].map((l) => JSON.stringify(l) + '\n').join(''));
    const { messages } = await ask({ time: (l) => (l as { at?: string }).at });
    expect(messages[0].time).toBe(at);
    expect(messages[1]).not.toHaveProperty('time');
  });

  it('a short conversation is one page, with nothing above it', async () => {
    write('one', 'two');
    expect(await ask()).toEqual({
      messages: [
        { at: 0, records: [{ kind: 'text', text: 'one' }] },
        { at: Buffer.byteLength(line('one')) + 1, records: [{ kind: 'text', text: 'two' }] },
      ],
      before: null,
      after: `${ID}:${fs.statSync(file).size}`,
      more: false,
      reset: false,
    });
  });

  it('is the end of a long one: whole lines of the last 512 KB', async () => {
    const says = Array.from({ length: 12 }, (_, i) => `${i} ${'x'.repeat(100_000)}`);
    write(...says);
    const p = await ask();
    expect(said(p)).toEqual(says.slice(-5)); // the sixth from the end doesn't fit whole
    expect(p.before).toBe(`${ID}:${p.messages[0].at}`);
    expect(CHAT_PAGE_BYTES).toBe(512 * 1024);
  });

  it('has a whole line however long the last one is', async () => {
    const long = 'y'.repeat(3 * CHAT_PAGE_BYTES);
    write('before it', long);
    const p = await ask();
    expect(said(p).at(-1)).toBe(long);
    expect(p.messages.at(-1)!.at).toBe(Buffer.byteLength(line('before it')) + 1);
  });

  it('leaves a last line without its line break for the next read', async () => {
    write('one');
    const end = fs.statSync(file).size;
    const half = line('two');
    fs.appendFileSync(file, half.slice(0, 5));
    const first = await ask();
    expect(said(first)).toEqual(['one']);
    expect(first.after).toBe(`${ID}:${end}`);

    // Whole, but its line break isn't there yet: still being written.
    fs.appendFileSync(file, half.slice(5));
    expect(await ask({ after: first.after })).toMatchObject({ messages: [], after: first.after, more: false, reset: false });
    fs.appendFileSync(file, '\n');
    expect(said(await ask({ after: first.after }))).toEqual(['two']);
  });

  it('looks above a stretch of lines that say nothing, instead of coming up empty', async () => {
    const noise = `${JSON.stringify({ bookkeeping: 'z'.repeat(50) })}\n`;
    fs.writeFileSync(file, `${line('one')}\n${line('two')}\n${noise.repeat(40)}`);
    const p = await ask({ bytes: 200 });
    expect(said(p).at(-1)).toBe('two');
    expect(p.after).toBe(`${ID}:${fs.statSync(file).size}`); // what follows is still after the noise
  });

  it('skips a line that is no JSON and an empty one, and reads the rest', async () => {
    fs.writeFileSync(file, `${line('one')}\n{"say":"cut sh\n\n${line('two')}\n`);
    expect(said(await ask())).toEqual(['one', 'two']);
  });
});

describe('before: the page above', () => {
  it.each([40, 64, 100, 1000])('reads the whole conversation once, page by page (%i bytes a page)', async (bytes) => {
    const says = Array.from({ length: 25 }, (_, i) => `message ${i} ${'.'.repeat((i * 7) % 50)}`);
    write(...says);
    const all = await readAllUp(bytes);
    expect(all.says).toEqual(says);
    if (bytes < 1000) expect(all.pages).toBeGreaterThan(3);
  });

  it('counts bytes, not characters: letters of several bytes, emoji, CRLF', async () => {
    const says = ['čćžšđ Križ', '日本語のテキスト', '👩‍💻 done', 'plain', 'Ünïcödé €'];
    fs.writeFileSync(file, says.map((s) => `${line(s)}\r\n`).join(''));
    const bytes = fs.readFileSync(file);
    for (const size of [30, 45, 60, 1000]) {
      const all = await readAllUp(size);
      expect(all.says).toEqual(says);
      // Each message's place is its line's first byte in the file.
      for (const at of all.ats) expect(at === 0 || bytes[at - 1] === 0x0a).toBe(true);
      expect(new Set(all.ats).size).toBe(says.length);
    }
  });

  it('a message has the same place whichever page brought it', async () => {
    write('one', 'two', 'three', 'four');
    const whole = await ask();
    expect((await readAllUp(30)).ats).toEqual(whole.messages.map((m) => m.at));
  });

  it('nothing stands above the start', async () => {
    write('one');
    expect(await ask({ before: `${ID}:0` })).toMatchObject({ messages: [], before: null, reset: false });
  });
});

describe('after: what was written since', () => {
  it('only that, and nothing when there is nothing', async () => {
    write('one');
    const first = await ask();
    expect(await ask({ after: first.after })).toEqual({ messages: [], before: first.after, after: first.after, more: false, reset: false });
    fs.appendFileSync(file, `${line('žuto')}\n${line('three')}\n`);
    const next = await ask({ after: first.after });
    expect(said(next)).toEqual(['žuto', 'three']);
    expect(next.after).toBe(`${ID}:${fs.statSync(file).size}`);
  });

  it('a lot of news comes in pages, and says that there is more', async () => {
    write('one');
    let { after } = await ask();
    const news = Array.from({ length: 10 }, (_, i) => `news ${i}`);
    fs.appendFileSync(file, news.map((s) => line(s) + '\n').join(''));
    const got: string[] = [];
    let pages = 0;
    for (let more = true; more; pages++) {
      const p = await ask({ after, bytes: 50 });
      got.push(...said(p));
      ({ after, more } = p);
    }
    expect(got).toEqual(news);
    expect(pages).toBeGreaterThan(3);
  });

  it('a line longer than a page comes whole', async () => {
    write('one');
    const { after } = await ask();
    fs.appendFileSync(file, `${line('x'.repeat(5000))}\n`);
    expect(said(await ask({ after, bytes: 100 }))).toEqual(['x'.repeat(5000)]);
  });

  it('goes past lines that say nothing to the first message', async () => {
    write('one');
    const { after } = await ask();
    fs.appendFileSync(file, `${'{"bookkeeping":1}\n'.repeat(20)}${line('two')}\n`);
    expect(said(await ask({ after, bytes: 40 }))).toEqual(['two']);
  });
});

describe('a cursor that does not fit: reset, with the newest page', () => {
  beforeEach(() => write('one', 'two'));

  it.each(['before', 'after'] as const)('%s: malformed, past the end, or not at a line’s start', async (which) => {
    const past = fs.statSync(file).size + 1;
    for (const bad of [
      '',
      'x',
      ID,
      `${ID}:`,
      `${ID}:-1`,
      `${ID}:1.5`,
      `${ID}:0x1`,
      `${ID}:${past}`,
      `${ID}:${'9'.repeat(30)}`,
      `${ID}:3`,
    ]) {
      const p = await ask({ [which]: bad });
      expect(p.reset, bad).toBe(true);
      expect(said(p), bad).toEqual(['one', 'two']);
      expect(p.after, bad).toBe(`${ID}:${past - 1}`);
    }
  });

  it('another conversation’s, even one that is there: only this file is read', async () => {
    const other = '9b1d0c7e-0000-4000-8000-000000000000';
    fs.writeFileSync(path.join(dir, `${other}.jsonl`), `${line('of the other')}\n`);
    for (const id of [other, `../${path.basename(dir)}/${other}`, path.join(dir, other)]) {
      const p = await ask({ after: `${id}:0` });
      expect(p.reset).toBe(true);
      expect(said(p)).toEqual(['one', 'two']);
    }
  });

  it('a file that got shorter', async () => {
    const { after } = await ask();
    write('new');
    const p = await ask({ after });
    expect(p.reset).toBe(true);
    expect(said(p)).toEqual(['new']);
  });
});

describe('a file that is not there', () => {
  it('is an empty conversation, read from its start once it is written', async () => {
    const p = await ask();
    expect(p).toEqual({ messages: [], before: null, after: `${ID}:0`, more: false, reset: false });
    expect(await ask({ after: `${ID}:500` })).toEqual({ ...p, reset: true }); // it was removed
    write('one');
    expect(said(await ask({ after: p.after }))).toEqual(['one']);
  });

  it('an empty one too', async () => {
    fs.writeFileSync(file, '');
    expect(await ask()).toEqual({ messages: [], before: null, after: `${ID}:0`, more: false, reset: false });
  });

  it('one that cannot be read is said, not shown as empty', async () => {
    write('one');
    vi.spyOn(fs.promises, 'open').mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    await expect(ask()).rejects.toThrow('permission denied');
  });
});
