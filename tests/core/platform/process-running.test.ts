import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { isPidRunning, pidGone } from '../../../src/core/platform/process.js';

describe('isPidRunning: a zombie is gone on macOS too (a wait on a server work asked to stop)', () => {
  it('reported: `dirigent web --dev --stop` said the dev server "did not stop" while it was <defunct>', () => {
    expect(isPidRunning(process.pid, () => 'ZN\n', 'darwin')).toBe(false);
    expect(isPidRunning(process.pid, () => 'S+\n', 'darwin')).toBe(true);
    expect(isPidRunning(process.pid, () => null, 'darwin')).toBe(true); // ps unreadable: alive is alive
  });
  it('elsewhere `ps` is never asked (Linux reads /proc in isPidAlive), and a dead pid is dead', () => {
    expect(isPidRunning(process.pid, () => 'Z', 'linux')).toBe(true);
    expect(isPidRunning(2 ** 22 + 12345, () => 'S', 'darwin')).toBe(false);
  });
});

describe('pidGone: a wait for a process that was told to end', () => {
  it('true once it has ended, false when it still runs at the end of the wait', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300)'], { stdio: 'ignore', windowsHide: true });
    expect(await pidGone(child.pid!, 10_000)).toBe(true);
    const t0 = Date.now();
    expect(await pidGone(process.pid, 150)).toBe(false);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(150);
  });
});
