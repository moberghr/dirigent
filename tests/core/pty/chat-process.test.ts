import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { encodeProjectDir } from '../../../src/core/agents/claude/activity.js';
import { agentById } from '../../../src/core/agents/index.js';
import {
  NOTHING_SAID,
  type ChatAbout,
  type ChatAnswer,
  type ChatFrame,
  type ChatSentState,
  type ChatState,
} from '../../../src/core/chat/chat-live.js';
import { getAiTool } from '../../../src/core/platform/ai-launcher.js';
import { getConfigPath } from '../../../src/core/platform/config.js';
import { getLogPath } from '../../../src/core/platform/logger.js';
import { collectingReporter, withReporter } from '../../../src/core/platform/report.js';
import { ChatProcess } from '../../../src/core/pty/chat-process.js';
import { PtyHostClient } from '../../../src/core/pty/pty-host-client.js';
import { startPtyHost, type PtyHostHandle } from '../../../src/core/pty/pty-host.js';
import { PtyRegistry, type PtyLike } from '../../../src/core/pty/pty-registry.js';
import { savePastedImage, pastedImagePath } from '../../../src/core/sessions/pasted-images.js';
import { readReadings, usageDir } from '../../../src/core/usage/usage-store.js';
import { isAlive, killTree, runAll } from '../../functional/fixtures/processes.js';

const kill = vi.hoisted(() => ({ fails: false, refused: false }));
vi.mock('../../../src/core/platform/process.js', async (original) => {
  const own = await original<typeof import('../../../src/core/platform/process.js')>();
  return {
    ...own,
    killTree: (pid: number) => !kill.fails && own.killTree(pid),
    killTreeAsync: async (pid: number) => {
      if (kill.refused) throw new Error('spawn EPERM');
      return !kill.fails && own.killTreeAsync(pid);
    },
  };
});

/**
 * An agent without a terminal, on a stand-in for `claude` (tests/fixtures/fake-claude-stream.cjs: what it does is chosen
 * by the words of the message), found on PATH and started as the real one is. Real processes: each one's pid is in
 * `pids`, and swept (§4.6).
 */

const FAKE = path.resolve(__dirname, '../../fixtures/fake-claude-stream.cjs');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('made up')]);

let root: string;
let bin: string;
let cwd: string;
let pids: string;
let log: string;
/** The processes a test started, also one that never got as far as writing its pid. */
let started: number[];

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chat-process-')));
  bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  if (process.platform === 'win32') {
    // As npm installs it: a claude.cmd that starts a Node script, which is started without cmd.exe.
    fs.copyFileSync(FAKE, path.join(bin, 'fake-claude-stream.cjs'));
    fs.writeFileSync(path.join(bin, 'claude.cmd'), '@node "%~dp0fake-claude-stream.cjs" %*\r\n');
  } else {
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  }
});
beforeEach(() => {
  const dir = fs.mkdtempSync(path.join(root, 'test-'));
  cwd = path.join(dir, 'work');
  fs.mkdirSync(cwd);
  pids = path.join(dir, 'pids');
  log = path.join(dir, 'log');
  started = [];
  trust([cwd]);
});
afterEach(async () => {
  vi.useRealTimers();
  kill.fails = kill.refused = false;
  if (fs.existsSync(pids)) started.push(...fs.readFileSync(pids, 'utf-8').split('\n').filter(Boolean).map(Number));
  await runAll([...started.map((pid) => () => killTree(pid)), () => fs.rmSync(getConfigPath(), { force: true })]);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

type Spec = ConstructorParameters<typeof ChatProcess>[0];

/** The environment a shell gives, with the stand-in first on PATH. */
function env(more: Record<string, string> = {}): Record<string, string> {
  // What a Claude these tests are run from says of itself is none of a shell's.
  const others = /^(PATH|CLAUDE.*)$/i;
  const own = Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !others.test(e[0]));
  const PATH = [bin, process.env.PATH ?? ''].join(path.delimiter);
  return { ...Object.fromEntries(own), PATH, FAKE_CLAUDE_PIDS: pids, FAKE_CLAUDE_LOG: log, ...more };
}

/** What one follower knows, from the frames it is told. */
class Follower {
  readonly frames: ChatFrame[] = [];
  state!: ChatState;
  about: ChatAbout | null = null;
  /** The text being written, put together from the frames; null: none. */
  live: string | null = null;
  /** The longest it was: the whole text of the last block. */
  text = '';
  private readonly waiting = new Set<() => void>();

  protected take(frame: ChatFrame): void {
    this.frames.push(frame);
    if (frame.type === 'state') {
      this.state = frame.state;
      this.live = frame.state.live?.text ?? null;
    } else if (frame.type === 'text') this.live = (this.live ?? 'text with no block: ') + frame.text;
    else if (frame.type === 'about') this.about = frame.about;
    if (this.live) this.text = this.live;
    this.look();
  }

  protected look(): void {
    for (const w of [...this.waiting]) w();
  }

  /** Once `ok` holds, looked at with each frame it is told. */
  until(what: string, ok: () => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const late = () => reject(new Error(`never: ${what}\n${String(JSON.stringify(this.state)).slice(0, 2000)}`));
      const timer = setTimeout(late, 15_000);
      const look = () => {
        if (!ok()) return;
        clearTimeout(timer);
        this.waiting.delete(look);
        resolve();
      };
      this.waiting.add(look);
      look();
    });
  }

  idle = () => this.until('idle', () => this.state.work === 'idle');
  asked = () => this.until('an ask', () => this.state.asks.length > 0);
  writing = () => this.until('some text', () => !!this.live);

  /** What it did, each thing once however often it was said. */
  works(from = 0): string[] {
    const works = this.frames.slice(from).flatMap((f) => (f.type === 'state' ? [f.state.work] : []));
    return works.filter((w, i) => w !== works[i - 1]);
  }

  /** What a message is, as it is told now. */
  is = (id: string): ChatSentState | undefined => this.state.sent.find((m) => m.id === id)?.is;
  /** All that was told of a message, each thing once. */
  toldOf(id: string): ChatSentState[] {
    const told = this.frames.flatMap((f) => (f.type === 'state' ? f.state.sent.filter((m) => m.id === id).map((m) => m.is) : []));
    return told.filter((is, i) => is !== told[i - 1]);
  }
  /** Until what became of a message is told: that comes just after its turn's end. */
  done = (id: string) => this.until('a message done', () => this.is(id) === 'done');
  /** Until nothing more is told of what it was sent so far. */
  quiet = () => this.until('every message done', () => this.state.work === 'idle' && this.state.sent.every((m) => m.is === 'done'));
}

/** A process, and one that follows it from its start. */
class Chat extends Follower {
  readonly process: ChatProcess;
  readonly exits: number[] = [];

  constructor(spec: Partial<Spec> = {}, Process = ChatProcess) {
    super();
    this.process = new Process({ cwd, tool: getAiTool({}), env: env(), resume: false, ...spec });
    started.push(this.process.pty.pid);
    this.process.onExit = (code) => {
      this.exits.push(code);
      this.look();
    };
    this.process.chat.follow((frame) => this.take(frame));
  }

  ended = () => this.until('its exit', () => this.exits.length > 0);

  /** A message, and its turn to the end. */
  async say(text: string): Promise<string> {
    this.text = '';
    expect(this.process.chat.send({ text })).toEqual({ ok: true });
    await this.idle();
    return this.text;
  }
}

/** A started one that takes messages. */
async function ready(spec: Partial<Spec> = {}, Process = ChatProcess): Promise<Chat> {
  const c = new Chat(spec, Process);
  await c.idle();
  return c;
}

/** Claude Code's own mark, in the config of `HOME`'s account, that a folder is trusted; none: it is trusted nowhere. */
const trust = (folders: string[]) =>
  fs.writeFileSync(
    path.join(os.homedir(), '.claude.json'),
    JSON.stringify({ projects: Object.fromEntries(folders.map((f) => [f, { hasTrustDialogAccepted: true }])) }),
  );

type Logged = { argv?: string[]; cwd?: string; port?: string; claudeEnv?: string[]; in?: Record<string, unknown> };
const lines = (file: string): unknown[] =>
  fs
    .readFileSync(file, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as unknown);
const logged = () => lines(log) as Logged[];
const debugLog = () => fs.readFileSync(getLogPath(), 'utf-8');
const requestOf = (line: Record<string, unknown>) => (line.request as { subtype?: string } | undefined)?.subtype ?? '';
/** What Dirigent asks it by itself, beside whatever it does. */
const OWN_QUESTIONS = ['get_settings', 'get_context_usage'];
/** The lines it was sent, but for those questions. */
const sent = () => logged().flatMap((l) => (l.in && !OWN_QUESTIONS.includes(requestOf(l.in)) ? [l.in] : []));
/** How often it was asked one of them. */
const asked = (what: (typeof OWN_QUESTIONS)[number]) => logged().filter((l) => l.in && requestOf(l.in) === what).length;
const conversation = (id: string | null) =>
  lines(path.join(os.homedir(), '.claude', 'projects', encodeProjectDir(cwd), `${id}.jsonl`)) as Array<Record<string, unknown>>;

const protocol = agentById('claude').chat!.protocol;

describe('starting it', () => {
  it("starts as a terminal's agent does, and says its first message over its input, never on the command line", async () => {
    const text = 'first "message" & more %PATH%\nwith a second line';
    const c = new Chat({ port: 4321, initialPrompt: text, env: env({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'a parent' }) });
    expect(c.state.work).toBe('starting');
    await c.idle();

    // Told to keep each file as it was before a message, which its terminal does by itself.
    const claudeEnv = ['CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING'];
    expect(logged()[0]).toEqual({ argv: [...protocol.args], cwd, port: '4321', claudeEnv });
    expect(sent()).toMatchObject([
      { type: 'control_request', request: { subtype: 'initialize' } },
      { type: 'user', message: { content: [{ type: 'text', text }] } },
    ]);
    expect(c.text).toBe(`You said: ${text}`);
    // The pid is the agent's own, not a shim's or a shell's: it is what its process file and the leftovers go by.
    expect(fs.readFileSync(pids, 'utf-8')).toBe(`${c.process.pty.pid}\n`);
  });

  it('picks up one conversation by its id', async () => {
    const before = await ready();
    await before.say('remember this');
    const id = before.state.conversation;
    before.process.dispose();
    await before.ended();

    const c = await ready({ resume: true, resumeId: id! });
    await c.say('go on');
    expect(
      logged()
        .filter((l) => l.argv)
        .at(-1)?.argv,
    ).toEqual(['--resume', id, ...protocol.args]);
    expect(c.state.conversation).toBe(id);
    const said = conversation(id).flatMap((l) =>
      l.type === 'user' ? [(l.message as { content: Array<{ text: string }> }).content[0].text] : [],
    );
    expect(said).toEqual(['remember this', 'go on']);
  });

  it('says why it ended when it ends as it starts', async () => {
    const id = randomUUID();
    const c = new Chat({ resume: true, resumeId: id });
    await c.ended();
    expect(c.state).toMatchObject({ work: 'ended', reason: `No conversation found with session ID: ${id}` });
    expect(c.exits).toEqual([1]);
  });

  it('throws, with the reason, when nothing was started', () => {
    const start = (spec: Partial<Spec>) => () => new Chat(spec);
    expect(start({ env: { ...env(), PATH: cwd } })).toThrow('claude not found on PATH');
    expect(start({ cwd: path.join(cwd, 'gone') })).toThrow(`the folder ${path.join(cwd, 'gone')} is gone`);
    expect(start({ tool: getAiTool({ aiCommand: 'opencode' }) })).toThrow("opencode can't be run without a terminal");
    expect(fs.existsSync(pids)).toBe(false);
  });

  it("isn't started in a folder it doesn't trust, on the account it is started with: without a terminal it can't ask you", async () => {
    const account = path.join(path.dirname(cwd), 'account');
    const other = env({ CLAUDE_CONFIG_DIR: account });
    const why = `Claude Code doesn't trust the folder ${cwd}, and without a terminal it can't ask you`;
    expect(() => new Chat({ env: other })).toThrow(why); // the default account's trust is not this one's
    fs.mkdirSync(account);
    fs.copyFileSync(path.join(os.homedir(), '.claude.json'), path.join(account, '.claude.json'));
    trust([]);
    expect(() => new Chat()).toThrow(why);
    expect(fs.existsSync(pids)).toBe(false);
    await ready({ env: other });
  });

  it('sends the pictures of its first message with it, and removes their files', async () => {
    const saved = savePastedImage(PNG);
    const file = pastedImagePath((saved as { id: string }).id)!;
    const c = new Chat({ initialPrompt: 'look', pasteImages: [file] });
    await c.idle();
    expect(c.text).toBe('You said: look (pictures: 1)');
    expect(sent()[1]).toMatchObject({
      message: { content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } }, {}] },
    });
    expect(fs.existsSync(file)).toBe(false);
  });

  it("a picture of its first message that can't be read doesn't cost the text: nobody is there to be told", async () => {
    const c = new Chat({ initialPrompt: 'look', pasteImages: [path.join(cwd, 'gone.png')] });
    await c.idle();
    expect(c.text).toBe('You said: look');
  });

  it('below normal priority with the setting agentsLowPriority, from its start', () => {
    // Not waited for: on a busy machine one below normal takes long to come up.
    // This one's own: on GitHub's Windows machines the tests themselves run below normal, and what they start inherits that.
    expect(os.getPriority(new Chat().process.pty.pid)).toBe(os.getPriority());
    fs.writeFileSync(getConfigPath(), JSON.stringify({ agentsLowPriority: true }));
    expect(os.getPriority(new Chat().process.pty.pid)).toBe(os.constants.priority.PRIORITY_BELOW_NORMAL);
  });
});

describe('what a follower is told', () => {
  it('the state first, what it can be told once it says so, then a turn: working, its text as it is written, its message, idle', async () => {
    // One nobody has run a turn of yet: what it says at its first is remembered.
    vi.resetModules();
    const { ChatProcess: Process } = await import('../../../src/core/pty/chat-process.js');
    const c = await ready({}, Process);
    expect(c.frames[0]).toEqual({
      type: 'state',
      state: { work: 'starting', conversation: null, live: null, asks: [], queued: 0, sent: [], model: null, mode: null, ...NOTHING_SAID },
    });
    expect(c.about?.commands.map((x) => x.name)).toEqual(['clear', 'compact', 'context', 'doctor']);
    expect(c.about?.models.map((x) => x.value)).toEqual(['default', 'small']);

    const from = c.frames.length;
    const id = randomUUID();
    expect(c.process.chat.send({ text: 'think about it', id })).toEqual({ ok: true });
    expect(c.state).toMatchObject({ work: 'working', sent: [{ id, is: 'waits' }] });
    await c.idle();
    await c.done(id);
    expect(c.toldOf(id)).toEqual(['waits', 'taken', 'done']);
    expect(c.works(from)).toEqual(['working', 'idle']);
    const lives = c.frames.slice(from).flatMap((f) => (f.type === 'state' ? [f.state.live?.kind ?? null] : []));
    expect(lives.filter((k, i) => k !== lives[i - 1])).toEqual([null, 'thinking', null, 'text', null]);
    expect(c.text).toBe('You said: think about it');
    expect(c.frames.slice(from).filter((f) => f.type === 'entry')).toHaveLength(3); // your message, the thinking, the text
    expect(c.state).toMatchObject({ work: 'idle', live: null, queued: 0, model: 'claude-large-1', mode: 'default' });
    // Your message is in the conversation under the id it was sent with.
    expect(conversation(c.state.conversation)[0]).toMatchObject({ type: 'user', uuid: id });

    // Which commands need a terminal it says only as a turn starts.
    expect(c.about?.commands.map((x) => x.name)).toEqual(['clear', 'compact', 'context']);
    await c.say('again');
    expect(c.frames.filter((f) => f.type === 'about')).toHaveLength(2);
    // The next one started doesn't offer them, not even before its first turn.
    const next = await ready({}, Process);
    expect(next.about?.commands.map((x) => x.name)).toEqual(['clear', 'compact', 'context']);
    // It also says who is logged in, and where: nobody's business here.
    expect(JSON.stringify(c.frames)).not.toMatch(/example\.com|Example Ltd|output-styles/);
  });

  it('the text at most every 50 ms, and to one that joins in the middle the whole of it: no letter twice, none lost', async () => {
    const c = await ready();
    const told: number[] = [];
    c.process.chat.follow((f) => f.type === 'text' && told.push(performance.now()));
    c.process.chat.send({ text: 'slow' });
    await c.until('a few frames', () => told.length >= 6);
    const gaps = told.slice(1).map((t, i) => t - told[i]);
    expect(Math.min(...gaps)).toBeGreaterThan(40);

    // One joins at each of the next lines, so between two frames as well.
    const joined: Array<{ first: string; text: string }> = [];
    c.process.onActivity = () => {
      if (joined.length === 12) return;
      const one = { first: '', text: '' };
      joined.push(one);
      c.process.chat.follow((f) => {
        if (f.type === 'state') one.text = f.state.live?.text ?? one.text;
        else if (f.type === 'text') one.text += f.text;
        one.first ||= f.type;
      });
    };
    await c.until('all joined, and more text', () => joined.length === 12 && c.live!.length > joined[11].text.length + 40);
    c.process.chat.interrupt();
    await c.idle();
    const count = c.text.trim().split(' ').length;
    expect(c.text).toBe(Array.from({ length: count }, (_, i) => `${i + 1} `).join(''));
    for (const one of joined) expect(one).toEqual({ first: 'state', text: c.text });
  });

  it("one that doesn't say what it can be told takes messages all the same", async () => {
    const c = await ready({ env: env({ FAKE_CLAUDE_NO_HELLO: '1' }) });
    expect(c.about).toBeNull();
    expect(await c.say('hello')).toBe('You said: hello');
  });

  it('one that throws stops nobody, and one that left is told no more', async () => {
    const c = new Chat();
    c.process.chat.follow(() => {
      throw new Error('a follower of yours');
    });
    const left: ChatFrame[] = [];
    c.process.chat.follow((f) => left.push(f))();
    await c.idle();
    expect(await c.say('hello')).toBe('You said: hello');
    expect(left).toHaveLength(1);
  });

  it('a /clear is a new conversation: the one its next turn names', async () => {
    const c = await ready();
    const told: string[] = [];
    c.process.onConversation = (now) => told.push(now);
    await c.say('hello');
    const before = c.state.conversation;
    await c.say('/clear');
    const after = c.state.conversation;
    expect(after).not.toBe(before);
    await c.say('hello again');
    expect(c.state.conversation).toBe(after);
    expect(told).toEqual([before, after]); // each once
    const said = conversation(after).filter((l) => l.type !== 'system' && !l.isMeta);
    expect(said).toHaveLength(3); // the command, your message, its answer
  });

  it('lines that are no JSON, or say nothing known, are passed over', async () => {
    const c = await ready();
    expect(await c.say('garbage')).toBe('You said: garbage');
  });

  it('a line of megabytes, its letters cut between two chunks', async () => {
    const c = await ready();
    const text = await c.say('huge');
    expect(text.length).toBe(4 * 1024 * 1024 + 1);
    expect(/^-ž+$/.test(text)).toBe(true);
  });
});

describe('messages', () => {
  it('one sent during a turn waits, and is a turn of its own: never idle between the two', async () => {
    const c = await ready();
    const from = c.frames.length;
    c.process.chat.send({ text: 'slow' });
    await c.writing();
    expect(c.process.chat.send({ text: 'and then this' })).toEqual({ ok: true });
    expect(c.state).toMatchObject({ work: 'working', queued: 1 });
    expect(c.process.chat.interrupt()).toBe(true);
    await c.idle();
    expect(c.text).toBe('You said: and then this');
    expect(c.works(from)).toEqual(['working', 'idle']);
    expect(c.state.queued).toBe(0);
  });

  it('one that waited long is still waiting when the turn ends, though the agent says it holds none', async () => {
    const c = await ready();
    const from = c.frames.length;
    c.process.chat.send({ text: 'slow' });
    await c.writing();
    c.process.chat.send({ text: 'and then this' });
    await new Promise((r) => setTimeout(r, 1200)); // no longer one just sent
    c.process.chat.interrupt();
    await c.idle();
    expect(c.text).toBe('You said: and then this');
    expect(c.works(from)).toEqual(['working', 'idle']);
  });

  it('several sent while it starts are all held, and answered in their order: the ones that wait together in one turn', async () => {
    const c = new Chat({ initialPrompt: 'one' });
    const [two, three] = [randomUUID(), randomUUID()];
    c.process.chat.send({ text: 'two', id: two });
    c.process.chat.send({ text: 'three', id: three });
    expect(c.state).toMatchObject({ work: 'starting', queued: 2, sent: [{ is: 'waits' }, { is: 'waits' }, { is: 'waits' }] });
    await c.idle();
    expect(c.works()).toEqual(['starting', 'working', 'idle']);
    expect(sent().flatMap((l) => (l.type === 'user' ? [(l.message as { content: Array<{ text: string }> }).content[0].text] : []))).toEqual(
      ['one', 'two', 'three'],
    );
    expect(c.text).toBe('You said: two\nthree');
    // Its file has them as one line, under the last one's id: that the other was taken too, only this says.
    await c.done(three);
    expect([c.toldOf(two), c.toldOf(three)]).toEqual([
      ['waits', 'taken', 'done'],
      ['waits', 'taken', 'done'],
    ]);
    const yours = conversation(c.state.conversation).filter((l) => l.type === 'user');
    expect(yours.map((l) => l.uuid)).toEqual([c.state.sent[0].id, three]);
  });

  it('one sent in the very moment a turn ends, which the agent has not counted, is still being worked on', async () => {
    const c = await ready();
    const from = c.frames.length;
    let second = false;
    c.process.chat.follow((f) => {
      // The turn's last message is told while its text still stands: its end is written already.
      if (f.type !== 'entry' || !c.state.live || second) return;
      second = true;
      c.process.chat.send({ text: 'second' });
    });
    c.process.chat.send({ text: 'first' });
    await c.idle();
    expect(c.text).toBe('You said: second');
    expect(c.works(from)).toEqual(['working', 'idle']);
  });

  it('one the agent takes into the running turn waits no longer: idle as soon as that turn is over', async () => {
    const c = await ready();
    c.process.chat.send({ text: 'slow' });
    await c.writing();
    const id = randomUUID();
    c.process.chat.send({ text: 'join', id });
    expect(c.state.queued).toBe(1);
    await c.until('it is taken', () => c.state.queued === 0);
    expect(c.state.work).toBe('working');
    expect(c.is(id)).toBe('taken');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // nothing is waited for
    c.process.chat.interrupt();
    await c.idle();
    vi.useRealTimers();
    expect(c.toldOf(id)).toEqual(['waits', 'taken', 'done']);
    expect(await c.say('hello')).toBe('You said: hello');
    // In the file it is no line of yours: the page knows it by the id it was sent with.
    const { records, sentId } = agentById('claude').chat!;
    const line = conversation(c.state.conversation).find((l) => l.type === 'attachment');
    expect(records(line)).toEqual([{ kind: 'you', text: 'join' }]);
    expect(sentId(line)).toBe(id);
  });

  it("one it never takes doesn't leave it working for good", async () => {
    const c = await ready();
    c.process.chat.send({ text: 'slow' });
    await c.writing();
    const id = randomUUID();
    c.process.chat.send({ text: 'lose this', id });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    c.process.chat.interrupt();
    await c.until('the turn is over', () => c.state.queued === 0);
    expect(c.state.work).toBe('working'); // the next one is due
    expect(c.is(id)).toBe('waits');
    vi.advanceTimersByTime(3000);
    expect(c.state.work).toBe('idle');
    expect(c.is(id)).toBe('lost');
    vi.useRealTimers();
    expect(await c.say('hello')).toBe('You said: hello');
    expect(c.is(id)).toBe('lost');
  });

  it('one given up on that it takes after all is taken: what it says itself counts', async () => {
    const c = await ready();
    const id = randomUUID();
    c.process.chat.send({ text: 'lose this', id });
    c.process['on']({ type: 'turn-end' });
    c.process['giveUpWaiting']();
    expect(c.state).toMatchObject({ work: 'idle', sent: [{ id, is: 'lost' }] });
    c.process['on']({ type: 'sent', id, is: 'taken' });
    expect(c.state).toMatchObject({ work: 'working', sent: [{ id, is: 'taken' }] });
    c.process['on']({ type: 'turn-end' });
    c.process['on']({ type: 'sent', id, is: 'taken' }); // said once more, it starts nothing
    expect(c.state.work).toBe('idle');
    c.process['on']({ type: 'sent', id, is: 'done' });
    expect(c.state).toMatchObject({ work: 'idle', sent: [{ id, is: 'done' }] });
  });

  it('one it drops while its turn is due is waited for no longer', async () => {
    const c = await ready();
    const id = randomUUID();
    const reported = collectingReporter();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    withReporter(reported, () => {
      c.process.chat.send({ text: 'lose this', id });
      c.process['on']({ type: 'turn-end' });
      c.process['on']({ type: 'sent', id, is: 'lost' });
      expect(c.state).toMatchObject({ work: 'idle', sent: [{ id, is: 'lost' }] });
      vi.advanceTimersByTime(3000);
    });
    expect(reported.entries).toEqual([]);
  });

  it('one whose turn is stopped is done, not lost: that turn is over, and it was in it', async () => {
    const c = await ready();
    const [first, second] = [randomUUID(), randomUUID()];
    c.process.chat.send({ text: 'slow', id: first });
    await c.writing();
    c.process.chat.send({ text: 'and then this', id: second });
    c.process.chat.interrupt();
    await c.idle();
    await c.done(second); // one that waits is not dropped by a Stop
    expect([c.toldOf(first), c.toldOf(second)]).toEqual([
      ['waits', 'taken', 'done'],
      ['waits', 'taken', 'done'],
    ]);
  });

  it('of many, the newest 50 that are settled are still named, and every one that is not', async () => {
    const c = await ready();
    const ids = Array.from({ length: 60 }, () => randomUUID());
    for (const id of ids.slice(0, 55)) c.process.chat.send({ text: 'hello', id });
    expect(c.state.sent).toHaveLength(55); // none of them is settled
    await c.done(ids[54]);
    expect(c.state.sent.map((m) => m.id)).toEqual(ids.slice(5, 55));

    for (const id of ids.slice(55)) c.process.chat.send({ text: 'slow', id });
    expect(c.state.sent.map((m) => m.id)).toEqual(ids.slice(5));
  });

  it("one it says it won't take is said too, and a Stop kept for it doesn't stop the turn of the next", async () => {
    const c = await ready();
    const id = randomUUID();
    c.process.chat.send({ text: 'drop this', id });
    expect(c.process.chat.interrupt()).toBe(true); // its turn hasn't started: kept until it does
    await c.idle();
    expect(c.toldOf(id)).toEqual(['waits', 'lost']);
    expect(await c.say('hello')).toBe('You said: hello');
  });

  it('goes as it is, a line separator in it too', async () => {
    const c = await ready();
    const text = 'a\u2028b\u2029c "quoted" \\ ž';
    expect(await c.say(text)).toBe(`You said: ${text}`);
  });

  it("a picture that isn't one of ours, or is no picture, refuses the whole message; nothing is sent or removed", async () => {
    const c = await ready();
    const ours = pastedImagePath((savePastedImage(PNG) as { id: string }).id)!;
    const notOurs = path.join(cwd, 'secret.png');
    fs.writeFileSync(notOurs, PNG);
    const noPicture = path.join(path.dirname(ours), `${randomUUID()}.png`);
    fs.writeFileSync(noPicture, 'not a picture');
    for (const bad of [notOurs, noPicture, path.join(path.dirname(ours), `${randomUUID()}.png`)])
      expect(c.process.chat.send({ text: 'look', images: [ours, bad] })).toEqual({ ok: false, why: 'picture' });
    expect([ours, notOurs, noPicture].map((f) => fs.existsSync(f))).toEqual([true, true, true]);
    expect(c.state.work).toBe('idle');

    expect(c.process.chat.send({ text: 'look', images: [ours] })).toEqual({ ok: true });
    await c.idle();
    expect(c.text).toBe('You said: look (pictures: 1)');
    expect(sent()).toHaveLength(2); // hello, and this one
    expect(fs.existsSync(ours)).toBe(false);
  });

  it('stop: the turn ends and the process stays up; with no turn there is nothing to stop', async () => {
    const c = await ready();
    expect(c.process.chat.interrupt()).toBe(false);
    c.process.chat.send({ text: 'slow' });
    await c.writing();
    expect(c.process.chat.interrupt()).toBe(true);
    await c.idle();
    expect(c.process.chat.interrupt()).toBe(false);
    expect(await c.say('still there?')).toBe('You said: still there?');
  });

  it('stop just after a message, before its turn has started: the agent says yes to that and runs it all the same, so it is told again', async () => {
    const c = await ready();
    c.process.chat.send({ text: 'slow' });
    expect(c.process.chat.interrupt()).toBe(true);
    await c.idle(); // left alone it counts for good
    // It was for that turn alone.
    c.process.chat.send({ text: 'and this' });
    await c.idle();
    expect(c.text).toBe('You said: and this');
  });

  it('stop while it starts: the turn of a message it holds already is stopped too; with none there is nothing to stop', async () => {
    const c = new Chat();
    expect(c.process.chat.interrupt()).toBe(false);
    c.process.chat.send({ text: 'slow' });
    expect(c.state.work).toBe('starting');
    expect(c.process.chat.interrupt()).toBe(true);
    await c.idle(); // left alone it counts for good
    expect(await c.say('still there?')).toBe('You said: still there?');
  });
});

describe('what it asks', () => {
  const ask = async (text: string) => {
    const c = await ready();
    c.process.chat.send({ text });
    await c.asked();
    return c;
  };

  it('a permission prompt is held until it is answered, by its own id; allowed, the call runs', async () => {
    const c = await ask('ask');
    const [asked] = c.process.chat.asks();
    expect(c.state.asks).toEqual([asked]);
    expect(asked).toMatchObject({
      request: { tool: 'Write' },
      input: { file_path: path.join(cwd, 'a.txt'), content: '1' },
      always: 'allow all edits for this session',
    });
    expect(Math.abs(Date.now() - Date.parse(asked.at))).toBeLessThan(10_000);
    expect(c.process.chat.answer({ askId: 'another', answer: 'allow' })).toEqual({ ok: false, why: 'no-ask' });

    expect(c.process.chat.answer({ askId: asked.id, answer: 'allow' })).toEqual({ ok: true });
    expect(c.state).toMatchObject({ work: 'working', asks: [] });
    expect(c.process.chat.answer({ askId: asked.id, answer: 'allow' })).toEqual({ ok: false, why: 'no-ask' });
    await c.idle();
    expect(c.text).toBe('Wrote a.txt.');
  });

  it("don't ask again: the next one isn't asked", async () => {
    const c = await ask('ask');
    c.process.chat.answer({ askId: c.state.asks[0].id, answer: 'always' });
    await c.idle();
    expect(c.state.mode).toBe('acceptEdits');
    const from = c.frames.length;
    expect(await c.say('ask')).toBe('Wrote a.txt.');
    expect(c.frames.slice(from).some((f) => f.type === 'state' && f.state.asks.length > 0)).toBe(false);
  });

  it('two calls in one message: the second is asked once the first is answered', async () => {
    const c = await ask('two asks');
    const first = c.state.asks[0];
    expect(first.input).toMatchObject({ content: '1' });
    c.process.chat.answer({ askId: first.id, answer: 'allow' });
    await c.asked();
    expect(c.state.asks).toHaveLength(1);
    expect(c.state.asks[0].input).toMatchObject({ content: '2' });
    c.process.chat.answer({ askId: c.state.asks[0].id, answer: 'allow' });
    await c.idle();
    expect(c.text).toBe('Wrote a.txt. Wrote b.txt.');
  });

  it('denied, the turn ends', async () => {
    const c = await ask('two asks');
    expect(c.process.chat.answer({ askId: c.state.asks[0].id, answer: 'deny' })).toEqual({ ok: true });
    await c.idle();
    expect(c.text).toBe('');
    expect(await c.say('still there?')).toBe('You said: still there?');
  });

  it('denied with words, it goes on with them in the same turn', async () => {
    const c = await ask('ask');
    expect(c.process.chat.answer({ askId: c.state.asks[0].id, answer: 'deny', words: 'Put it in docs/.' })).toEqual({ ok: true });
    expect(c.state.work).toBe('working');
    await c.idle();
    expect(c.text).toMatch(/^Not a\.txt: .*Put it in docs\/\.$/s);
  });

  it("an MCP server's form: values that don't fit are refused and it waits on; filled in, or declined", async () => {
    const c = await ready();
    const told: string[] = [];
    c.process.onForm = (asks) => told.push(asks);
    c.process.chat.send({ text: 'form' });
    await c.asked();
    expect(told).toEqual(['The MCP server tiny asks: Where to?']);
    const [{ id, form }] = c.state.asks;
    expect(form).toMatchObject({ server: 'tiny', message: 'Where to?', fields: [{ key: 'city', required: true }, { key: 'nights' }] });
    const wrong: ChatAnswer[] = [
      { askId: id, form: {} },
      { askId: id, form: { city: 'Rijeka', nights: 0 } },
      { askId: id, answer: 'allow' },
    ];
    for (const answer of wrong) expect(c.process.chat.answer(answer)).toEqual({ ok: false, why: 'bad-answer' });
    expect(c.state.asks).toHaveLength(1);
    expect(c.process.chat.answer({ askId: id, form: { city: 'Rijeka', nights: 2 } })).toEqual({ ok: true });
    await c.idle();
    expect(c.text).toBe('The form was answered: {"action":"accept","content":{"city":"Rijeka","nights":2}}');

    c.process.chat.send({ text: 'form' });
    await c.asked();
    expect(c.process.chat.answer({ askId: c.state.asks[0].id, decline: true })).toEqual({ ok: true });
    await c.idle();
    expect(c.text).toContain('{"action":"decline"}');
  });

  it("a question menu: one option, several, your own words; an answer that doesn't fit is refused and it waits on", async () => {
    const c = await ask('question');
    const { id, questions, request } = c.state.asks[0];
    expect(questions?.map((q) => q.question)).toEqual(['Which size?', 'Which colours?']);
    expect(request).toBeUndefined();
    expect(c.process.chat.answer({ askId: id, answer: 'allow' })).toEqual({ ok: false, why: 'bad-answer' });
    expect(c.process.chat.answer({ askId: id, answers: [{ picks: [3] }, { picks: [1] }] })).toEqual({ ok: false, why: 'bad-answer' });
    expect(c.state.asks).toHaveLength(1);
    expect(c.process.chat.answer({ askId: id, answers: [{ text: 'in between' }, { picks: [1, 3] }] })).toEqual({ ok: true });
    await c.idle();
    expect(c.text).toBe('You answered "Which size?"="in between", "Which colours?"="Red, Blue"');
  });

  it('stopped while it asks: the ask is gone with the turn', async () => {
    const c = await ask('ask');
    const { id } = c.state.asks[0];
    c.process.chat.interrupt();
    await c.until('no ask', () => c.state.asks.length === 0);
    await c.idle();
    expect(c.process.chat.answer({ askId: id, answer: 'allow' })).toEqual({ ok: false, why: 'no-ask' });
  });

  it('what a subagent asks in the background outlives the turn it was started in, and the next, until it is answered', async () => {
    const c = await ask('background');
    const [asked] = c.state.asks;
    await c.idle();
    expect(c.text).toBe('It works on.');
    expect(c.state.asks).toEqual([asked]);
    expect(await c.say('hello')).toBe('You said: hello');
    expect(c.state.asks).toEqual([asked]);
    expect(c.process.chat.answer({ askId: asked.id, answer: 'allow' })).toEqual({ ok: true });
    expect(c.state).toMatchObject({ work: 'idle', asks: [] });
    await vi.waitFor(() => expect(sent().at(-1)).toMatchObject({ type: 'control_response', response: { request_id: asked.id } }));
  });

  it('something nobody knows is answered, so it never waits on us', async () => {
    const c = await ready();
    expect(await c.say('unknown request')).toBe('It was answered: Dirigent does not know this request: made_up_request');
    expect(debugLog()).toMatch(/answer .*does not know this request: made_up_request/);
  });
});

describe('model and mode', () => {
  it('changed while it runs, in its own names for them; one it refuses is its own error, and nothing changed', async () => {
    const c = await ready();
    expect(await c.process.chat.set({ model: 'small' })).toEqual({ ok: true });
    expect(c.state.model).toBe('claude-small-1');
    expect(await c.process.chat.set({ mode: 'plan' })).toEqual({ ok: true });
    expect(c.state.mode).toBe('plan');
    expect(await c.process.chat.set({ model: 'nonsense' })).toEqual({ ok: false, error: "Model 'nonsense' not found" });
    expect(c.state).toMatchObject({ work: 'idle', model: 'claude-small-1', mode: 'plan' });
  });

  it('another model has its own effort and window: both asked again, also when a turn names it', async () => {
    const c = await ready();
    await vi.waitFor(() => expect(OWN_QUESTIONS.map(asked)).toEqual([1, 1]));
    await c.process.chat.set({ model: 'small' });
    await vi.waitFor(() => expect(OWN_QUESTIONS.map(asked)).toEqual([2, 2]));
    await c.process.chat.set({ mode: 'plan' });
    // As after a `/model` you sent as a message. How full its context is, is asked as that turn ends.
    c.process['readLine'](JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-large-1' }));
    await vi.waitFor(() => expect(OWN_QUESTIONS.map(asked)).toEqual([3, 2]));
  });

  it('a mode that skips permission checks is never asked for', async () => {
    const c = await ready();
    expect(await c.process.chat.set({ mode: 'bypassPermissions' })).toMatchObject({ ok: false, error: expect.stringContaining('mode') });
    await c.say('hello');
    expect(JSON.stringify(sent())).not.toContain('bypassPermissions');
  });

  it('no answer: said after 10 s; at its end at once', async () => {
    const c = await ready();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const late = c.process.chat.set({ model: 'no-answer' });
    vi.advanceTimersByTime(10_000);
    expect(await late).toEqual({ ok: false, error: "Claude Code didn't answer within 10 s" });
    // One that answers after that has changed it all the same: it is said what it is in now.
    const slow = c.process.chat.set({ model: 'slow-answer' });
    vi.advanceTimersByTime(10_000);
    expect(await slow).toMatchObject({ ok: false });
    vi.useRealTimers();
    await c.until('its late answer', () => c.state.model === 'claude-small-1');

    const cut = c.process.chat.set({ model: 'no-answer' });
    c.process.dispose();
    expect(await cut).toEqual({ ok: false, why: 'gone' });
    expect(await c.process.chat.set({ model: 'small' })).toEqual({ ok: false, why: 'gone' });
  });
});

describe('how hard it thinks', () => {
  it('what it is set to is known as it starts, with its model; changed while it runs; another word is refused here', async () => {
    const c = await ready();
    await c.until('its effort', () => c.state.effort !== null);
    expect(c.state).toMatchObject({ effort: 'high', model: 'claude-large-1' });
    expect(c.about?.models.map((m) => m.efforts)).toEqual([['low', 'medium', 'high', 'max'], undefined]);
    expect(await c.process.chat.set({ effort: 'max' })).toEqual({ ok: true });
    expect(c.state.effort).toBe('max');
    expect(await c.process.chat.set({ effort: 'more' })).toEqual({ ok: false, error: 'Claude Code has no such effort' });
    expect(sent().filter((l) => requestOf(l) === 'apply_flag_settings')).toHaveLength(1);
  });

  it('while it thinks how much, and nothing of it once it writes', async () => {
    const c = await ready();
    await c.say('think');
    const seen = c.frames.flatMap((f) => (f.type === 'state' ? [[f.state.live?.kind ?? null, f.state.thinkingTokens] as const] : []));
    for (const [kind, tokens] of seen) if (kind !== 'thinking') expect(tokens).toBeNull();
    expect(c.state.thinkingTokens).toBeNull();
    // Told with whatever comes next, at the latest 400 ms later.
    c.process['on']({ type: 'live', kind: 'thinking' });
    c.process['on']({ type: 'thinking', tokens: 50 });
    c.process['on']({ type: 'thinking', tokens: 100 });
    const from = c.frames.length;
    await c.until('how much', () => c.state.thinkingTokens === 100);
    expect(new Set(c.frames.slice(from).map((f) => f.type === 'state' && f.state.thinkingTokens))).toEqual(new Set([100]));
    // A count that comes once it has stopped thinking is of nothing that goes on.
    c.process['on']({ type: 'live-end' });
    c.process['on']({ type: 'thinking', tokens: 150 });
    expect(c.process['state'].thinkingTokens).toBeNull();
  });
});

describe('what it runs beside its words', () => {
  const running = (c: Chat) => c.state.tasks.filter((t) => t.is === 'running');

  it('a command in the background outlives its turn; what it printed; stopped by a click', async () => {
    const c = await ready();
    expect(await c.say('task')).toBe('It runs.');
    const [task] = c.state.tasks;
    expect(task).toMatchObject({
      kind: 'shell',
      name: 'Watch the files',
      background: true,
      is: 'running',
      toolId: expect.stringMatching(/^toolu_/),
    });
    expect(await c.say('hello')).toBe('You said: hello');
    expect(running(c)).toHaveLength(1);

    expect(await c.process.chat.ask({ ask: 'output', taskId: task.id })).toEqual({ ok: true, answer: { text: 'ready\n', cut: false } });
    expect(await c.process.chat.act({ do: 'stop-task', taskId: task.id })).toEqual({ ok: true });
    await c.until('its end', () => running(c).length === 0);
    expect(c.state.tasks).toMatchObject([{ id: task.id, is: 'stopped', endedAt: expect.any(String) }]);

    // Its own agent says yes to stopping one it doesn't know, so that is known here.
    expect(await c.process.chat.act({ do: 'stop-task', taskId: task.id })).toEqual({ ok: false, error: 'that has ended already' });
    expect(await c.process.chat.act({ do: 'stop-task', taskId: 'nobody' })).toMatchObject({ ok: false });
    expect(await c.process.chat.ask({ ask: 'output', taskId: 'nobody' })).toEqual({
      ok: false,
      error: 'nothing is known of that any more',
    });
    expect(sent().filter((l) => requestOf(l) === 'stop_task')).toHaveLength(1);
  });

  it.each([
    ['task ends', 'done'],
    ['task fails', 'failed'],
  ])('one that ends by itself says how (%s)', async (text, is) => {
    const c = await ready();
    await c.say('task');
    await c.say(text);
    await c.until('its end', () => running(c).length === 0);
    expect(c.state.tasks.map((t) => t.is)).toEqual([is]);
  });

  it('a subagent its turn waits for: what it does; put in the background, the turn goes on without it', async () => {
    const c = await ready();
    c.process.chat.send({ text: 'subagent' });
    await c.until('its last step', () => c.state.tasks[0]?.now === 'Reading 3.ts');
    const [task] = c.state.tasks;
    expect(task).toMatchObject({ kind: 'agent', agentType: 'Explore', background: false, is: 'running', tokens: 3000, toolUses: 3 });
    expect(await c.process.chat.act({ do: 'background', toolId: task.toolId! })).toEqual({ ok: true });
    await c.idle();
    expect(c.text).toBe('The subagent: goes on');
    expect(running(c)).toMatchObject([{ id: task.id, background: true }]);
    expect(await c.process.chat.act({ do: 'background', toolId: task.toolId! })).toMatchObject({
      ok: false,
      error: expect.stringContaining('background'),
    });
  });

  it('Stop ends the turn alone: what runs in the background goes on', async () => {
    const c = await ready();
    await c.say('task');
    c.process.chat.send({ text: 'slow' });
    await c.writing();
    c.process.chat.interrupt();
    await c.idle();
    expect(running(c)).toHaveLength(1);
  });

  it('stopped with its turn, though nothing says so of the subagent', async () => {
    const c = await ready();
    c.process.chat.send({ text: 'subagent' });
    await c.until('a subagent', () => running(c).length === 1);
    c.process.chat.interrupt();
    await c.idle();
    expect(c.state.tasks).toMatchObject([{ is: 'stopped', endedAt: expect.any(String) }]);
  });

  it('all of it ends with its agent', async () => {
    const c = await ready();
    await c.say('task');
    c.process.dispose();
    await c.ended();
    expect(c.state.tasks).toMatchObject([{ is: 'stopped' }]);
    expect(await c.process.chat.act({ do: 'stop-task', taskId: c.state.tasks[0].id })).toEqual({ ok: false, why: 'gone' });
    expect(await c.process.chat.ask({ ask: 'usage' })).toEqual({ ok: false, why: 'gone' });
  });
});

describe('what else its state says', () => {
  it('since when its turn runs, and how long the last one took', async () => {
    const c = await ready();
    expect(c.state).toMatchObject({ turnSince: null, lastTurnMs: null });
    c.process.chat.send({ text: 'slow' });
    await c.writing();
    expect(Math.abs(Date.now() - Date.parse(c.state.turnSince!))).toBeLessThan(10_000);
    const { turnSince } = c.state;
    c.process.chat.interrupt();
    await c.idle();
    expect(c.state.turnSince).toBeNull();
    expect(c.state.lastTurnMs).toBeGreaterThan(0);
    expect(
      c.frames.flatMap((f) => (f.type === 'state' && f.state.turnSince ? [f.state.turnSince] : [])).every((t) => t === turnSince),
    ).toBe(true);
  });

  it('how full its context is: as it starts, after each turn, and once it compacted', async () => {
    const c = await ready();
    await c.until('its context', () => c.state.context !== null);
    expect(c.state.context).toEqual({ used: 0, window: 200_000 });
    await c.say('hello');
    await c.until('one turn more', () => c.state.context!.used === 1000);
    await c.say('hello');
    await c.until('two', () => c.state.context!.used === 2000);
    const from = c.frames.length;
    const before = asked('get_context_usage');
    await c.say('compact');
    await c.until('compacted', () => c.state.context!.used === 0);
    // Once it compacted, not only as its turn ends: that one can go on for long.
    await vi.waitFor(() => expect(asked('get_context_usage')).toBe(before + 2));
    const doing = c.frames.slice(from).flatMap((f) => (f.type === 'state' ? [f.state.doing?.is ?? null] : []));
    expect(doing.filter((d, i) => d !== doing[i - 1])).toEqual([null, 'compacting', null]);
  });

  it('that its API refused it for now, until it goes on', async () => {
    const c = await ready();
    const from = c.frames.length;
    expect(await c.say('retry')).toBe('You said: retry');
    const doing = c.frames.slice(from).flatMap((f) => (f.type === 'state' && f.state.doing ? [f.state.doing] : []));
    expect(doing[0]).toMatchObject({ is: 'retrying', attempt: 1, of: 10, why: "Claude's API is busy" });
    expect(doing[0].is === 'retrying' && Math.abs(Date.now() - Date.parse(doing[0].until))).toBeLessThan(10_000);
    expect(c.state.doing).toBeNull();
  });

  it('…which is as soon as it answers, whatever with: a long call says nothing else while it is written', async () => {
    const c = await ready();
    c.process.chat.send({ text: 'slow' });
    await c.writing();
    const says = (line: object) => c.process['readLine'](JSON.stringify({ parent_tool_use_id: null, ...line }));
    const refused = { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 50, error: 'overloaded' };
    const begins = { type: 'stream_event', event: { type: 'message_start', message: { content: [] } } };
    // The second as where it isn't written piece by piece.
    for (const answer of [begins, { type: 'assistant', message: { content: [] } }]) {
      says(refused);
      expect(c.state).toMatchObject({ work: 'working', doing: { is: 'retrying' } });
      says({ ...begins, parent_tool_use_id: 'toolu_9' }); // a subagent's
      expect(c.state.doing).not.toBeNull();
      says(answer);
      expect(c.state).toMatchObject({ work: 'working', doing: null });
    }
    says({ type: 'system', subtype: 'status', status: 'compacting' });
    says(begins);
    expect(c.state.doing).toEqual({ is: 'compacting' });
  });

  it('nothing of what it was doing is left once its turn is stopped', async () => {
    const c = await ready();
    c.process.chat.send({ text: 'compact' });
    await c.until('compacting', () => c.state.doing?.is === 'compacting');
    c.process.chat.interrupt();
    await c.idle();
    expect(c.state.doing).toBeNull();
  });

  it("the plan's limits, kept as a reading of the account it runs on too", async () => {
    fs.rmSync(usageDir(), { recursive: true, force: true });
    const c = await ready();
    await c.say('limits');
    const five = { window: 'five_hour', used: 0.42, resetsAt: '2026-12-24T15:00:00.000Z' };
    expect(c.state.limits).toEqual([five]);
    expect(readReadings('claude')).toMatchObject([{ account: 'default', windows: [{ id: 'five_hour', usedPercent: 42 }] }]);
    // Asked for, the other one is known too; whose plan it is goes nowhere.
    const r = await c.process.chat.ask({ ask: 'usage' });
    expect(r).toMatchObject({ ok: true, answer: { costUsd: 0.01, models: [{ name: 'claude-large-1', input: 1, output: 2 }] } });
    expect(c.state.limits).toEqual([five, { window: 'seven_day', used: 0.12, resetsAt: '2026-12-31T00:00:00.000Z' }]);
    expect(JSON.stringify([r, c.frames])).not.toContain('hush');
  });
});

describe('what a page asks it', () => {
  it('each answered with only what is named, while it works too', async () => {
    const c = await ready();
    c.process.chat.send({ text: 'slow' });
    await c.writing();
    const { ask } = c.process.chat;
    const answers = [
      await ask({ ask: 'context' }),
      await ask({ ask: 'files', query: 'src/b' }),
      await ask({ ask: 'mcp' }),
      await ask({ ask: 'rules' }),
    ];
    expect(answers).toEqual([
      { ok: true, answer: { used: 1000, window: 200_000, parts: [{ name: 'Messages', tokens: 1000, kind: 'used' }] } },
      { ok: true, answer: { files: ['src/b/'] } },
      { ok: true, answer: { servers: [{ name: 'tiny', is: 'connected' }] } },
      {
        ok: true,
        answer: { rules: [{ rule: 'Read(./secrets/**)', does: 'deny', where: 'this project, for everyone (.claude/settings.json)' }] },
      },
    ]);
    expect(JSON.stringify([answers, c.frames])).not.toContain('hush');
    expect(c.state.work).toBe('working');
  });

  it('an MCP server switched off, and on; one it doesn’t have; one that never answers', async () => {
    const c = await ready();
    const { act, ask } = c.process.chat;
    expect(await act({ do: 'mcp-toggle', server: 'tiny', on: false })).toEqual({ ok: true });
    expect(await ask({ ask: 'mcp' })).toMatchObject({ answer: { servers: [{ is: 'disabled' }] } });
    expect(await act({ do: 'mcp-reconnect', server: 'tiny' })).toEqual({ ok: true });
    expect(await act({ do: 'mcp-reconnect', server: 'other' })).toEqual({ ok: false, error: 'Server not found: other' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const late = act({ do: 'mcp-reconnect', server: 'slow' });
    vi.advanceTimersByTime(25_000);
    expect(await late).toEqual({ ok: false, error: "Claude Code didn't answer within 25 s" });
  });

  it('what going back to before a message would change, named from its folder; done only while it does nothing', async () => {
    const c = await ready();
    const id = randomUUID();
    c.process.chat.send({ text: 'hello', id });
    await c.done(id);
    const files = ['a.txt', path.join('src', 'b.ts'), path.resolve(cwd, '/elsewhere.txt')];
    expect(await c.process.chat.ask({ ask: 'rewind', messageId: id })).toEqual({
      ok: true,
      answer: { can: true, files, added: 3, removed: 1, stay: 1 },
    });
    expect(await c.process.chat.act({ do: 'rewind', messageId: id })).toEqual({
      ok: true,
      but: expect.stringMatching(/^2 files were left as they are/),
    });
    const rewinds = sent().filter((l) => requestOf(l) === 'rewind_files');
    expect(rewinds.map((l) => (l.request as { dry_run: boolean }).dry_run)).toEqual([true, false]);

    c.process.chat.send({ text: 'slow' });
    expect(await c.process.chat.act({ do: 'rewind', messageId: id })).toMatchObject({
      ok: false,
      error: expect.stringContaining('stop it first'),
    });
    await c.writing();
    expect(await c.process.chat.act({ do: 'rewind', messageId: id })).toMatchObject({ ok: false });
  });

  it('…nor beside a subagent that runs on after Stop, which would write the same files again; a command there is not in its way', async () => {
    const c = await ready();
    const id = randomUUID();
    c.process.chat.send({ text: 'subagent', id });
    await c.until('its last step', () => c.state.tasks[0]?.now === 'Reading 3.ts');
    const [{ id: taskId, toolId }] = c.state.tasks;
    await c.process.chat.act({ do: 'background', toolId: toolId! });
    c.process.chat.interrupt();
    await c.done(id);
    expect(c.state).toMatchObject({ work: 'idle', tasks: [{ background: true, is: 'running' }] });
    expect(await c.process.chat.act({ do: 'rewind', messageId: id })).toEqual({
      ok: false,
      error: '“Look around” still runs in the background: stop it first, then put the files back',
    });
    expect(sent().some((l) => requestOf(l) === 'rewind_files')).toBe(false);

    await c.process.chat.act({ do: 'stop-task', taskId });
    await c.say('task');
    expect(c.state.tasks.filter((t) => t.is === 'running')).toMatchObject([{ kind: 'shell' }]);
    expect(await c.process.chat.act({ do: 'rewind', messageId: id })).toMatchObject({ ok: true });
  });
});

describe('a message taken back', () => {
  it('one that waits is gone from what it was sent, its picture kept; one it took, or never had, is too late', async () => {
    const c = await ready();
    const [first, second] = [randomUUID(), randomUUID()];
    const picture = pastedImagePath((savePastedImage(PNG) as { id: string }).id)!;
    c.process.chat.send({ text: 'slow', id: first });
    await c.writing();
    c.process.chat.send({ text: 'and then this', id: second, images: [picture] });
    expect(c.state).toMatchObject({ queued: 1, sent: [{ id: first }, { id: second, is: 'waits' }] });

    expect(await c.process.chat.act({ do: 'take-back', messageId: second })).toEqual({ ok: true });
    expect(c.state).toMatchObject({ queued: 0, sent: [{ id: first, is: 'taken' }] });
    expect(c.state.sent).toHaveLength(1);
    expect(c.toldOf(second)).toEqual(['waits']); // never lost: that would say it has to be sent again
    expect(fs.existsSync(picture)).toBe(true);
    for (const messageId of [first, second, randomUUID()])
      expect(await c.process.chat.act({ do: 'take-back', messageId })).toEqual({
        ok: false,
        error: 'too late to take it back: it was read already',
      });

    c.process.chat.interrupt();
    await c.idle(); // at once: no turn is due for it
    expect(c.text).not.toContain('and then this');
  });

  it('one it was just reading stays: its own word counts', async () => {
    const c = await ready();
    const id = randomUUID();
    c.process.chat.send({ text: 'lose this', id }); // held, and not in its queue
    expect(await c.process.chat.act({ do: 'take-back', messageId: id })).toMatchObject({
      ok: false,
      error: expect.stringContaining('too late'),
    });
    expect(c.is(id)).toBe('waits');
    c.process['on']({ type: 'sent', id, is: 'lost' });
    expect(c.is(id)).toBe('lost'); // and is said as any other
  });
});

describe('its end', () => {
  it('by itself: why, in the last words of its error output, once what it wrote is read and told', async () => {
    const c = await ready();
    const order: string[] = [];
    c.process.chat.follow((f) => f.type === 'state' && f.state.work === 'ended' && order.push('told'));
    const onExit = c.process.onExit!;
    c.process.onExit = (code) => {
      order.push('exit');
      onExit(code);
    };
    c.process.chat.send({ text: 'die' });
    await c.ended();
    expect(c.text).toBe('Last words');
    expect(c.state).toMatchObject({ work: 'ended', reason: 'fake-claude: out of memory\n  at the worst moment', live: null, queued: 0 });
    expect(order).toEqual(['told', 'exit']);
    expect(c.exits).toEqual([3]);
    expect(c.process.exited).toBe(true);

    // Nothing reaches it any more, and one that looks now is told so.
    expect(c.process.chat.send({ text: 'hello?' })).toEqual({ ok: false, why: 'gone' });
    expect(c.process.chat.answer({ askId: 'x', answer: 'allow' })).toEqual({ ok: false, why: 'gone' });
    expect(c.process.chat.interrupt()).toBe(false);
    const late: ChatFrame[] = [];
    c.process.chat.follow((f) => late.push(f));
    expect(late[0]).toEqual({ type: 'state', state: c.state });
    c.process.dispose();
    expect(c.exits).toEqual([3]);
  });

  it('one that couldn’t be killed is in the debug log', async () => {
    const c = await ready();
    kill.fails = true;
    c.process.dispose('now');
    expect(debugLog()).toContain(`its process ${c.process.pty.pid} couldn't be ended`);
  });

  it('…and so is one that had its time to end by itself, also when Windows can’t even start taskkill: that never ends the host', async () => {
    const outlives = async () => {
      const c = await ready();
      await c.say('stay');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      c.process.dispose();
      vi.advanceTimersByTime(2000);
      vi.useRealTimers();
      return c.process.pty.pid;
    };
    kill.fails = true;
    const pid = await outlives();
    await vi.waitFor(() => expect(debugLog()).toContain(`its process ${pid} couldn't be ended`));
    kill.refused = true;
    await outlives();
    await vi.waitFor(() => expect(debugLog()).toMatch(/stop Claude Code: spawn EPERM/));
  });

  it('what waits and what is taken is lost with it, said in the last state; what was done stays so', async () => {
    const c = await ready();
    const [done, taken, waits] = [randomUUID(), randomUUID(), randomUUID()];
    c.process.chat.send({ text: 'hello', id: done });
    await c.done(done);
    c.process.chat.send({ text: 'slow', id: taken });
    await c.writing();
    c.process.chat.send({ text: 'and then this', id: waits });
    killTree(c.process.pty.pid);
    await c.ended();
    expect(c.state).toMatchObject({
      work: 'ended',
      queued: 0,
      sent: [
        { id: done, is: 'done' },
        { id: taken, is: 'lost' },
        { id: waits, is: 'lost' },
      ],
    });
    expect([c.toldOf(taken), c.toldOf(waits)]).toEqual([
      ['waits', 'taken', 'lost'],
      ['waits', 'lost'],
    ]);
  });

  it('the picture of a message it never took is still there, to be sent again with it; that of one it took is not', async () => {
    const c = await ready();
    const [taken, waits] = [1, 2].map(() => pastedImagePath((savePastedImage(PNG) as { id: string }).id)!);
    c.process.chat.send({ text: 'slow', images: [taken] });
    await c.writing();
    c.process.chat.send({ text: 'look', images: [waits] });
    killTree(c.process.pty.pid);
    await c.ended();
    expect(c.state.sent.map((m) => m.is)).toEqual(['lost', 'lost']);
    expect([taken, waits].map((f) => fs.existsSync(f))).toEqual([false, true]);

    const next = await ready();
    next.process.chat.send({ text: 'look', images: [waits] });
    await next.idle();
    expect(next.text).toBe('You said: look (pictures: 1)');
    expect(fs.existsSync(waits)).toBe(false);
  });

  it('by itself, with nothing said: its exit code', async () => {
    const c = await ready();
    c.process.chat.send({ text: 'die 7 quietly' });
    await c.ended();
    expect(c.state.reason).toBe('Claude Code ended with exit code 7');
  });

  it('stopped: at once, its turn interrupted first, and with no reason', async () => {
    const c = await ready();
    c.process.chat.send({ text: 'slow' });
    await c.writing();
    c.process.dispose();
    c.process.dispose();
    expect(c.process.chat.send({ text: 'hello?' })).toEqual({ ok: false, why: 'gone' });
    await c.ended();
    expect(c.exits).toEqual([0]); // by itself: a killed one has another code
    expect(c.state).toMatchObject({ work: 'ended', live: null });
    expect(c.state).not.toHaveProperty('reason');
    expect(sent().filter((l) => (l.request as { subtype?: string })?.subtype === 'interrupt')).toHaveLength(1);
  });

  it('stopped while it starts with a message: the turn of that message is interrupted first too', async () => {
    const c = new Chat({ initialPrompt: 'slow' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // not killed, however long it takes to start here
    c.process.dispose();
    await c.ended();
    vi.useRealTimers();
    expect(c.exits).toEqual([0]);
    expect(sent().map((l) => (l.request as { subtype?: string })?.subtype ?? l.type)).toEqual(['initialize', 'user', 'interrupt']);
  });

  it('stopped while it asks: the ask is gone with it', async () => {
    const c = await ready();
    c.process.chat.send({ text: 'ask' });
    await c.asked();
    c.process.dispose();
    await c.ended();
    expect(c.exits).toEqual([0]);
    expect(c.state.asks).toEqual([]);
  });

  it('one that ignores the end of its input is killed after 1.5 s', async () => {
    const c = await ready();
    await c.say('stay');
    const from = performance.now();
    c.process.dispose();
    await c.ended();
    expect(performance.now() - from).toBeGreaterThan(1400);
    expect(c.exits).not.toEqual([0]);
    expect(c.state).not.toHaveProperty('reason');
    expect(isAlive(c.process.pty.pid)).toBe(false);
  });

  it('…and so well before the registry gives up on it at 3 s, which would end its session', async () => {
    const c = await ready();
    await c.say('stay');
    // By the clock it is told, not by how busy the machine is: the kill itself takes a moment too.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    c.process.dispose();
    vi.advanceTimersByTime(2000);
    vi.useRealTimers();
    await c.ended();
    expect(isAlive(c.process.pty.pid)).toBe(false);
  });

  it("dispose('now'): killed before the host is gone, also one that was already told to end", async () => {
    const c = await ready();
    await c.say('stay');
    vi.useFakeTimers({ toFake: ['setTimeout'] }); // a host that stops: none of its timers comes any more
    c.process.dispose();
    c.process.dispose('now');
    vi.useRealTimers();
    // Windows: gone as it returns. Elsewhere the signal is on its way.
    if (process.platform === 'win32') expect(isAlive(c.process.pty.pid)).toBe(false);
    await c.ended();
    expect(isAlive(c.process.pty.pid)).toBe(false);
  });

  it('a message written just as it died takes nothing down with it', async () => {
    const c = await ready();
    killTree(c.process.pty.pid);
    // Its exit isn't known yet: this goes into a closed pipe, and an EPIPE nobody listens to would end this very run.
    expect(c.process.chat.send({ text: 'x'.repeat(100_000) })).toEqual({ ok: true });
    await c.ended();
    expect(c.state).toMatchObject({ work: 'ended', reason: expect.stringMatching(/^Claude Code (ended with exit code|was ended)/) });
  });

  it('one that takes no more input but runs on is ended: it would never hear anything again', async () => {
    const c = await ready();
    await c.say('stay');
    // A process can't be made to do this on Windows, where its end of the pipe stays open while it lives.
    c.process['child'].stdin!.destroy(new Error('write EPIPE'));
    expect(c.process.chat.send({ text: 'hello?' })).toEqual({ ok: false, why: 'gone' });
    await c.ended();
    expect(c.state).toMatchObject({ work: 'ended', reason: expect.stringMatching(/^Claude Code (ended with exit code|was ended)/) });
  });

  it("something it started still holds its output: its end doesn't wait for that", async () => {
    const c = await ready();
    c.process.chat.send({ text: 'leave a child' });
    await c.ended();
    const [, child] = fs.readFileSync(pids, 'utf-8').split('\n').map(Number);
    expect(isAlive(child)).toBe(true);
    expect(c.exits).toEqual([0]);
  });
});

describe('as an entry of the registry', () => {
  it('a text typed into it is a message; keys, a size and a screen are nothing to it', async () => {
    const c = await ready();
    const p: PtyLike = c.process;
    p.write('x');
    p.input?.('x');
    p.resize(80, 24);
    p.setOutputHandler(() => expect.unreachable());
    expect(p.serialize?.()).toBe('');
    const typed = await p.typeIn!('a note');
    expect(typed).toMatchObject({ typed: true });
    if (typed.typed) expect(await typed.done).toBe(true);
    await c.idle();
    expect(c.text).toBe('You said: a note');
    expect(sent()).toHaveLength(2);
    p.dispose();
    expect(await p.typeIn!('another')).toEqual({ typed: false, why: 'gone' });
  });

  it('a text typed into it while a turn runs, or is about to, is refused: that turn takes the notes, and its line would come with none', async () => {
    const c = await ready();
    const p: PtyLike = c.process;
    const refused = { typed: false, why: 'dirigent' };
    expect(await p.typeIn!('slow')).toMatchObject({ typed: true });
    expect(await p.typeIn!('a second note')).toEqual(refused); // its turn hasn't started
    await c.writing();
    expect(await p.typeIn!('a third')).toEqual(refused);
    c.process.chat.interrupt();
    await c.idle();
    expect(c.state.sent).toHaveLength(1);
    expect(await p.typeIn!('a fourth')).toMatchObject({ typed: true });
    await c.idle();
    expect(c.text).toBe('You said: a fourth');

    c.process.chat.send({ text: 'slow' });
    p.dispose();
    expect(await p.typeIn!('another')).toEqual({ typed: false, why: 'gone' }); // whatever it was in the middle of
  });

  it('says when something happened: each message sent, each line read; nothing while it is idle', async () => {
    const c = await ready();
    let times = 0;
    c.process.onActivity = () => times++;
    c.process.chat.send({ text: 'slow' });
    expect(times).toBe(1);
    await c.writing();
    expect(times).toBeGreaterThan(3);
    c.process.chat.interrupt();
    await c.idle();
    const quiet = () => new Promise((r) => setTimeout(r, 100));
    await quiet(); // a last line follows the turn's end: what became of the message
    const after = times;
    await quiet();
    expect(times).toBe(after);
  });
});

describe('in a real PTY host, over HTTP and a WebSocket', () => {
  const page = 'http://127.0.0.1:54989';
  const hosts: PtyHostHandle[] = [];
  /** The conversation the session is in, as the host records it: the stand-in runs no hooks. */
  let conversationNow: string | null;
  beforeEach(() => void (conversationNow = null));
  afterEach(() => runAll(hosts.splice(0).map((h) => () => h.stop())));

  /** A host on the test's restore list: each one starts what the one before it left there. */
  async function startHost(): Promise<{ host: PtyHostHandle; client: PtyHostClient }> {
    const registry = new PtyRegistry({
      sessionsPath: path.join(path.dirname(cwd), 'sessions.json'),
      keepEnvNames: () => ['PATH', 'FAKE_CLAUDE_PIDS', 'FAKE_CLAUDE_LOG'],
      conversationOf: () => (conversationNow ? { id: conversationNow, chat: true } : undefined),
      recordConversation: (_id, now) => void (conversationNow = now),
    });
    const host = await startPtyHost({ registry, writeInfo: false });
    hosts.push(host);
    return { host, client: new PtyHostClient(host.info) };
  }

  /** A page, or work itself, following the session over the host's WebSocket. */
  class Remote extends Follower {
    closed: number | null = null;
    constructor(url: string, origin?: string) {
      super();
      const ws = new WebSocket(url, origin ? { headers: { Origin: origin } } : {});
      ws.on('message', (data) => this.take(JSON.parse((data as Buffer).toString()) as ChatFrame));
      ws.on('close', (code) => {
        this.closed = code;
        this.look();
      });
    }
    /** What was started is told: only then has it a state to look at. */
    told = () => this.until('its first state', () => this.frames.length > 0);
    /** The turn a message starts, to its end. */
    async turn(send: () => Promise<unknown>): Promise<string> {
      this.text = '';
      const from = this.frames.length;
      expect(await send()).toEqual({ ok: true });
      // An answer to one of Dirigent's own questions may still come first, while it is idle.
      await this.until('a turn', () => /^(idle,)?working,idle$/.test(this.works(from).join()));
      await this.quiet();
      return this.text;
    }
  }

  const spec = () => ({ cwd, tool: getAiTool({}), form: 'chat' as const, env: env({ LANG: '', LC_ALL: '', LC_CTYPE: '' }) });
  const alive = () => fs.readFileSync(pids, 'utf-8').split('\n').filter(Boolean).map(Number).filter(isAlive);

  it('messages, asks, a restart in place and a kill, with a page following by its ticket all along', { timeout: 90_000 }, async () => {
    const { host, client } = await startHost();
    const info = await client.spawn('c', spec());
    expect(info).toMatchObject({ id: 'c', form: 'chat', exited: false });
    expect((await client.spawn('c', spec())).pid).toBe(info.pid); // one per session
    const url = (await client.chatTicketUrl('c', page))!;
    const p = new Remote(url, page);
    await p.told();
    await p.idle();
    expect(alive()).toEqual([info.pid]);

    const id = randomUUID();
    const from = p.frames.length;
    expect(await p.turn(() => client.message('c', { text: 'one two three four five six seven eight', id }))).toBe(
      'You said: one two three four five six seven eight',
    );
    expect(p.frames.slice(from).filter((f) => f.type === 'text').length).toBeGreaterThan(1); // as it is written
    expect(p.frames.slice(from).filter((f) => f.type === 'entry')).toHaveLength(2);
    expect(conversationNow).toBe(p.state.conversation);
    expect(conversation(conversationNow)[0]).toMatchObject({ type: 'user', uuid: id });
    // The encoding a terminal's agent gets, for what it starts (Windows has none).
    const locale = { win32: 'none', darwin: 'UTF-8' }[process.platform as string] ?? 'C.UTF-8';
    expect(await p.turn(() => client.message('c', { text: 'locale' }))).toBe(locale);

    // One ask answered by its id, as the page does; the next by its words, as the Inbox and `dirigent answer` do.
    expect(await client.message('c', { text: 'two asks' })).toEqual({ ok: true });
    await p.asked();
    const first = p.state.asks[0];
    expect(await client.answerChat('c', { askId: first.id, answer: 'allow' })).toEqual({ ok: true });
    await p.until('the second ask', () => p.state.asks.some((a) => a.id !== first.id));
    const { request } = p.state.asks[0];
    expect(await client.answer('c', { keys: ['1'], request: request!, decision: 'allow' })).toEqual({ answered: true });
    await p.quiet();
    expect(p.text).toBe('Wrote a.txt. Wrote b.txt.');

    const before = p.frames.length;
    expect(await client.restart('c')).toBe('restarted');
    await p.until('the next one', () => /^(idle,)?ended,starting,idle$/.test(p.works(before).join()));
    expect(p.closed).toBeNull();
    const now = await client.get('c');
    expect(now).toMatchObject({ form: 'chat', exited: false });
    expect(now!.pid).not.toBe(info.pid);
    expect(await p.turn(() => client.message('c', { text: 'still there?' }))).toBe('You said: still there?');
    expect(p.state.conversation).toBe(conversationNow);
    expect(logged().flatMap((l) => (l.argv ? [l.argv.includes('--resume')] : []))).toEqual([false, true]);
    expect(JSON.stringify(logged().flatMap((l) => l.argv ?? []))).not.toMatch(/still there|two three/);

    expect(await p.turn(() => client.message('c', { text: 'start a child' }))).toBe('Started one.');
    expect(alive()).toHaveLength(2);
    // Without the client's limit: what its agent started is looked for first, which takes Windows seconds.
    const headers = { 'x-work-token': host.info.token };
    expect((await fetch(`http://127.0.0.1:${host.info.port}/ptys/c`, { method: 'DELETE', headers })).ok).toBe(true);
    await p.until('the end of the connection', () => p.closed !== null);
    expect(p.closed).toBe(1000);
    expect(p.state).toMatchObject({ work: 'ended' });
    expect(p.state).not.toHaveProperty('reason'); // stopped, not failed
    expect(await client.list()).toEqual([]);
    expect(alive()).toEqual([]);
    expect(JSON.stringify(p.frames)).not.toMatch(new RegExp(`${host.info.token}|example\\.com|Example Ltd`));
  });

  it('a host that stops in the middle of a turn leaves nothing running; the next one starts it again in Chat, on the same conversation', async () => {
    const first = await startHost();
    await first.client.spawn('c', { ...spec(), initialPrompt: 'slow' });
    const p = new Remote(first.client.chatUrl('c'));
    await p.told();
    await p.writing();
    expect(conversationNow).toBe(p.state.conversation);
    await first.host.stop();
    await vi.waitFor(() => expect(alive()).toEqual([]), 5000);
    expect(p.works().at(-1)).toBe('working'); // cut, not told that it ended: it follows the next host

    const second = await startHost();
    expect(await second.client.get('c')).toMatchObject({ form: 'chat', restored: true, exited: false });
    const q = new Remote(second.client.chatUrl('c'));
    await q.told();
    await q.idle(); // its first message isn't said again
    expect(await q.turn(() => second.client.message('c', { text: 'go on' }))).toBe('You said: go on');
    expect(q.state.conversation).toBe(conversationNow);
  });
});
