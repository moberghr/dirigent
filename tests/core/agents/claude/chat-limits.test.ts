import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { claudeAgent } from '../../../../src/core/agents/claude/adapter.js';
import { accountOf } from '../../../../src/core/agents/claude/rate-limits.js';
import type { ChatLimit } from '../../../../src/core/chat/chat-live.js';
import { readReadings, recordReading, usageDir } from '../../../../src/core/usage/usage-store.js';

/** The plan's limits a session in Chat hears, kept as readings of the account it runs on (agents/claude/chat-limits.ts). */

const resetsAt = '2027-01-15T15:00:00.000Z';
const limit = (used: number): ChatLimit[] => [{ window: 'five_hour', used, resetsAt }];
const heard = claudeAgent.chat!.heardLimits!;
const windowsOf = (account: string) => readReadings('claude').find((r) => r.account === account)?.windows;

beforeEach(() => fs.rmSync(usageDir(), { recursive: true, force: true }));

describe('the limits a session in Chat hears', () => {
  it('are a reading of the account it runs on, in the very shape the status line’s are', () => {
    const other = path.join(os.homedir(), '.claude-other');
    heard({}, limit(0.4));
    heard({ CLAUDE_CONFIG_DIR: other }, [{ window: 'seven_day', used: 1, resetsAt: null, reached: true }]);
    expect(windowsOf('default')).toEqual([{ id: 'five_hour', label: '5-hour limit', usedPercent: 40, resetsAt }]);
    expect(accountOf(other)).not.toBe('default');
    expect(windowsOf(accountOf(other))).toEqual([expect.objectContaining({ id: 'seven_day', usedPercent: 100, resetsAt: null })]);
  });

  it('leave the windows they don’t name as they are, those only a status line or a question tells', () => {
    const others = [
      { id: 'seven_day', label: 'Weekly limit', usedPercent: 12, resetsAt },
      { id: 'spend', label: 'Spend', usedPercent: 3, resetsAt: null, asked: true as const },
    ];
    recordReading(
      'claude',
      'default',
      [{ id: 'five_hour', label: '5-hour limit', usedPercent: 10, resetsAt }, ...others],
      Date.now() - 1000,
    );
    heard({}, limit(0.4));
    expect(windowsOf('default')).toHaveLength(3);
    expect(windowsOf('default')).toEqual(
      expect.arrayContaining([...others, expect.objectContaining({ id: 'five_hour', usedPercent: 40 })]),
    );
  });

  it('an older, lower figure of the same window doesn’t take its place', () => {
    heard({}, limit(0.4));
    heard({}, limit(0.3));
    expect(windowsOf('default')![0].usedPercent).toBe(40);
  });
});
