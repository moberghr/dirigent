import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, it, expect, afterEach } from 'vitest';
import { killTree, runAll } from './fixtures/processes.js';

/**
 * A real process whose screen copy's parse throws in xterm's timer (an uncaught exception) stays alive: the copy is
 * rebuilt and goes on parsing (core/pty/parse-guard.ts). The third throw within a minute ends it, as any other
 * uncaught error does.
 */
const CHILD = path.resolve(__dirname, 'fixtures/parse-throw-child.ts');
const pids: number[] = [];
const homes: string[] = [];

afterEach(() =>
  runAll([
    () => pids.splice(0).forEach(killTree),
    () => homes.splice(0).forEach((h) => fs.rmSync(h, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })),
  ]),
);

function run(throws: number): Promise<{ code: number | null; stdout: string; stderr: string; home: string }> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'parse-throw-'));
  homes.push(home);
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['--import', 'tsx', CHILD, String(throws)], {
      env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (c.pid) pids.push(c.pid);
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('error', reject);
    c.on('exit', (code) => resolve({ code, stdout, stderr, home }));
  });
}

describe('a parse that throws in a real process', () => {
  it('is survived: the process lives, the screen keeps what it had and what came after, and the log says so once', async () => {
    const r = await run(1);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ survived: 1, screen: 'kept after1', copy: true });
    const log = fs.readFileSync(path.join(r.home, '.dirigent', 'debug.log'), 'utf8');
    const lines = log.split('\n').filter((l) => l.includes('a parse threw, rebuilt'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('made-up parse error');
  }, 30_000);

  it('a second straight after starts that screen blank and is survived too', async () => {
    const r = await run(2);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ survived: 2, screen: 'after2', copy: true });
  }, 30_000);

  it('the third within a minute costs that terminal its screen copy, never the process', async () => {
    const r = await run(3);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ survived: 3, screen: '', copy: false });
    expect(fs.readFileSync(path.join(r.home, '.dirigent', 'debug.log'), 'utf8')).toContain('a parse threw a third time');
  }, 30_000);
});
