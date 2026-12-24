import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeAgent } from '../../../src/core/agents/claude/adapter.js';
import type { LiveAgent } from '../../../src/core/agents/types.js';
import { pidNames, type PidTable } from '../../../src/core/platform/pid-names.js';

const listed = vi.hoisted(() => ({ table: null as Map<number, string> | null }));
vi.mock('../../../src/core/platform/process.js', async (original) => ({
  ...(await original<typeof import('../../../src/core/platform/process.js')>()),
  recentProcessTable: () => listed.table,
}));

const { liveAgentsSoon } = await import('../../../src/core/agents/index.js');

const PLATFORM = process.platform;
const on = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform });
/** Claude says that it runs under pid 7: it counts once the program there is known to be it. */
const running = () =>
  vi
    .spyOn(claudeAgent.live!, 'running')
    .mockImplementation((table?: PidTable) => (table?.get(7) === 'claude' ? [{ pid: 7 } as LiveAgent] : []));
afterEach(() => {
  on(PLATFORM);
  listed.table = null;
  vi.restoreAllMocks();
});

describe('liveAgentsSoon', () => {
  it('on Windows: not known while a pid it looked up isn’t, then the ones that run', () => {
    on('win32');
    running();
    const names = new Map<number, string>();
    vi.spyOn(pidNames, 'soon').mockImplementation(() => {
      let missing = false;
      return { get: (pid) => ((missing ||= !names.has(pid)), names.get(pid)), pending: () => missing };
    });
    expect(liveAgentsSoon()).toEqual({ agents: [], known: false });
    names.set(7, 'claude');
    expect(liveAgentsSoon()).toEqual({ agents: [{ pid: 7 }], known: true });
  });

  it('elsewhere: not known until the list of processes is there', () => {
    on('linux');
    running();
    expect(liveAgentsSoon()).toEqual({ agents: [], known: false });
    listed.table = new Map();
    expect(liveAgentsSoon().known).toBe(false);
    listed.table = new Map([[7, 'claude']]);
    expect(liveAgentsSoon()).toEqual({ agents: [{ pid: 7 }], known: true });
  });
});
