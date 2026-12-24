import { afterEach, expect, it, vi } from 'vitest';

const start = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({ ...(await original<typeof import('node:child_process')>()), execFile: start }));

const PLATFORM = process.platform;
const on = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform });
on('win32'); // which system it is on is read once, as it loads
const { pidNames } = await import('../../../src/core/platform/pid-names.js');
on(PLATFORM);
afterEach(() => void on(PLATFORM));

it('tasklist that Windows won’t start (Node throws that, it doesn’t call back): the pid isn’t known yet, and is asked for again', async () => {
  on('win32');
  start.mockImplementationOnce(() => {
    throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });
  });
  start.mockImplementation((_cmd, _args, _opts, done: (err: null, out: string) => void) => done(null, `"node.exe","${process.pid}"\r\n`));
  const first = pidNames.soon();
  expect([first.get(process.pid), first.pending()]).toEqual([undefined, true]);
  await vi.waitFor(() => expect(pidNames.soon().get(process.pid)).toBe('node.exe'));
  expect(start).toHaveBeenCalledTimes(2);
});
