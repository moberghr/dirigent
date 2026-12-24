import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeAgent } from '../../../../src/core/agents/claude/adapter.js';
import {
  folderTrusted,
  trustedConfigText,
  trustFoldersIn,
  trustSessionFolder,
  type TrustIo,
} from '../../../../src/core/agents/claude/folder-trust.js';
import { saveConfig, loadConfig } from '../../../../src/core/platform/config.js';

/** Reported: a new worktree, or a session switched to another account, stopped at "do you trust this folder?". */
describe('a folder Dirigent starts a session in is trusted on its account first', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-trust-'));
    file = path.join(dir, '.claude.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const read = () =>
    JSON.parse(fs.readFileSync(file, 'utf-8')) as { projects: Record<string, Record<string, unknown>>; [k: string]: unknown };

  it('marks the folder, keeping its other state and the rest of the file', () => {
    const wt = path.resolve('/repos/worktrees/feat-x');
    fs.writeFileSync(
      file,
      JSON.stringify({ numStartups: 4, projects: { [wt]: { allowedTools: ['x'] }, '/other': { hasTrustDialogAccepted: true } } }),
    );
    expect(trustFoldersIn(file, [wt])).toEqual([wt]);
    const c = read();
    expect(c.numStartups).toBe(4);
    expect(c.projects[wt]).toEqual({ allowedTools: ['x'], hasTrustDialogAccepted: true });
    expect(c.projects['/other']).toEqual({ hasTrustDialogAccepted: true });
  });

  it('adds an entry for a folder the account has never seen', () => {
    fs.writeFileSync(file, JSON.stringify({ projects: {} }));
    const wt = path.resolve('/repos/bearing');
    trustFoldersIn(file, [wt]);
    expect(read().projects[wt]).toEqual({ hasTrustDialogAccepted: true });
  });

  it('writes nothing when it is trusted already', () => {
    const wt = path.resolve('/repos/bearing');
    const text = JSON.stringify({ projects: { [wt]: { hasTrustDialogAccepted: true } } });
    fs.writeFileSync(file, text);
    const io: TrustIo = { read: () => text, update: () => expect.fail('no write') };
    expect(trustFoldersIn(file, [wt], io)).toEqual([]);
  });

  it('never creates the file, nor replaces one it can’t read: Claude Code’s own state is not guessed', () => {
    const wt = path.resolve('/repos/bearing');
    expect(trustFoldersIn(file, [wt])).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
    fs.writeFileSync(file, '{ broken');
    expect(trustFoldersIn(file, [wt])).toEqual([]);
    expect(fs.readFileSync(file, 'utf-8')).toBe('{ broken');
  });

  it('decides again on the file as it is under the lock: a folder trusted meanwhile is left as it is', () => {
    expect(trustedConfigText(JSON.stringify({ projects: { '/a': { hasTrustDialogAccepted: true } } }), ['/a'])).toBeNull();
    expect(trustedConfigText('[]', ['/a'])).toBeNull();
    expect(JSON.parse(trustedConfigText('{}', ['/a'])!)).toEqual({ projects: { '/a': { hasTrustDialogAccepted: true } } });
  });

  it('goes to the session’s own account: ~/.claude.json for the default, <dir>/.claude.json for another', () => {
    const home = os.homedir();
    const admin = path.join(dir, 'admin');
    fs.mkdirSync(admin);
    fs.writeFileSync(path.join(admin, '.claude.json'), '{}');
    fs.writeFileSync(path.join(home, '.claude.json'), '{}');
    saveConfig({ ...loadConfig(), claudeAccounts: { admin } } as Parameters<typeof saveConfig>[0]);
    const wt = path.resolve('/repos/bearing');
    trustSessionFolder({ account: 'admin' }, wt);
    expect(JSON.parse(fs.readFileSync(path.join(admin, '.claude.json'), 'utf-8')).projects[wt]).toEqual({ hasTrustDialogAccepted: true });
    expect(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf-8'))).toEqual({});
    trustSessionFolder({}, wt);
    expect(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf-8')).projects[wt]).toEqual({ hasTrustDialogAccepted: true });
  });
});

/** A start in Chat asks: without a terminal Claude Code doesn't stop at its question, it just runs. */
describe('a folder is trusted on the session’s account', () => {
  const wt = path.resolve('/repos/worktrees/feat-x');
  const holding = (text: string | null): TrustIo => ({ read: () => text, update: () => expect.fail('it only reads') });

  it('yes once Dirigent marked it, on that account alone', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-trust-'));
    const home = os.homedir();
    try {
      fs.writeFileSync(path.join(dir, '.claude.json'), '{}');
      fs.writeFileSync(path.join(home, '.claude.json'), '{}');
      saveConfig({ ...loadConfig(), claudeAccounts: { admin: dir } } as Parameters<typeof saveConfig>[0]);
      expect(folderTrusted({ account: 'admin' }, wt)).toBe(false);
      trustSessionFolder({ account: 'admin' }, wt);
      expect(folderTrusted({ account: 'admin' }, wt)).toBe(true);
      expect(claudeAgent.chat?.trusted({ account: 'admin' }, wt)).toBe(true); // what a start in Chat asks
      expect(claudeAgent.chat?.trusted({}, wt)).toBe(false);
      expect(folderTrusted({ account: 'admin' }, path.join(wt, '..', 'feat-x'))).toBe(true); // the same key, however it is written
      expect(folderTrusted({}, wt)).toBe(false);
      expect(folderTrusted(null, wt)).toBe(false);
      trustSessionFolder(null, wt);
      expect(folderTrusted({}, wt)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(path.join(home, '.claude.json'), { force: true });
    }
  });

  it('with no accounts, on the config folder you set yourself (CLAUDE_CONFIG_DIR): Claude runs on that one, so it is marked and asked there', () => {
    const own = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-trust-'));
    const [ownConfig, homeConfig] = [own, os.homedir()].map((d) => path.join(d, '.claude.json'));
    const trustedIn = (file: string) => Object.keys((JSON.parse(fs.readFileSync(file, 'utf-8')) as { projects?: object }).projects ?? {});
    try {
      for (const file of [ownConfig, homeConfig]) fs.writeFileSync(file, '{}');
      vi.stubEnv('CLAUDE_CONFIG_DIR', own);
      saveConfig({ ...loadConfig(), claudeAccounts: undefined } as Parameters<typeof saveConfig>[0]);
      trustSessionFolder({}, wt);
      expect([trustedIn(ownConfig), trustedIn(homeConfig)]).toEqual([[wt], []]);
      expect(folderTrusted({}, wt)).toBe(true);
      // Trusted in ~/.claude.json alone, which that Claude never reads.
      fs.renameSync(ownConfig, homeConfig);
      expect(folderTrusted({}, wt)).toBe(false);
      // With an account configured the default one runs without the variable (accounts.ts `accountEnv`): on ~/.claude again.
      saveConfig({ ...loadConfig(), claudeAccounts: { admin: path.join(own, 'admin') } } as Parameters<typeof saveConfig>[0]);
      expect(folderTrusted({}, wt)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(own, { recursive: true, force: true });
      fs.rmSync(homeConfig, { force: true });
    }
  });

  it('no when marking it failed: that is only logged, and the start must not go on as if it had worked', () => {
    const failing: TrustIo = {
      read: () => '{"projects":{}}',
      update: () => {
        throw new Error('EACCES');
      },
    };
    expect(() => trustSessionFolder({}, wt, failing)).toThrow('EACCES');
    expect(folderTrusted({}, wt, failing)).toBe(false);
  });

  it('no when it was answered no, only another folder is, or the config is missing or can’t be read', () => {
    expect(folderTrusted({}, wt, holding(JSON.stringify({ projects: { [wt]: { hasTrustDialogAccepted: true } } })))).toBe(true);
    for (const text of [
      null,
      '',
      '{ broken',
      'null',
      '[]',
      '{}',
      '{"projects":null}',
      JSON.stringify({ projects: { [wt]: true } }),
      JSON.stringify({ projects: { [wt]: { hasTrustDialogAccepted: false } } }),
      JSON.stringify({ projects: { [wt]: { hasTrustDialogAccepted: 'true' } } }),
      JSON.stringify({ projects: { [path.dirname(wt)]: { hasTrustDialogAccepted: true } } }),
    ]) {
      expect(folderTrusted({}, wt, holding(text)), String(text)).toBe(false);
    }
  });
});
