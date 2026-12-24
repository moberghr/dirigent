import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// A busy Windows: no program could be named in time.
vi.mock('../../../src/core/platform/pid-names.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/platform/pid-names.js')>()),
  pidNames: { now: () => new Map(), soon: () => new Map() },
}));
import { stillAtWork } from '../../../src/core/pty/idle-sleep.js';
import { sleepChecks } from '../../../src/core/pty/sleep-checks.js';

describe('what idle sleep asks of an agent in the PTY host', () => {
  it('Claude Code’s own state, though no program could be named: one with a workflow at work is not put to sleep', async () => {
    const dir = path.join(os.homedir(), '.claude', 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    const startedAt = new Date().toISOString();
    fs.writeFileSync(
      path.join(dir, '6161.json'),
      JSON.stringify({ pid: 6161, sessionId: 'c', cwd: os.homedir(), status: 'busy', statusUpdatedAt: 1, startedAt: Date.now() }),
    );
    const checks = {
      ...sleepChecks(),
      shown: () => 'idle' as const,
      resumable: () => true,
      backgroundCommands: () => 0,
      runningFrom: async () => [],
    };
    expect(await stillAtWork({ id: 's1', pid: 6161, startedAt }, checks)).toMatch(/Claude Code says it is busy/);
  });
});
