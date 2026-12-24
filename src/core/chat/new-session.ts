import { agentOf } from '../agents/index.js';
import type { WorkConfig } from '../platform/config.js';
import { chatStartRefusal } from '../pty/pty-pool.js';
import { setSessionRunsIn } from '../sessions/history.js';
import type { WorktreeSession } from '../sessions/session-types.js';

/**
 * A session you just made in the dashboard runs in Chat where the setting `chat.newSessions` says so. Recorded before its
 * agent starts, so its first message starts it there. One that couldn't run in Chat now stays in Terminal, as without the
 * setting, and why is returned, to be shown: the worktree is made either way. Null when there is nothing to say.
 */
export async function newSessionInChat(session: WorktreeSession, config: Pick<WorkConfig, 'chat'>): Promise<string | null> {
  if (config.chat?.newSessions !== 'chat' || !agentOf(session).chat) return null;
  const stays = (why: string): string => `it starts in Terminal, not in Chat: ${why}`;
  try {
    const refused = await chatStartRefusal(session);
    if (refused) return stays(refused);
    setSessionRunsIn(session.target, session.branch, 'chat');
    return null;
  } catch (err) {
    return stays(err instanceof Error ? err.message : String(err));
  }
}
