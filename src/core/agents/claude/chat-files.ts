import fs from 'node:fs';
import path from 'node:path';
import type { ChatConversation } from '../../chat/chat-wire.js';
import { isConversationId } from '../../platform/ai-launcher.js';
import { logSwallowed } from '../../platform/best-effort.js';
import type { WorktreeSession } from '../../sessions/session-types.js';
import { encodeProjectDir, projectsRootOf, projectTranscripts, sessionRunFolders, type ProjectFile } from './activity.js';
import { isObj, str, words, type Obj } from './chat-json.js';
import { claudeChatRecords } from './chat.js';
import { configDirVia, conversationToShow } from './conversation.js';

/**
 * The files of a session in Chat beside its conversation's own: its subagents' conversations, and the other conversations of
 * its folder. Every name used is one that was listed: an id that comes from a page is compared, never made into a path.
 */

/** A subagent's `.meta.json` is a few hundred bytes. */
const META_MAX = 64 * 1024;
/** Which call started the agent of a `.meta.json`, by its path: it is written once, and asked for again while its card is open. */
const startedBy = new Map<string, string>();

/**
 * Claude Code keeps a subagent's conversation as it goes in `<conversation>/subagents/agent-<its id>.jsonl`, and says in the
 * `.meta.json` beside it which call started it; a workflow's in `subagents/workflows/<run>/`, where nothing says so.
 */
export function subagentConversation(
  session: WorktreeSession,
  by: { tool: string } | { agent: string },
): { id: string; file: string } | null {
  const conversation = conversationToShow(session);
  if (!conversation) return null;
  const folder = path.join(conversation.file.replace(/\.jsonl$/, ''), 'subagents');
  const isIt = (agent: { id: string; file: string }) =>
    'agent' in by ? agent.id === `agent-${by.agent}` : !!by.tool && toolOf(agent.file) === by.tool;
  const found = agentsIn(folder).find(isIt);
  if (found || 'tool' in by) return found ?? null;
  const runs = path.join(folder, 'workflows');
  for (const run of entriesOf(runs)) {
    const agent = run.isDirectory() ? agentsIn(path.join(runs, run.name)).find(isIt) : undefined;
    if (agent) return agent;
  }
  return null;
}

/** Links aside: a file that is one says nothing of whose it is. */
const agentsIn = (folder: string): Array<{ id: string; file: string }> =>
  entriesOf(folder)
    .filter((e) => e.isFile() && /^agent-[\w-]+\.jsonl$/.test(e.name))
    .map((e) => ({ id: e.name.slice(0, -'.jsonl'.length), file: path.join(folder, e.name) }));

function entriesOf(folder: string): fs.Dirent[] {
  try {
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return []; // none was started
  }
}

function toolOf(file: string): string | null {
  const meta = file.replace(/\.jsonl$/, '.meta.json');
  const known = startedBy.get(meta);
  if (known !== undefined) return known;
  try {
    if (fs.statSync(meta).size > META_MAX) return null;
    const said: unknown = JSON.parse(fs.readFileSync(meta, 'utf-8'));
    const tool = isObj(said) ? str(said.toolUseId) : '';
    if (startedBy.size > 5000) startedBy.clear();
    startedBy.set(meta, tool);
    return tool;
  } catch {
    return null; // not written yet, or being written
  }
}

/** How many of a folder's conversations may be picked from: the newest. */
const CONVERSATIONS_MAX = 50;
/** How much of a conversation is read for its title: its start has the first message, its end a title it was given. */
const START_BYTES = 256 * 1024;
const END_BYTES = 64 * 1024;

const titles = new Map<string, { mtimeMs: number; size: number; title: string }>();

/** Where a start in Chat looks for one to go on with (`conversationToShow`): the session's own folders, on its account. */
export function conversationsOf(session: WorktreeSession): ChatConversation[] {
  const root = projectsRootOf(configDirVia({ session }));
  const current = conversationToShow(session)?.id;
  const files = [...new Set(sessionRunFolders(session).map((cwd) => path.join(root, encodeProjectDir(cwd))))]
    .flatMap((dir) => projectTranscripts(dir))
    .map((f) => ({ ...f, id: path.basename(f.file, '.jsonl') }))
    .filter((f) => isConversationId(f.id))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files.slice(0, CONVERSATIONS_MAX).flatMap((f) => {
    const title = titleOf(f);
    // Nothing was ever said in it: there is nothing to go on with.
    if (!title) return [];
    return [
      { id: f.id, title, at: new Date(f.mtimeMs).toISOString(), bytes: f.size, ...(f.id === current ? { current: true as const } : {}) },
    ];
  });
}

function titleOf({ file, mtimeMs, size }: ProjectFile): string {
  const known = titles.get(file);
  if (known?.mtimeMs === mtimeMs && known.size === size) return known.title;
  let title: string;
  try {
    title = givenTitle(linesOf(file, Math.max(0, size - END_BYTES), size)) || firstWords(linesOf(file, 0, START_BYTES));
  } catch (err) {
    // Not kept: it may be read the next time.
    logSwallowed('read the title of a conversation', err);
    return '';
  }
  if (titles.size > 1000) titles.clear();
  titles.set(file, { mtimeMs, size, title });
  return title;
}

/** Yours over the one Claude gave it; the last of each. */
function givenTitle(lines: readonly Obj[]): string {
  const last = (type: string, key: string) => words(lines.filter((l) => l.type === type && str(l[key]).trim()).at(-1)?.[key]);
  return last('custom-title', 'customTitle') || last('ai-title', 'aiTitle') || last('summary', 'summary');
}

function firstWords(lines: readonly Obj[]): string {
  const records = lines.flatMap(claudeChatRecords);
  const said = records.find((r) => r.kind === 'you') ?? records.find((r) => r.kind === 'command');
  if (said && 'text' in said) return words(said.text);
  return records.some((r) => r.kind === 'picture') ? 'A picture' : '';
}

/** The whole lines between two places of a file, parsed. */
function linesOf(file: string, from: number, to: number): Obj[] {
  let text: string;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(to - from);
    text = buf.toString('utf-8', 0, fs.readSync(fd, buf, 0, buf.length, from));
  } finally {
    fs.closeSync(fd);
  }
  // One that is cut at either end isn't JSON.
  return text.split('\n').flatMap((raw) => {
    try {
      const line: unknown = JSON.parse(raw);
      return isObj(line) ? [line] : [];
    } catch {
      return [];
    }
  });
}
