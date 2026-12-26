import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeProjectDir } from '../../../../src/core/agents/claude/activity.js';
import { claudeAgent } from '../../../../src/core/agents/claude/adapter.js';
import {
  claudeConversationToResume,
  claudeResumeLaunch,
  conversationToResume,
  conversationToShow,
  HEAD_BYTES,
  type ConversationIo,
} from '../../../../src/core/agents/claude/conversation.js';
import type { ChatPageWire } from '../../../../src/core/chat/chat-wire.js';
import { readChatPage } from '../../../../src/core/chat/chat-page.js';
import { getConfigPath } from '../../../../src/core/platform/config.js';
import { spawnSpecFor } from '../../../../src/core/pty/pty-pool.js';
import type { WorktreeSession } from '../../../../src/core/sessions/history.js';

/** Which conversation a start picks up, and which one the session's page shows: the same one. */

const A = '0a1b2c3d-1111-4222-8333-444455556666';
const B = '0a1b2c3d-7777-4888-9999-aaaabbbbcccc';
const C = '0a1b2c3d-dddd-4eee-8fff-000011112222';

describe('conversationToResume (the rule)', () => {
  /** A folder with these conversations, `newest` the newest made at a terminal; what was asked of it. */
  const folder = (ids: string[], newest: string | null = null) => {
    const asked: string[] = [];
    const io: ConversationIo = {
      has: (id) => (asked.push('has'), ids.includes(id)),
      any: () => (asked.push('any'), ids.length > 0),
      newestFromTerminal: () => (asked.push('newest'), newest),
    };
    return { io, asked };
  };

  it('in the Terminal with no record: whatever --continue finds, and nothing where there is none', () => {
    const some = folder([A], A);
    expect(conversationToResume({}, some.io)).toEqual({ resume: true });
    expect(some.asked).toEqual(['any']); // no file is read for it
    expect(conversationToResume({}, folder([]).io)).toEqual({ resume: false });
    expect(conversationToResume({ recorded: null }, some.io)).toEqual({ resume: true });
  });

  it('a recorded one that was never in Chat: --continue in the Terminal, by its id for Chat', () => {
    const { io } = folder([A, B], B);
    expect(conversationToResume({ recorded: { id: A } }, io)).toEqual({ resume: true });
    expect(conversationToResume({ recorded: { id: A }, forChat: true }, io)).toEqual({ resume: true, resumeId: A });
  });

  it('a recorded one that was in Chat: by its id in both, whatever is newer', () => {
    const { io } = folder([A, B], B);
    expect(conversationToResume({ recorded: { id: A, chat: true } }, io)).toEqual({ resume: true, resumeId: A });
    expect(conversationToResume({ recorded: { id: A, chat: true }, forChat: true }, io)).toEqual({ resume: true, resumeId: A });
  });

  it('a recorded one whose file is gone: as with no record', () => {
    const { io } = folder([B], B);
    expect(conversationToResume({ recorded: { id: A, chat: true } }, io)).toEqual({ resume: true });
    expect(conversationToResume({ recorded: { id: A, chat: true }, forChat: true }, io)).toEqual({ resume: true, resumeId: B });
    expect(conversationToResume({ recorded: { id: A, chat: true } }, folder([]).io)).toEqual({ resume: false });
  });

  it('the recorded one has no file, and only conversations --continue passes over are left: a new one, not a start that fails', () => {
    expect(conversationToResume({ recorded: { id: A, chat: true } }, folder([B], null).io)).toEqual({ resume: false });
    // Never in Chat: one started with --fresh and closed before its first message, beside one from Chat.
    expect(conversationToResume({ recorded: { id: A } }, folder([B], null).io)).toEqual({ resume: false });
    expect(conversationToResume({ recorded: { id: A } }, folder([B], B).io)).toEqual({ resume: true });
  });

  it('for Chat with no record: the newest made at a terminal; with none, a new conversation, though others are there', () => {
    expect(conversationToResume({ forChat: true }, folder([A, B], B).io)).toEqual({ resume: true, resumeId: B });
    expect(conversationToResume({ forChat: true }, folder([A], null).io)).toEqual({ resume: false });
  });

  it('an id that is not a UUID is never looked for, nor resumed', () => {
    const { io, asked } = folder(['../../x', '--help'], null);
    for (const id of ['../../x', '--help', '', `${A} --x`])
      expect(conversationToResume({ recorded: { id, chat: true } }, io)).toEqual({ resume: true });
    expect(asked).not.toContain('has');
  });
});

describe('over the files Claude Code keeps', () => {
  let home: string;
  let repo: string;
  let work: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    repo = path.join(home, 'wt', 'api');
    work = path.join(home, '.claude-work');
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
    fs.writeFileSync(
      getConfigPath(),
      JSON.stringify({ worktreesRoot: path.join(home, 'wt'), repos: {}, groups: {}, copyFiles: [], claudeAccounts: { work } }),
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const user = (entrypoint?: string, text = 'hi') => ({
    type: 'user',
    message: { role: 'user', content: text },
    ...(entrypoint ? { entrypoint } : {}),
  });
  /** A conversation's file for a Claude run in `cwd`, `age` minutes old. */
  function conversation(id: string, lines: unknown[], age = 0, cwd = repo, configDir = path.join(home, '.claude')): string {
    const dir = path.join(configDir, 'projects', encodeProjectDir(cwd));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.jsonl`);
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''));
    const at = new Date(Date.now() - age * 60_000);
    fs.utimesSync(file, at, at);
    return file;
  }
  const session = (extra: Partial<WorktreeSession> = {}): WorktreeSession => ({
    target: 'api',
    branch: 'feat/x',
    isGroup: false,
    paths: [repo],
    createdAt: '',
    lastAccessedAt: '',
    ...extra,
  });
  const forChat = (s = session()) => claudeConversationToResume(repo, { session: s, forChat: true });

  it('Chat never picks up a review (`"entrypoint":"sdk-cli"`), however new: the newest made at a terminal', () => {
    conversation(A, [{ type: 'summary' }, user('cli')], 60);
    conversation(B, [user('sdk-cli')], 1);
    expect(forChat()).toEqual({ resume: true, resumeId: A });
    expect(conversationToShow(session())?.id).toBe(A);
    // The Terminal is as it was: --continue, which finds its own.
    expect(claudeConversationToResume(repo, { session: session() })).toEqual({ resume: true });
  });

  it('only a review there: Chat starts a new conversation, and the page shows none', () => {
    conversation(B, [user('sdk-cli')]);
    expect(forChat()).toEqual({ resume: false });
    expect(conversationToShow(session())).toBeNull();
  });

  it('what a message says is no entrypoint: words about one change nothing', () => {
    conversation(A, [user('cli', 'why does it say "entrypoint":"sdk-cli" here?'), user('sdk-cli')], 1);
    expect(forChat()).toEqual({ resume: true, resumeId: A }); // made at a terminal, carried on in Chat
    conversation(B, [user(undefined, '"entrypoint":"sdk-cli"')]);
    expect(forChat().resumeId).toBe(B); // from a Claude Code that wrote none yet
  });

  it('a first message says where it was made however long it is: one with a pasted picture is found, a review with a long prompt is not', () => {
    conversation(A, [user('cli', 'x'.repeat(3 * HEAD_BYTES)), user('cli')], 60);
    conversation(B, [user('sdk-cli', 'x'.repeat(3 * HEAD_BYTES)), user('sdk-cli')], 1);
    expect(forChat()).toEqual({ resume: true, resumeId: A });
  });

  it('of a long conversation only the start is read', () => {
    conversation(A, [user('cli'), ...Array.from({ length: 8 }, () => user('cli', 'x'.repeat(HEAD_BYTES)))]);
    const read = vi.spyOn(fs, 'readSync');
    expect(forChat()).toEqual({ resume: true, resumeId: A });
    expect(read.mock.results.reduce((n, r) => n + (r.value as number), 0)).toBeLessThanOrEqual(HEAD_BYTES);
  });

  it('a file with no message, or not named by an id, is no conversation to pick up', () => {
    conversation(A, [user('cli')], 60);
    conversation(B, [{ type: 'summary' }], 2);
    conversation('agent-7', [user('cli')], 1);
    expect(forChat()).toEqual({ resume: true, resumeId: A });
  });

  it("looks in the session's own account only, or in the folder of the environment it will run with", () => {
    conversation(A, [user('cli')], 0, repo, work);
    const recorded = { conversation: { id: A, chat: true as const } };
    expect(claudeConversationToResume(repo, { session: session({ ...recorded, account: 'work' }) })).toEqual({ resume: true, resumeId: A });
    expect(claudeConversationToResume(repo, { session: session(recorded) })).toEqual({ resume: false }); // ~/.claude has none
    // The PTY host's way: the environment and the conversation, no session.
    expect(claudeConversationToResume(repo, { env: { CLAUDE_CONFIG_DIR: work }, ...recorded })).toEqual({ resume: true, resumeId: A });
    expect(claudeConversationToResume(repo, { env: {}, ...recorded })).toEqual({ resume: false });
    expect(conversationToShow(session({ ...recorded, account: 'work' }))?.id).toBe(A);
    expect(conversationToShow(session(recorded))).toBeNull();
  });

  it('the page shows the recorded conversation with its file, not a newer one; its file gone, the newest made at a terminal', () => {
    const file = conversation(A, [user('sdk-cli')], 60);
    const newer = conversation(B, [user('cli')], 1);
    const s = session({ conversation: { id: A, chat: true } });
    expect(conversationToShow(s)).toEqual({ id: A, file, cwd: repo });
    expect(forChat(s)).toEqual({ resume: true, resumeId: A });
    fs.rmSync(file);
    expect(conversationToShow(s)).toEqual({ id: B, file: newer, cwd: repo });
    expect(forChat(s)).toEqual({ resume: true, resumeId: B });
  });

  it("the session's folder is gone (archived, its worktree removed): its page still shows its conversation", () => {
    const file = conversation(A, [user('cli')]);
    fs.rmSync(repo, { recursive: true });
    expect(conversationToShow(session())).toEqual({ id: A, file, cwd: repo });
    expect(conversationToShow(session({ conversation: { id: A } }))).toEqual({ id: A, file, cwd: repo });
  });

  it('a group whose conversation is in one of its repos: a start in Chat runs there, and resumes the one its page shows', () => {
    const root = path.join(home, 'wt', 'shop');
    const web = path.join(root, 'web');
    const api = path.join(root, 'api');
    for (const p of [web, api]) fs.mkdirSync(p, { recursive: true });
    conversation(A, [user('cli')], 5, web);
    conversation(B, [user('cli')], 60, root); // what a start in the group's own folder would find
    const group = session({ isGroup: true, paths: [api, web], runsIn: 'chat' });
    const started = (s: WorktreeSession) => {
      const { cwd } = spawnSpecFor(s)!;
      return { cwd, ...claudeConversationToResume(cwd, { session: s, forChat: true }) };
    };
    const recorded = { ...group, conversation: { id: A } };
    for (const s of [recorded, group]) {
      expect(conversationToShow(s)).toMatchObject({ id: A, cwd: web });
      expect(started(s)).toEqual({ cwd: web, resume: true, resumeId: A });
    }
    // In the Terminal it starts where it did, in the group's folder.
    expect(spawnSpecFor({ ...recorded, runsIn: undefined })?.cwd).toBe(root);
    // That repo's folder is gone: nothing can start there, so both go on with the one in a folder that is there.
    fs.rmSync(web, { recursive: true });
    expect(conversationToShow(recorded)).toMatchObject({ id: B, cwd: root });
    expect(started(recorded)).toEqual({ cwd: root, resume: true, resumeId: B });
  });

  it('dirigent resume: a Chat conversation in the folder its file is kept for, by its id; any other as --continue needs it', () => {
    const web = path.join(home, 'wt', 'shop', 'web');
    const api = path.join(home, 'wt', 'shop', 'api');
    for (const p of [web, api]) fs.mkdirSync(p, { recursive: true });
    const group = session({ isGroup: true, paths: [api, web] });
    conversation(A, [user('sdk-cli')], 60, web);
    conversation(B, [user('cli')], 1, api); // newer, in another repo of the group
    expect(claudeResumeLaunch({ ...group, conversation: { id: A, chat: true } })).toEqual({
      launchPath: web,
      hasConversation: true,
      resumeId: A,
    });
    expect(claudeResumeLaunch({ ...group, conversation: { id: A } })).toEqual({ launchPath: api, hasConversation: true });
    expect(claudeResumeLaunch({ ...group, conversation: { id: C, chat: true } })).toEqual({ launchPath: api, hasConversation: true });
    expect(claudeResumeLaunch(group)).toEqual({ launchPath: api, hasConversation: true });
  });

  it('dirigent resume: the recorded conversation has no file and only one made without a terminal is left: a new one there', () => {
    conversation(B, [user('sdk-cli')]);
    expect(claudeResumeLaunch(session({ conversation: { id: A, chat: true } }))).toEqual({ launchPath: repo, hasConversation: false });
    expect(claudeResumeLaunch(session({ conversation: { id: A } }))).toEqual({ launchPath: repo, hasConversation: false });
  });

  it('the Chat page of a session: its conversation, read through the agent; a cursor of the one before a /clear starts over', async () => {
    const chat = claudeAgent.chat!;
    /** As its route answers. */
    const page = async (s: WorktreeSession, after?: string): Promise<ChatPageWire> => {
      const c = chat.conversation(s);
      if (!c) return { conversation: null, runs: null, messages: [], before: null, after: null, more: false, reset: after !== undefined };
      return {
        conversation: c.id,
        runs: null,
        ...(await readChatPage({ file: c.file, conversationId: c.id, read: chat.records, sentId: chat.sentId, after })),
      };
    };
    expect(await page(session())).toMatchObject({ conversation: null, messages: [], after: null });

    conversation(A, [{ type: 'summary' }, user('cli', 'Fix the login bug')], 5);
    conversation(B, [user('sdk-cli', 'Now the logout')]);
    const first = await page(session({ conversation: { id: A } }));
    expect(first).toMatchObject({ conversation: A, before: null, reset: false });
    expect(first.messages.map((m) => m.records)).toEqual([[{ kind: 'you', text: 'Fix the login bug' }]]);

    const cleared = await page(session({ conversation: { id: B, chat: true } }), first.after!);
    expect(cleared).toMatchObject({ conversation: B, reset: true });
    expect(cleared.messages.map((m) => m.records)).toEqual([[{ kind: 'you', text: 'Now the logout' }]]);
  });

  it("the PTY host is told a session's conversation, and nothing of one when none is recorded", () => {
    expect(spawnSpecFor(session({ conversation: { id: A, chat: true } }))?.conversation).toEqual({ id: A, chat: true });
    expect(spawnSpecFor(session())).not.toHaveProperty('conversation');
  });
});
