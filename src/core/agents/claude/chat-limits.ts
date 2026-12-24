import type { ChatLimit } from '../../chat/chat-live.js';
import { recordReading } from '../../usage/usage-store.js';
import { accountOf, clampPercent, labelOf } from './rate-limits.js';

/**
 * The plan's limits as an agent in Chat hears of them with each answer of Claude's API, kept as the status line's are
 * (usage-store.ts): a session in Chat has no status line, and with only such sessions the top bar stood still. `env`: what
 * the agent runs with, which says whose limits they are.
 */
export function keepChatLimits(env: Readonly<NodeJS.ProcessEnv>, limits: readonly ChatLimit[]): void {
  const windows = limits.map((l) => ({
    id: l.window,
    label: labelOf(l.window),
    usedPercent: clampPercent(l.used * 100),
    resetsAt: l.resetsAt,
  }));
  recordReading('claude', accountOf(env.CLAUDE_CONFIG_DIR), windows, Date.now(), { some: true });
}
