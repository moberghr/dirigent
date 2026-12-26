import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TerminalPathWire } from '../../src/core/api-types.js';
import { GATHER_MS, namedFiles } from '../../src/web/src/state/chat-files.js';

/** Which of the files that a conversation names are there (state/chat-files.ts). */

const wire = (raw: string): TerminalPathWire =>
  raw.startsWith('src/')
    ? { raw, path: `/work/api/${raw}`, kind: 'file', opens: 'editor' }
    : { raw, path: null, kind: 'missing', opens: null };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('what is shown at the same time is asked in one request, each name once', async () => {
  const resolve = vi.fn(async (raws: string[]) => raws.map(wire));
  const files = namedFiles(resolve);
  expect(files.known('src/a.ts')).toBeUndefined();
  const all = Promise.all(['src/a.ts', 'src/b.ts', 'src/a.ts', 'gone.ts'].map(files.ask));
  await vi.advanceTimersByTimeAsync(GATHER_MS);
  expect((await all).map((r) => r.kind)).toEqual(['file', 'file', 'file', 'missing']);
  expect(resolve.mock.calls).toEqual([[['src/a.ts', 'src/b.ts', 'gone.ts']]]);
  expect(files.known('src/a.ts')).toEqual(wire('src/a.ts'));

  // Known a moment ago: not asked again.
  const again = files.ask('src/a.ts');
  await vi.advanceTimersByTimeAsync(GATHER_MS);
  expect((await again).kind).toBe('file');
  expect(resolve).toHaveBeenCalledTimes(1);
});

it('a name too long for a path is none, and isn’t asked: the server would refuse the others with it', async () => {
  const resolve = vi.fn(async (raws: string[]) => raws.map(wire));
  const files = namedFiles(resolve);
  const all = Promise.all([`src/${'a'.repeat(5000)}.ts`, 'src/a.ts'].map(files.ask));
  await vi.advanceTimersByTimeAsync(GATHER_MS);
  expect((await all).map((r) => r.kind)).toEqual(['missing', 'file']);
  expect(resolve.mock.calls).toEqual([[['src/a.ts']]]);
});

it('a request that fails says that none is there, and is no error of the page', async () => {
  const files = namedFiles(async () => Promise.reject(new Error('404')));
  const asked = files.ask('src/a.ts');
  await vi.advanceTimersByTimeAsync(GATHER_MS);
  expect((await asked).kind).toBe('missing');
});
