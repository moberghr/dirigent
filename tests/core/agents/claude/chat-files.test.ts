import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeProjectDir } from '../../../../src/core/agents/claude/activity.js';
import { claudeAgent } from '../../../../src/core/agents/claude/adapter.js';
import { readChatPage } from '../../../../src/core/chat/chat-page.js';
import type { WorktreeSession } from '../../../../src/core/sessions/history.js';

/** A session's subagents' conversations, and the other conversations of its folder (agents/claude/chat-files.ts). */

const A = '0a1b2c3d-1111-4222-8333-444455556666';
const B = '0a1b2c3d-7777-4888-9999-aaaabbbbcccc';
const C = '0a1b2c3d-dddd-4eee-8fff-000011112222';
const chat = claudeAgent.chat!;

let root: string;
let folder: string;
/** Where the conversations of \`folder\` are kept. */
let kept: string;
let session: WorktreeSession;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'work-chat-files-'));
  folder = path.join(root, 'wt');
  fs.mkdirSync(folder);
  kept = path.join(os.homedir(), '.claude', 'projects', encodeProjectDir(folder));
  fs.mkdirSync(kept, { recursive: true });
  session = {
    target: 'api',
    branch: 'feat/x',
    isGroup: false,
    paths: [folder],
    createdAt: '2026-12-24T09:00:00Z',
    lastAccessedAt: '2026-12-24T09:00:00Z',
    runsIn: 'chat',
    conversation: { id: A, chat: true },
  };
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(kept, { recursive: true, force: true });
});

const lines = (all: unknown[]) => all.map((l) => `${JSON.stringify(l)}\n`).join('');
const you = (text: unknown, more: Record<string, unknown> = {}) => ({ type: 'user', message: { role: 'user', content: text }, ...more });
const its = (text: string) => ({ type: 'assistant', message: { role: 'assistant', id: 'm', content: [{ type: 'text', text }] } });
/** A conversation, last written `minute` minutes past nine. */
function conversation(id: string, all: unknown[], minute = 0): string {
  const file = path.join(kept, `${id}.jsonl`);
  fs.writeFileSync(file, lines(all));
  const at = new Date(Date.UTC(2026, 11, 24, 9, minute));
  fs.utimesSync(file, at, at);
  return file;
}
function subagent(id: string, meta: unknown, all: unknown[] = [you('Look for it'), its('Found')], under = ''): string {
  const dir = path.join(kept, A, 'subagents', under);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `agent-${id}.jsonl`);
  fs.writeFileSync(file, lines(all.map((l) => ({ ...(l as object), isSidechain: true, agentId: id }))));
  if (meta !== undefined) fs.writeFileSync(path.join(dir, `agent-${id}.meta.json`), typeof meta === 'string' ? meta : JSON.stringify(meta));
  return file;
}

describe("a subagent's conversation", () => {
  beforeEach(() => void conversation(A, [you('hi')]));

  it('by the call that started it, and by its id', () => {
    const file = subagent('a11', { agentType: 'Explore', description: 'Look', toolUseId: 'toolu_1' });
    subagent('a22', { toolUseId: 'toolu_2' });
    expect(chat.subagent(session, { tool: 'toolu_1' })).toEqual({ id: 'agent-a11', file });
    expect(chat.subagent(session, { agent: 'a11' })).toEqual({ id: 'agent-a11', file });
    expect(chat.subagent(session, { tool: 'toolu_3' })).toBeNull();
    expect(chat.subagent(session, { agent: 'a33' })).toBeNull();
  });

  it("a workflow's: by its id alone, in whichever run it was", () => {
    subagent('b11', undefined, undefined, path.join('workflows', 'wf_1'));
    const file = subagent('b22', undefined, undefined, path.join('workflows', 'wf_2'));
    expect(chat.subagent(session, { agent: 'b22' })).toEqual({ id: 'agent-b22', file });
  });

  it('one that is being started, said broken or too long, isn’t there yet; it is looked at again', () => {
    subagent('a11', undefined);
    subagent('a22', '{"toolUseId": "toolu_');
    subagent('a33', { toolUseId: 'toolu_3', more: 'x'.repeat(100_000) });
    subagent('a44', { agentType: 'Explore' });
    for (const tool of ['toolu_1', 'toolu_2', 'toolu_3', '']) expect(chat.subagent(session, { tool }), tool).toBeNull();
    subagent('a11', { toolUseId: 'toolu_1' });
    expect(chat.subagent(session, { tool: 'toolu_1' })?.id).toBe('agent-a11');
  });

  it('an id is only compared with the names there: no path is made of it', () => {
    subagent('a11', { toolUseId: 'toolu_1' });
    const outside = path.join(kept, A, 'agent-x.jsonl');
    fs.writeFileSync(outside, lines([you('secret')]));
    for (const agent of ['../agent-x', '..\\agent-x', '../../x', 'a11.jsonl', '/etc/passwd', '', '.'])
      expect(chat.subagent(session, { agent }), agent).toBeNull();
  });

  it('none was started, or there is no conversation at all', () => {
    expect(chat.subagent(session, { tool: 'toolu_1' })).toBeNull();
    fs.rmSync(kept, { recursive: true });
    expect(chat.subagent(session, { agent: 'a11' })).toBeNull();
  });

  it('it is read as the conversation is: what it was asked to do is `you`, each with its time', async () => {
    const at = '2026-12-24T09:01:00.000Z';
    const file = subagent('a11', { toolUseId: 'toolu_1' }, [you('Look for it', { timestamp: at }), its('Found it')]);
    const page = await readChatPage({
      file,
      conversationId: 'agent-a11',
      read: (l) => chat.subagentRecords(l),
      sentId: () => undefined,
      time: (l) => chat.time(l),
    });
    expect(page.messages.map((m) => [m.records, m.time])).toEqual([
      [[{ kind: 'you', text: 'Look for it' }], at],
      [[{ kind: 'text', text: 'Found it' }], undefined],
    ]);
    // In the conversation itself a subagent's line is nobody's.
    expect(chat.records({ ...you('Look for it'), isSidechain: true })).toEqual([]);
  });
});

describe('the conversations it could go on with', () => {
  it('those of its folder, newest first: each with a title, when, its size, and which one it is in', () => {
    const file = conversation(A, [you('Fix the login\nplease'), its('Done')], 5);
    conversation(B, [you('Look at this'), { type: 'ai-title', aiTitle: 'A look', sessionId: B }, its('Done')], 20);
    conversation(C, [you('Old'), { type: 'summary', summary: 'The old one', leafUuid: 'x' }], 1);
    expect(chat.conversations(session)).toEqual([
      { id: B, title: 'A look', at: '2026-12-24T09:20:00.000Z', bytes: expect.any(Number) },
      { id: A, title: 'Fix the login please', at: '2026-12-24T09:05:00.000Z', bytes: fs.statSync(file).size, current: true },
      { id: C, title: 'The old one', at: '2026-12-24T09:01:00.000Z', bytes: expect.any(Number) },
    ]);
  });

  it('the title you gave it before the one it was given, the last of each', () => {
    const titled = (aiTitle: string) => ({ type: 'ai-title', aiTitle });
    conversation(A, [you('x'), { type: 'custom-title', customTitle: 'Mine' }, titled('First'), titled('Second')]);
    conversation(B, [you('x'), titled('First'), titled('Second'), titled(' ')]);
    expect(Object.fromEntries(chat.conversations(session).map((c) => [c.id, c.title]))).toEqual({ [A]: 'Mine', [B]: 'Second' });
  });

  it('with no title its first message, else a command, else a picture', () => {
    conversation(A, [
      { type: 'mode', mode: 'default' },
      you('/init', { isMeta: true }),
      you('<command-name>/clear</command-name>'),
      you('Now this'),
    ]);
    conversation(B, [you('<command-name>/review</command-name><command-args>7</command-args>')]);
    conversation(C, [you([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } }])]);
    const titles = Object.fromEntries(chat.conversations(session).map((c) => [c.id, c.title]));
    expect(titles[A]).toBe('Now this');
    expect(titles[B]).toContain('/review');
    expect(titles[C]).toBe('A picture');
  });

  it('one with nothing said in it isn’t there, nor a file that is no conversation; another’s folder never is', () => {
    conversation(A, [you('hi')]);
    conversation(B, [{ type: 'file-history-snapshot' }]);
    fs.writeFileSync(path.join(kept, 'notes.jsonl'), lines([you('hi')]));
    const other = `${kept}-other`;
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, `${C}.jsonl`), lines([you('hi')]));
    expect(chat.conversations(session).map((c) => c.id)).toEqual([A]);
    fs.rmSync(other, { recursive: true });
  });

  it('one that can’t be read for a moment isn’t taken for an empty one from then on', () => {
    conversation(A, [you('Fix the login')]);
    vi.spyOn(fs, 'openSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('in use'), { code: 'EBUSY' });
    });
    expect(chat.conversations(session)).toEqual([]);
    vi.restoreAllMocks();
    expect(chat.conversations(session).map((c) => c.title)).toEqual(['Fix the login']);
  });

  it('at most the 50 newest, and a title that changed is read again', () => {
    const id = (n: number) => `0a1b2c3d-1111-4222-8333-${String(n).padStart(12, '0')}`;
    for (let n = 0; n < 55; n++) conversation(id(n), [you(`Number ${n}`)], n);
    const all = chat.conversations(session);
    expect(all.map((c) => c.title)).toEqual(Array.from({ length: 50 }, (_, i) => `Number ${54 - i}`));
    conversation(id(54), [you('Number 54'), { type: 'custom-title', customTitle: 'Renamed' }], 54);
    // Its size changed with it, which is how that is seen.
    expect(chat.conversations(session)[0].title).toBe('Renamed');
  });
});
