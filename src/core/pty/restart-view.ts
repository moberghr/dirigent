/**
 * How a restart of agents is said (agent-restart.ts), the same in the dashboard,
 * the Activity panel and `dirigent restart`. Pure: the SPA imports it.
 */

/** What a waiting session does later: said of one in its turn, and of one whose turn is over and whose build still runs. */
export const LATER_TEXT = 'restarts when it is done';

/** "1 restarts when it is done", "2 restart when they are done". */
export const laterText = (n: number): string => `${n} ${n === 1 ? LATER_TEXT : 'restart when they are done'}`;

/** "2 sessions restarted · 1 restarts when it is done · 1 couldn't: <why>." */
export function restartCountsText(c: { restarted: number; later: number; failed: number; firstError?: string }): string {
  const parts: string[] = [];
  if (c.restarted) parts.push(`${c.restarted} session${c.restarted === 1 ? '' : 's'} restarted`);
  if (c.later) parts.push(laterText(c.later));
  if (c.failed) parts.push(`${c.failed} couldn't${c.firstError ? `: ${c.firstError}` : ''}`);
  return parts.length ? `${parts.join(' · ')}.` : 'Nothing to restart.';
}
