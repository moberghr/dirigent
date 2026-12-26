import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let configDir: string;
vi.mock('../../../src/core/platform/config.js', () => ({ getConfigDir: () => configDir }));
// The logger finds the folder through config-dir.js (not config.js, which reports through the logger).
vi.mock('../../../src/core/platform/config-dir.js', () => ({ getConfigDir: () => configDir }));

import {
  findHost,
  probeHostDetailed,
  PtyHostBusyError,
  PtyHostVersionError,
  PtyHostClient,
} from '../../../src/core/pty/pty-host-client.js';
import { PROTOCOL_VERSION } from '../../../src/core/pty/pty-host-protocol.js';

let server: http.Server | null = null;

/** A stand-in host answering /health with the given protocol version. */
async function fakeHost(version: number, token = 'tok'): Promise<number> {
  server = http.createServer((req, res) => {
    if (req.headers['x-work-token'] !== token) {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version, pid: 1 }));
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  return (server.address() as { port: number }).port;
}
const writeInfo = (info: object) => fs.writeFileSync(path.join(configDir, 'pty-host.json'), JSON.stringify(info));
const readInfo = () => JSON.parse(fs.readFileSync(path.join(configDir, 'pty-host.json'), 'utf-8'));

beforeEach(() => {
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-client-'));
});
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = null;
  fs.rmSync(configDir, { recursive: true, force: true });
});

describe('findHost', () => {
  it('is null without a discovery file, or with a corrupt one', async () => {
    expect(await findHost()).toBeNull();
    fs.writeFileSync(path.join(configDir, 'pty-host.json'), '{not json');
    expect(await findHost()).toBeNull();
  });

  it('is null when the discovery file is stale (nothing listening)', async () => {
    const port = await fakeHost(PROTOCOL_VERSION);
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
    writeInfo({ pid: 1, port, token: 'tok', version: PROTOCOL_VERSION });
    expect(await findHost()).toBeNull();
  });

  it('a host whose connections are reset (hung, its backlog full) is busy while its process lives — never gone, or a second host starts (reported)', async () => {
    server = http.createServer((req) => req.socket.destroy());
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    writeInfo({ pid: process.pid, port, token: 'tok', version: PROTOCOL_VERSION });
    expect(await probeHostDetailed(readInfo(), 800)).toEqual({ kind: 'timeout' });
    await expect(findHost([200, 200])).rejects.toBeInstanceOf(PtyHostBusyError);
    // Its process gone (a crash left the file, something else resets on that port): no host.
    writeInfo({ pid: 2 ** 22 + 7, port, token: 'tok', version: PROTOCOL_VERSION });
    expect(await findHost([200, 200])).toBeNull();
  });

  it('is null when the token is wrong (another process owns the port)', async () => {
    const port = await fakeHost(PROTOCOL_VERSION, 'other');
    writeInfo({ pid: 1, port, token: 'tok', version: PROTOCOL_VERSION });
    expect(await findHost()).toBeNull();
  });

  it('returns the live host', async () => {
    const port = await fakeHost(PROTOCOL_VERSION);
    writeInfo({ pid: 1, port, token: 'tok', version: PROTOCOL_VERSION });
    expect(await findHost()).toMatchObject({ port, token: 'tok' });
  });

  it('refuses a host from an older build and says how to fix it', async () => {
    const port = await fakeHost(PROTOCOL_VERSION - 1);
    writeInfo({ pid: 1, port, token: 'tok', version: PROTOCOL_VERSION - 1 });
    const err = await findHost().catch((e) => e);
    expect(err).toBeInstanceOf(PtyHostVersionError);
    expect(String(err.message)).toContain('dirigent pty-host --restart');
  });
});

describe('PtyHostClient', () => {
  it('puts the token on the attach URL and encodes the session id', () => {
    const c = new PtyHostClient({ pid: 1, port: 5, token: 'abc', version: PROTOCOL_VERSION });
    expect(c.attachUrl('a/b')).toBe('ws://127.0.0.1:5/ptys/a%2Fb/attach?token=abc');
  });

  it('kill outlasts the host: listing processes may take it 20 s, and the agent then has 3 s to end', async () => {
    const port = await fakeHost(PROTOCOL_VERSION);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      await new PtyHostClient({ pid: 1, port, token: 'tok', version: PROTOCOL_VERSION }).kill('s');
      expect(timeout.mock.lastCall?.[0]).toBeGreaterThan(23_000);
    } finally {
      timeout.mockRestore();
    }
  });
});

describe('PtyHostClient.restart', () => {
  /** A host whose restart answers `reply` and records the body it was sent. */
  async function restartHost(status: number, reply: object): Promise<{ client: PtyHostClient; bodies: string[] }> {
    const bodies: string[] = [];
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        bodies.push(body);
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    return { client: new PtyHostClient({ pid: 1, port, token: 'tok', version: PROTOCOL_VERSION }), bodies };
  }

  it('sends the agent environment, and takes a host that echoed it as restarted', async () => {
    const { client, bodies } = await restartHost(200, { id: 's', agentEnvApplied: true });
    expect(await client.restart('s', { agentEnv: { CLAUDE_CONFIG_DIR: '/acc/work' } })).toBe('restarted');
    expect(JSON.parse(bodies[0])).toEqual({ agentEnv: { CLAUDE_CONFIG_DIR: '/acc/work' } });
  });

  it('a host that restarted without taking the environment (one from before) is unsupported: the caller starts it fresh', async () => {
    const { client } = await restartHost(200, { id: 's' });
    expect(await client.restart('s', { agentEnv: { CLAUDE_CONFIG_DIR: null } })).toBe('unsupported');
  });

  it('without an environment it is the plain restart: no body, the host’s answer is enough', async () => {
    const { client, bodies } = await restartHost(200, { id: 's' });
    expect(await client.restart('s')).toBe('restarted');
    expect(bodies[0]).toBe('');
  });
});

describe('PtyHostClient.halt / resume', () => {
  async function host(status: number, reply: object = {}): Promise<{ client: PtyHostClient; seen: string[] }> {
    const seen: string[] = [];
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        seen.push(`${req.method} ${req.url} ${body}`);
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    return { client: new PtyHostClient({ pid: 1, port, token: 'tok', version: PROTOCOL_VERSION }), seen };
  }
  const closeServer = () => new Promise<void>((r) => server!.close(() => r()));

  it('halt: 200 is halted, 409 not running, 404 (a host from before) unsupported, so the caller stops it the old way', async () => {
    const ok = await host(200);
    expect(await ok.client.halt('s')).toBe('halted');
    expect(ok.seen[0]).toContain('POST /ptys/s/halt');
    await closeServer();
    expect(await (await host(409)).client.halt('s')).toBe('not-running');
    await closeServer();
    expect(await (await host(404, { error: 'not found' })).client.halt('s')).toBe('unsupported');
  });

  it('halt: a refusal with a reason throws it', async () => {
    const { client } = await host(500, { error: 'its agent is already being restarted or halted' });
    await expect(client.halt('s')).rejects.toThrow(/already/);
  });

  it('features: what /health answers, asked once per host; [] for a host from before; null (asked again) when it fails', async () => {
    const ok = await host(200, { version: PROTOCOL_VERSION, pid: 1, features: ['agentEnv', 'halt', 7] });
    expect(await ok.client.features()).toEqual(['agentEnv', 'halt']);
    expect(await ok.client.features()).toEqual(['agentEnv', 'halt']);
    expect(ok.seen.filter((l) => l.startsWith('GET /health'))).toHaveLength(1);
    await closeServer();
    expect(await (await host(200, { version: PROTOCOL_VERSION, pid: 1 })).client.features()).toEqual([]);
    await closeServer();
    const bad = await host(500);
    expect(await bad.client.features()).toBeNull();
    expect(await bad.client.features()).toBeNull();
    expect(bad.seen).toHaveLength(2);
  });

  it('resume sends the environment; 409 is not halted', async () => {
    const ok = await host(200);
    expect(await ok.client.resume('s', { agentEnv: { CLAUDE_CONFIG_DIR: '/acc/work' } })).toBe('resumed');
    expect(ok.seen[0]).toContain('POST /ptys/s/resume {"agentEnv":{"CLAUDE_CONFIG_DIR":"/acc/work"}}');
    await closeServer();
    expect(await (await host(409)).client.resume('s')).toBe('not-halted');
  });
});

describe('PtyHostClient for a session in Chat', () => {
  /** A host whose `/health` names `features` and that answers everything else with `status` and `reply`. */
  async function host(features: string[], status = 200, reply: unknown = { ok: true }) {
    const seen: string[] = [];
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const health = req.url === '/health';
        if (!health) seen.push(`${req.method} ${req.url} ${body}`);
        res.writeHead(health ? 200 : status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(health ? { version: PROTOCOL_VERSION, pid: 1, features } : reply));
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    return { client: new PtyHostClient({ pid: 1, port, token: 'tok', version: PROTOCOL_VERSION }), seen, port };
  }
  const calls = (c: PtyHostClient) => [
    () => c.message('a/b', { text: 'hi' }),
    () => c.answerChat('a/b', { askId: 'x', answer: 'allow' }),
    () => c.setChat('a/b', { mode: 'plan' }),
    () => c.interrupt('a/b'),
  ];

  it('each call to its own address, the outcome as the host says it', async () => {
    const { client, seen } = await host(['chat'], 200, { ok: false, why: 'gone' });
    for (const call of calls(client)) expect(await call()).toEqual({ ok: false, why: 'gone' });
    expect(seen).toEqual([
      'POST /ptys/a%2Fb/message {"text":"hi"}',
      'POST /ptys/a%2Fb/chat-answer {"askId":"x","answer":"allow"}',
      'POST /ptys/a%2Fb/chat-settings {"mode":"plan"}',
      'POST /ptys/a%2Fb/interrupt {}',
    ]);
  });

  /** What only a host with `chat-ask` does. */
  const newer = (c: PtyHostClient) => [
    () => c.askChat('a/b', { ask: 'mcp' }),
    () => c.actInChat('a/b', { do: 'stop-task', taskId: 'b1' }),
    () => c.setChat('a/b', { effort: 'high' }),
    () => c.answerChat('a/b', { askId: 'x', answer: 'deny', words: 'not there' }),
  ];

  it('a question, something to do, an effort and a no with words: to a host that has them', async () => {
    const { client, seen } = await host(['chat', 'chat-ask'], 200, { ok: false, error: 'no such thing' });
    for (const call of newer(client)) expect(await call()).toEqual({ ok: false, error: 'no such thing' });
    expect(seen).toEqual([
      'POST /ptys/a%2Fb/chat-ask {"ask":"mcp"}',
      'POST /ptys/a%2Fb/chat-do {"do":"stop-task","taskId":"b1"}',
      'POST /ptys/a%2Fb/chat-settings {"effort":"high"}',
      'POST /ptys/a%2Fb/chat-answer {"askId":"x","answer":"deny","words":"not there"}',
    ]);
  });

  it('a host with the first Chat only: those are `unsupported`, the no never sent without its words; the rest goes on', async () => {
    const old = await host(['chat'], 200);
    const [, , effort, words] = newer(old.client);
    for (const call of [effort, words]) expect(await call()).toEqual({ ok: false, why: 'unsupported' });
    expect(old.seen).toEqual([]);
    for (const call of calls(old.client)) expect(await call()).toEqual({ ok: true });
    await new Promise<void>((r) => server!.close(() => r()));
    const { client } = await host(['chat'], 404, { error: 'not found' });
    for (const call of newer(client)) expect(await call()).toEqual({ ok: false, why: 'unsupported' });
  });

  it("a host from before Chat (404) is `unsupported`, never `gone`: that one's caller would start it, in a terminal", async () => {
    const { client } = await host([], 404, { error: 'not found' });
    for (const call of calls(client)) expect(await call()).toEqual({ ok: false, why: 'unsupported' });
  });

  it('a call that failed throws: what was sent may have arrived, so it is not said to be gone', async () => {
    const { client } = await host(['chat'], 500, { error: 'the pipe broke' });
    for (const call of calls(client)) await expect(call()).rejects.toThrow('the pipe broke');
    await new Promise<void>((r) => server!.close(() => r()));
    const odd = await host(['chat'], 200, { fine: 'yes' });
    await expect(odd.client.message('s', { text: 'hi' })).rejects.toThrow('PTY host message s');
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
    await expect(odd.client.message('s', { text: 'hi' })).rejects.toThrow();
  });

  it('where it is followed: with the token for our own processes, with a ticket for a page — none from a host without Chat', async () => {
    const { client, seen, port } = await host(['tickets', 'chat'], 200, { ticket: 'one-time' });
    expect(client.chatUrl('a/b')).toBe(`ws://127.0.0.1:${port}/ptys/a%2Fb/chat?token=tok`);
    expect(await client.chatTicketUrl('a/b', 'http://127.0.0.1:1')).toBe(`ws://127.0.0.1:${port}/ptys/a%2Fb/chat?ticket=one-time`);
    expect(seen).toEqual(['POST /tickets {"id":"a/b","origin":"http://127.0.0.1:1","chat":true}']);
    await new Promise<void>((r) => server!.close(() => r()));
    // It would take `chat` for nothing, and answer with a ticket for the terminal.
    const old = await host(['tickets'], 200, { ticket: 'for-the-terminal' });
    expect(await old.client.chatTicketUrl('a/b', 'http://127.0.0.1:1')).toBeNull();
    expect(old.seen).toEqual([]);
  });
});

describe('PtyHostClient.workVersion: the release the host runs (it outlives updates)', () => {
  const serve = async (body: object) => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    return new PtyHostClient({ pid: 1, port: (server.address() as { port: number }).port, token: 'tok', version: PROTOCOL_VERSION });
  };

  it("what /health says; '' for a host from before it said", async () => {
    expect(await (await serve({ version: PROTOCOL_VERSION, pid: 1, features: [], work: '2.9.3' })).workVersion()).toBe('2.9.3');
    await new Promise<void>((r) => server!.close(() => r()));
    expect(await (await serve({ version: PROTOCOL_VERSION, pid: 1 })).workVersion()).toBe('');
  });

  it("null when it can't be asked (unknown, asked again next time)", async () => {
    const c = new PtyHostClient({ pid: 1, port: 1, token: 'tok', version: PROTOCOL_VERSION });
    expect(await c.workVersion()).toBeNull();
  });
});
