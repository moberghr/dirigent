import fs from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getLogPath } from '../../../src/core/platform/logger.js';

/** The PR watch's wake as ci-routes wires it: a session's agent started for a note, in a terminal or in Chat. */

const pool = vi.hoisted(() => ({
  runs: false,
  ensurePty: vi.fn<(id: string, opts: object) => Promise<unknown>>(),
  chatIsUp: vi.fn<(id: string) => Promise<void>>(),
}));
vi.mock('../../../src/core/pty/pty-pool.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/pty/pty-pool.js')>()),
  peekPty: () => pool.runs,
  ptyPids: () => new Set<number>(),
  ensurePty: pool.ensurePty,
  chatIsUp: pool.chatIsUp,
}));
vi.mock('../../../src/core/agents/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/agents/index.js')>()),
  liveAgents: () => [],
}));

const { WAKE_PROMPT, wakeForNote } = await import('../../../src/server/routes/ci-routes.js');

beforeEach(() => {
  pool.runs = false;
  pool.ensurePty.mockReset().mockResolvedValue({ port: 1 });
  pool.chatIsUp.mockReset().mockResolvedValue();
});

describe('ci-routes: wakeForNote', () => {
  it('starts it with the note, and says so only once an agent in Chat is up', async () => {
    let up = (): void => {};
    pool.chatIsUp.mockReturnValue(new Promise((resolve) => (up = resolve)));
    let told: string | null = null;
    const woken = wakeForNote('s1').then((how) => (told = how));
    await vi.waitFor(() => expect(pool.chatIsUp).toHaveBeenCalledExactlyOnceWith('s1'));
    expect(pool.ensurePty).toHaveBeenCalledExactlyOnceWith('s1', { initialPrompt: WAKE_PROMPT });
    expect(told).toBeNull();
    up();
    expect(await woken).toBe('started');
  });

  it('one that ends as it starts wasn’t woken, and the debug log says why', async () => {
    pool.chatIsUp.mockRejectedValue(new Error('Claude Code ended: not signed in'));
    expect(await wakeForNote('s1')).toBe('failed');
    expect(fs.readFileSync(getLogPath(), 'utf-8')).toContain('Claude Code ended: not signed in');
    pool.ensurePty.mockResolvedValue(null);
    expect(await wakeForNote('s1')).toBe('failed');
  });

  it('one that runs already is not started again', async () => {
    pool.runs = true;
    expect(await wakeForNote('s1')).toBe('running');
    expect(pool.ensurePty).not.toHaveBeenCalled();
  });
});
