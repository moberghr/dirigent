import chalk from 'chalk';
import { agentOf } from '../../core/agents/index.js';
import { callWorkWeb } from '../../core/platform/web-discovery.js';
import { sessionIdFor } from '../../core/sessions/session-id.js';
import type { RunsInRequest, RunsInWire } from '../../core/chat/chat-wire.js';
import type { WorktreeSession } from '../../core/sessions/session-types.js';

// A session in Chat, for the commands that would open a terminal for it (attach, tree, resume, recent): they start
// nothing and say where it is. A second agent on its conversation would write to it beside the one in Chat.

/** It runs in Chat: set so, and its agent can (one that can't stays in its terminal: pty-pool.ts, `inChat`). */
export const inChat = (session: WorktreeSession): boolean => session.runsIn === 'chat' && !!agentOf(session).chat;

/** The session as you type it after a command. */
const typed = (s: WorktreeSession): string => `${s.target}${s.branch ? ` ${s.branch}` : ''}`;

/** Say that it is in Chat, so nothing was started here, and the two ways on. */
export function sayInChat(session: WorktreeSession): void {
  console.error(
    chalk.yellow(
      `${session.target} · ${session.branch || '(base)'} runs in Chat, without a terminal: it is in the dashboard (\`dirigent web\`).`,
    ),
  );
  console.error(
    chalk.gray(
      `Move it to a terminal: dirigent attach ${typed(session)} --terminal. Or leave it there and write to it: dirigent send ${typed(session)} -m "…"`,
    ),
  );
}

/** A switch stops its agent and starts it again, which takes longer than a call's usual 15 s. */
const SWITCH_TIMEOUT_MS = 60_000;

/**
 * Move it from Chat to the terminal, on the same conversation. By the dashboard, the only one that switches a session
 * (`POST …/runs-in`): it knows whether the agent works, and stops it before it starts it again. Says how it went;
 * resolves whether it is in the terminal now.
 */
export async function moveToTerminal(session: WorktreeSession, opts: { force: boolean }): Promise<boolean> {
  const body: RunsInRequest = { in: 'terminal', ...(opts.force ? { force: true } : {}) };
  const r = await callWorkWeb<RunsInWire>('POST', `/api/sessions/${sessionIdFor(session)}/runs-in`, body, SWITCH_TIMEOUT_MS);
  if (r.ok) {
    console.error(chalk.gray('Moved from Chat to the terminal, on the same conversation.'));
    return true;
  }
  console.error(chalk.red(r.error));
  if (r.working) console.error(chalk.yellow(`To move it anyway: dirigent attach ${typed(session)} --terminal --force`));
  return false;
}
