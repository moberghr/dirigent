import fs from 'node:fs';
import path from 'node:path';
import { isConversationId, storedConversation } from '../../platform/ai-launcher.js';
import type { SessionConversation, WorktreeSession } from '../../sessions/session-types.js';
import type { ResumeChoice, ResumeVia } from '../types.js';
import { configDirEnv, sessionAccount } from './accounts.js';
import {
  encodeProjectDir,
  hasClaudeConversation,
  projectsRootOf,
  projectTranscripts,
  resolveResumeLaunch,
  sessionRunFolders,
  type ProjectFile,
} from './activity.js';

/**
 * Which of a session's conversations a start picks up, and which one its page shows. Claude Code's `--continue` takes the
 * newest one made at a terminal: it passes over a conversation held in Chat (a run without a terminal), and before
 * Dirigent's read-only runs stopped keeping theirs, the newest in the folder could be a review's. So the conversation a
 * session is in is recorded (`WorktreeSession.conversation`), and one that was in Chat is resumed by its id.
 */

/** What the decision asks of a folder's conversations. */
export interface ConversationIo {
  /** The conversation of this id has its file there. */
  has(id: string): boolean;
  /** There is any at all: `--continue` errors out where there is none. */
  any(): boolean;
  /** The newest one made at a terminal, by its id. */
  newestFromTerminal(): string | null;
}

/**
 * What a start picks up. A recorded conversation whose file is there: that one by its id, when Chat is starting or it was
 * in Chat. Else, in the Terminal, whatever `--continue` finds, as without a record; for Chat, the newest one made at a
 * terminal. None there: a new conversation. Pure over `io`.
 */
export function conversationToResume(o: { recorded?: SessionConversation | null; forChat?: boolean }, io: ConversationIo): ResumeChoice {
  const recorded = storedConversation(o.recorded);
  const kept = !!recorded && io.has(recorded.id);
  if (kept && (o.forChat || recorded.chat)) return { resume: true, resumeId: recorded.id };
  // The recorded one has no file (a new one closed before its first message, one deleted): the others may all be ones
  // `--continue` passes over (Chat's), and it would error out, at every start.
  if (!o.forChat) return { resume: recorded && !kept ? io.newestFromTerminal() !== null : io.any() };
  const newest = io.newestFromTerminal();
  return newest ? { resume: true, resumeId: newest } : { resume: false };
}

/** The config folder whose conversations a start finds: the one in the environment it will run with, else its session's account's. */
export const configDirVia = (via?: ResumeVia): string | undefined =>
  via?.env ? via.env.CLAUDE_CONFIG_DIR : configDirEnv(sessionAccount(via?.session)).CLAUDE_CONFIG_DIR;

const fileOf = (projectDir: string, id: string): string => path.join(projectDir, `${id}.jsonl`);

/** `conversationToResume` for a Claude started in `cwd`. */
export function claudeConversationToResume(cwd: string, via?: ResumeVia): ResumeChoice {
  const configDir = configDirVia(via);
  const projectDir = path.join(projectsRootOf(configDir), encodeProjectDir(cwd));
  return conversationToResume(
    { recorded: via?.conversation ?? via?.session?.conversation, forChat: via?.forChat },
    {
      has: (id) => fs.existsSync(fileOf(projectDir, id)),
      any: () => hasClaudeConversation(cwd, configDir),
      newestFromTerminal: () => newestFromTerminal(projectTranscripts(projectDir))?.id ?? null,
    },
  );
}

/**
 * Where to start a session in the Terminal to pick up its conversation (`AgentLaunch.resumeLaunch`): a conversation that
 * was in Chat in the folder its file is kept for, whatever was written elsewhere since; else as `--continue` needs it.
 */
export function claudeResumeLaunch(session: WorktreeSession): { launchPath: string; hasConversation: boolean; resumeId?: string } {
  const launch = resolveResumeLaunch(session);
  if (!session.conversation) return launch;
  if (session.conversation.chat) {
    for (const launchPath of sessionRunFolders(session)) {
      const { resumeId } = claudeConversationToResume(launchPath, { session });
      if (resumeId) return { launchPath, hasConversation: true, resumeId };
    }
  }
  return { ...launch, hasConversation: claudeConversationToResume(launch.launchPath, { session }).resume };
}

/**
 * The conversation a session's page shows, with its file and the folder it is kept for: the recorded one, else the newest
 * made at a terminal; null: none yet. Looked for in the session's own account, in every folder its agent may have run in.
 * A start in Chat runs in that folder (`spawnSpecFor`), so it resumes this very one: only a folder that is there will do,
 * unless none is (an archived session, a worktree removed), which starts nothing and still shows its conversation.
 */
export function conversationToShow(session: WorktreeSession): { id: string; file: string; cwd: string } | null {
  const root = projectsRootOf(configDirVia({ session }));
  const there = sessionRunFolders(session);
  const cwdOf = new Map(
    (there.length ? there : sessionRunFolders(session, false)).map((cwd) => [path.join(root, encodeProjectDir(cwd)), cwd]),
  );
  const found = conversationIn([...cwdOf.keys()], session.conversation?.id);
  return found && { ...found, cwd: cwdOf.get(path.dirname(found.file))! };
}

/** The recorded conversation where its file is among these projects folders, else the newest there made at a terminal. */
function conversationIn(dirs: readonly string[], recorded: string | undefined): { id: string; file: string } | null {
  if (isConversationId(recorded)) {
    const file = dirs.map((d) => fileOf(d, recorded)).find((f) => fs.existsSync(f));
    if (file) return { id: recorded, file };
  }
  return newestFromTerminal(dirs.flatMap((d) => projectTranscripts(d)));
}

/** The newest of these that was made at a terminal. Newest first, so usually one file's start is read. */
function newestFromTerminal(files: readonly ProjectFile[]): { id: string; file: string } | null {
  for (const { file } of [...files].sort((a, b) => b.mtimeMs - a.mtimeMs)) {
    const id = path.basename(file, '.jsonl');
    if (isConversationId(id) && madeAtTerminal(file)) return { id, file };
  }
  return null;
}

/** How much of a conversation's start is read to tell where it was made; more while its first message isn't whole in it. */
export const HEAD_BYTES = 256 * 1024;

/**
 * A conversation was made at a terminal, not by a run without one (a review, a script: `"entrypoint":"sdk-cli"`). The
 * first line that names an entrypoint decides: one made at a terminal and carried on in Chat has both. Messages with
 * none are a Claude Code's from before it wrote them: a terminal's. A first message is read however long it is (a pasted
 * picture is in its line, a review's prompt holds a diff). No message at all: no.
 */
function madeAtTerminal(file: string): boolean {
  for (let bytes = HEAD_BYTES; ; bytes *= 2) {
    const { lines, whole } = headLines(file, bytes);
    const named = lines.find((l) => typeof l.entrypoint === 'string');
    if (named) return named.entrypoint !== 'sdk-cli';
    const messages = lines.some((l) => l.type === 'user' || l.type === 'assistant');
    if (messages || whole) return messages;
  }
}

/** The whole lines in a file's first `bytes`, parsed, and whether that is all of it; none when it can't be read. */
function headLines(file: string, bytes: number): { lines: Array<{ type?: unknown; entrypoint?: unknown }>; whole: boolean } {
  let head: string;
  let whole: boolean;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(bytes);
      const read = fs.readSync(fd, buf, 0, bytes, 0);
      head = buf.toString('utf-8', 0, read);
      whole = read < bytes;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { lines: [], whole: true };
  }
  const raws = head.split('\n');
  if (!whole) raws.pop(); // cut in the middle
  const lines = raws.flatMap((raw) => {
    try {
      const line = JSON.parse(raw) as unknown;
      return line && typeof line === 'object' ? [line] : [];
    } catch {
      return []; // an empty line, or one being written right now
    }
  });
  return { lines, whole };
}
