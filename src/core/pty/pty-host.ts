import http from 'node:http';
import { answerSpecFrom, chatAnswerFrom } from './answer-keys.js';
import type { ChatFrame, ChatOutcome, ChatSend, LiveChat } from '../chat/chat-live.js';
import { chatActFrom, chatQueryFrom, chatSettingFrom } from '../chat/chat-requests.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { WebSocket, WebSocketServer } from 'ws';
import { atomicWriteFile } from '../platform/fs-safe.js';
import { PtyRegistry } from './pty-registry.js';
import { adoptLegacyRestoreList } from './pty-sessions-file.js';
import { bestEffort } from '../platform/best-effort.js';
import { VERSION } from '../../version.js';
import { HOST_FEATURES, PROTOCOL_VERSION, hostInfoPath, type ClientFrame, type HostInfo, type SpawnSpec } from './pty-host-protocol.js';
import { report } from '../platform/report.js';
import { isEnvDelta } from '../platform/env-delta.js';
import { createTicketBook } from './terminal-tickets.js';
import { replyParts } from './terminal-replies.js';
import { CATCH_UP_PARAM, FLOW_PARAM } from './flow-control.js';
import { gridFromParams, validGrid, windowsPtyFor } from './terminal-size.js';
import { resumeFromParams } from './resume.js';
import { carryOn, doneInterrupted, pendingInterrupted, recordCarriedOn } from './restart-carry-on.js';
import { agentById, warmAgents } from '../agents/index.js';
import { typeWhenFree } from './prompt-gate.js';

const ATTACH_PATH = /^\/ptys\/([^/?]+)\/attach(?:\?|$)/;
const CHAT_PATH = /^\/ptys\/([^/?]+)\/chat(?:\?|$)/;
const PTY_PATH =
  /^\/ptys\/([^/?]+)(\/write|\/type|\/answer|\/screen|\/restart|\/halt|\/resume|\/message|\/interrupt|\/chat-settings|\/chat-answer|\/chat-ask|\/chat-do)?$/;
const MAX_BODY = 1024 * 1024;
/** What a follower of a Chat may send at most: nothing it sends is read. */
const FOLLOWER_FRAME_MAX = 1024;
/** A follower this far behind isn't reading: it is let go (it connects again and is told the state), not sent more and more. */
export const FOLLOWER_BEHIND_MAX = 4 * 1024 * 1024;

/** A terminal attaching to a session whose agent has none. */
const RUNS_IN_CHAT = 'this session runs in Chat: it has no terminal to attach to until it is switched to Terminal';

/** What a ticket to follow a session's Chat is for in the book: never the terminal of that id, nor the other way round. */
const chatTicketId = (id: string): string => `chat:${id}`;

/**
 * What a WebSocket is opened for: a session's terminal, or its Chat to follow. Null: neither, or an address that can't be
 * read (`/ptys/%FF/chat`). It is read before any ticket or token is looked at, and what throws in an `upgrade` listener ends
 * the host with every session's agent, so any page that found the port could have done that.
 */
function socketAddress(address: string): { url: URL; id: string; toFollow: boolean } | null {
  const chat = address.match(CHAT_PATH);
  const m = chat ?? address.match(ATTACH_PATH);
  if (!m) return null;
  try {
    return { url: new URL(address, 'http://localhost'), id: decodeURIComponent(m[1]), toFollow: !!chat };
  } catch {
    return null;
  }
}

export interface PtyHostHandle {
  info: HostInfo;
  registry: PtyRegistry;
  /** Kill every PTY (state file kept for the next restore) and stop. */
  stop(): Promise<void>;
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf-8');
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function isSpawnSpec(v: unknown): v is SpawnSpec {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<SpawnSpec>;
  if (s.form !== undefined && s.form !== 'chat') return false;
  return typeof s.cwd === 'string' && s.cwd.length > 0 && !!s.tool && typeof s.tool.cmd === 'string' && Array.isArray(s.tool.baseArgs);
}

/** A message for a Chat, off the wire; null: not one (neither words nor a picture is nothing to send). */
function chatSendFrom(v: unknown): ChatSend | null {
  const { text, id, images } = (v ?? {}) as { text?: unknown; id?: unknown; images?: unknown };
  if (typeof text !== 'string' || (id !== undefined && typeof id !== 'string')) return null;
  if (images !== undefined && !(Array.isArray(images) && images.every((f) => typeof f === 'string'))) return null;
  const files = (images ?? []) as string[];
  if (!text.trim() && !files.length) return null;
  return { text, ...(id ? { id } : {}), ...(files.length ? { images: files } : {}) };
}

/**
 * The PTY host: a small localhost-only server that owns every Claude PTY
 * so they survive `dirigent web` restarts and rebuilds, and so any number of
 * clients (browser terminal via `dirigent web`, a real terminal via
 * `dirigent attach`) can attach to the same session.
 *
 * Auth: a random token written to `~/.work/pty-host.json` (user-only
 * readable location) must accompany every request — `x-work-token` header
 * for HTTP, `?token=` for the WebSocket upgrade. Plus a Host-header check
 * against DNS rebinding, same as the other local servers (§1.3).
 */
export async function startPtyHost(opts: { registry?: PtyRegistry; restore?: boolean; writeInfo?: boolean } = {}): Promise<PtyHostHandle> {
  // On Windows its PTYs are ConPTY's: every screen it sends says so (windowsPty, terminal-size.ts).
  const registry = opts.registry ?? new PtyRegistry({ windowsPty: windowsPtyFor(process.platform, os.release()) });
  const token = crypto.randomBytes(24).toString('hex');
  let allowedHosts = new Set<string>();
  // A dashboard page's Terminal tab connects here directly with one of these (terminal-tickets.ts), never the token.
  const tickets = createTicketBook();

  const authorized = (req: http.IncomingMessage, url: URL): boolean => {
    if (!req.headers.host || !allowedHosts.has(req.headers.host)) return false;
    const given = (req.headers['x-work-token'] as string | undefined) ?? url.searchParams.get('token') ?? '';
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  /** Ask the session's agent in Chat something; why not, when none can be asked now or it runs in a terminal (nothing is typed into that). */
  const toChat = async <T extends { ok: true } | { ok: false }>(id: string, ask: (chat: LiveChat) => T | Promise<T>) => {
    const chat = registry.chat(id);
    const said = chat && (await ask(chat));
    // It says `gone` as soon as nothing reaches it, a moment before a start would start another: that is the registry's to say.
    if (said && !('why' in said && said.why === 'gone')) return said;
    return { ok: false as const, why: registry.chatRefusal(id) };
  };

  const server = http.createServer(async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      return send(res, 400, { error: 'bad address' });
    }
    if (!authorized(req, url)) return send(res, 403, { error: 'forbidden' });

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        // `dirigent`: the release it runs (additive) — it outlives updates, so the dashboard can say when it's older.
        return send(res, 200, { version: PROTOCOL_VERSION, pid: process.pid, features: HOST_FEATURES, work: VERSION });
      }
      if (req.method === 'GET' && url.pathname === '/ptys') {
        return send(res, 200, registry.list());
      }
      // dirigent web, for a page it checked: a one-time ticket to attach that terminal — or, `chat: true`, to follow that
      // session's Chat — from that page's origin.
      if (req.method === 'POST' && url.pathname === '/tickets') {
        const body = (await readBody(req).catch(() => ({}))) as { id?: unknown; origin?: unknown; chat?: unknown };
        const ticket =
          typeof body.id === 'string' && body.id && typeof body.origin === 'string'
            ? tickets.issue(body.chat === true ? chatTicketId(body.id) : body.id, body.origin)
            : null;
        return ticket ? send(res, 200, { ticket }) : send(res, 400, { error: 'a terminal id and a page origin on this machine' });
      }
      const m = url.pathname.match(PTY_PATH);
      if (m) {
        const id = decodeURIComponent(m[1]);
        if (m[2] === '/screen' && req.method === 'GET') {
          const text = registry.screen(id);
          return text === null ? send(res, 404, { error: 'not found' }) : send(res, 200, { text });
        }
        // Additive (no protocol bump): an older host answers 404 "not found", and the pool stops and starts it instead.
        if (m[2] === '/restart' && req.method === 'POST') {
          // The body is optional (a restart for an updated tool has none): `agentEnv`, a session moved to another account.
          const body = (await readBody(req).catch(() => ({}))) as { agentEnv?: unknown };
          const agentEnv = isEnvDelta(body.agentEnv) ? body.agentEnv : undefined;
          const info = await registry.restart(id, undefined, agentEnv);
          // `agentEnvApplied` tells the caller this host took the environment (one from before ignores it).
          return info ? send(res, 200, agentEnv ? { ...info, agentEnvApplied: true } : info) : send(res, 409, { error: 'not running' });
        }
        // Additive too: halt stops the agent and keeps the session (entry, record, attached terminals) until resume starts it
        // again — a switch of account moves its conversation files in between. An older host answers 404 to both.
        if (m[2] === '/halt' && req.method === 'POST') {
          const info = await registry.halt(id);
          return info ? send(res, 200, info) : send(res, 409, { error: 'not running' });
        }
        if (m[2] === '/resume' && req.method === 'POST') {
          const body = (await readBody(req).catch(() => ({}))) as { agentEnv?: unknown };
          const info = await registry.resume(id, isEnvDelta(body.agentEnv) ? body.agentEnv : undefined);
          return info ? send(res, 200, info) : send(res, 409, { error: 'not halted' });
        }
        // Additive (HOST_FEATURES `type`): Dirigent's own typing, refused over your draft or while you type (prompt-gate.ts).
        // Answered once it is decided — typed (the Enter follows within a moment) or why not.
        if (m[2] === '/type' && req.method === 'POST') {
          const body = (await readBody(req)) as { text?: unknown };
          if (typeof body.text !== 'string' || !body.text) return send(res, 400, { error: 'text required' });
          const r = await registry.typeIn(id, body.text);
          return send(res, 200, r.typed ? { typed: true } : { typed: false, why: r.why });
        }
        // Additive (HOST_FEATURES `answer`): its permission prompt / question menu answered, the screen checked and the keys
        // typed as one step behind the prompt gate (answer-keys.ts).
        if (m[2] === '/answer' && req.method === 'POST') {
          const spec = answerSpecFrom(await readBody(req));
          if (!spec) return send(res, 400, { error: 'keys and a request or questions required' });
          return send(res, 200, await registry.answer(id, spec));
        }
        // Additive (HOST_FEATURES `chat`): a session in Chat, told what its page's composer, prompts and pickers say
        // (chat-live.ts). Each answers what became of it; a wrong shape is no request at all.
        if (m[2] === '/message' && req.method === 'POST') {
          const message = chatSendFrom(await readBody(req));
          if (!message) return send(res, 400, { error: 'text or images required' });
          return send(res, 200, await toChat(id, (chat) => chat.send(message)));
        }
        if (m[2] === '/chat-answer' && req.method === 'POST') {
          const answer = chatAnswerFrom(await readBody(req));
          if (!answer) return send(res, 400, { error: 'askId and an answer, answers, a form or decline required' });
          return send(res, 200, await toChat(id, (chat) => chat.answer(answer)));
        }
        if (m[2] === '/chat-settings' && req.method === 'POST') {
          const setting = chatSettingFrom(await readBody(req));
          if (!setting) return send(res, 400, { error: 'a model, a mode or an effort required' });
          return send(res, 200, await toChat(id, (chat) => chat.set(setting)));
        }
        // Additive (HOST_FEATURES `chat-ask`).
        if (m[2] === '/chat-ask' && req.method === 'POST') {
          const query = chatQueryFrom(await readBody(req));
          if (!query) return send(res, 400, { error: 'not something to ask it' });
          return send(res, 200, await toChat(id, (chat) => chat.ask(query)));
        }
        if (m[2] === '/chat-do' && req.method === 'POST') {
          const act = chatActFrom(await readBody(req));
          if (!act) return send(res, 400, { error: 'not something it can do' });
          return send(res, 200, await toChat(id, (chat) => chat.act(act)));
        }
        if (m[2] === '/interrupt' && req.method === 'POST') {
          return send(
            res,
            200,
            await toChat(id, (chat): ChatOutcome => {
              // No turn runs any more (it ended as you pressed Stop): what was asked for.
              chat.interrupt();
              return { ok: true };
            }),
          );
        }
        if (m[2] === '/write' && req.method === 'POST') {
          const body = (await readBody(req)) as { data?: unknown };
          if (typeof body.data !== 'string') return send(res, 400, { error: 'data required' });
          return send(res, registry.write(id, body.data) ? 200 : 404, {});
        }
        if (!m[2] && req.method === 'POST') {
          const spec = await readBody(req);
          if (!isSpawnSpec(spec)) return send(res, 400, { error: 'invalid spawn spec' });
          if (!fs.existsSync(spec.cwd)) return send(res, 400, { error: 'cwd does not exist' });
          // One stopped a moment ago may still be going (`dirigent attach` right after a switch): it is waited for.
          return send(res, 200, await registry.start(id, spec));
        }
        if (!m[2] && req.method === 'GET') {
          const info = registry.get(id);
          return info ? send(res, 200, info) : send(res, 404, { error: 'not found' });
        }
        if (!m[2] && req.method === 'DELETE') {
          await registry.kill(id);
          return send(res, 200, {});
        }
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      return send(res, 500, { error: (err as Error).message });
    }
  });

  /**
   * A follower of a session's Chat (`/ptys/:id/chat`): its state, then each change, as JSON text (`ChatFrame`). It only
   * listens: what it sends is never read (sending goes through dirigent web's routes). Closed once the agent ended.
   */
  const followChat = (ws: WebSocket, id: string): void => {
    const tell = (frame: ChatFrame) => {
      if (ws.bufferedAmount > FOLLOWER_BEHIND_MAX) ws.terminate();
      else if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
    };
    const stop = registry.followChat(id, tell, () => ws.close(1000));
    if (!stop) {
      tell({ type: 'none' });
      ws.close(1000);
    }
    ws.on('close', () => stop?.());
    // A frame over FOLLOWER_FRAME_MAX too: the connection ends with it, and nothing else.
    ws.on('error', () => stop?.());
  };

  const wss = new WebSocketServer({ noServer: true });
  const followers = new WebSocketServer({ noServer: true, maxPayload: FOLLOWER_FRAME_MAX });
  server.on('upgrade', (req, socket, head) => {
    const to = socketAddress(req.url ?? '/');
    if (!to) {
      socket.destroy();
      return;
    }
    const { url, id, toFollow } = to;
    // dirigent web's relay and `dirigent attach` bring the token; a dashboard page brings a ticket dirigent web got for it.
    const ticket = url.searchParams.get('ticket');
    const ok = ticket
      ? !!req.headers.host &&
        allowedHosts.has(req.headers.host) &&
        tickets.redeem(ticket, toFollow ? chatTicketId(id) : id, req.headers.origin)
      : authorized(req, url);
    if (!ok) {
      socket.destroy();
      return;
    }
    if (toFollow) {
      followers.handleUpgrade(req, socket, head, (ws) => followChat(ws, id));
      return;
    }
    // A client that acks what it draws (flow-control.ts) is paced: one too far behind is sent the screen once it caught up.
    const metered = url.searchParams.get(FLOW_PARAM) === '1';
    // `dirigent attach`: that screen without the scrollback (its native terminal keeps your history).
    const screenOnlyCatchUp = url.searchParams.get(CATCH_UP_PARAM) === 'screen';
    // Its grid, when it takes the size as it attaches (`?cols=…&rows=…`, terminal-size.ts): the PTY is resized to it
    // before the snapshot. A hidden terminal states none, and changes nothing.
    const grid = gridFromParams(url.searchParams) ?? undefined;
    // A client reconnecting with its screen kept (`?resume=…`, resume.ts): sent only what it missed when that is enough.
    const resume = resumeFromParams(url.searchParams) ?? undefined;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const attached = registry.attach(
        id,
        (data) => {
          try {
            ws.send(Buffer.from(data, 'utf-8'), { binary: true });
          } catch {
            /* */
          }
        },
        (code) => {
          try {
            ws.send(JSON.stringify({ type: 'exit', code }));
            ws.close(1000);
          } catch {
            /* */
          }
        },
        {
          metered,
          screenOnlyCatchUp,
          grid,
          resume,
          onReplay: (replay) => {
            try {
              ws.send(JSON.stringify({ type: 'replay', ...replay }));
            } catch {
              /* the socket closed meanwhile: its close detaches it */
            }
          },
        },
      );
      if (!attached) {
        try {
          ws.send(JSON.stringify({ type: 'error', message: registry.get(id)?.form === 'chat' ? RUNS_IN_CHAT : 'no such pty' }));
          ws.close(1011);
        } catch {
          /* */
        }
        return;
      }
      // Always first, even when empty: clients hold input and their own
      // resize until they've drawn it (see HostControlFrame 'replay'). The
      // screen as of the attach, then what came since (registry.attach).
      void attached.ready.then((replay) => {
        try {
          ws.send(JSON.stringify({ type: 'replay', ...replay }));
        } catch {
          /* */
        }
        if (attached.exitedWith !== null) {
          try {
            ws.send(JSON.stringify({ type: 'exit', code: attached.exitedWith }));
            ws.close(1000);
          } catch {
            /* */
          }
          return;
        }
        attached.start();
      });
      if (attached.exitedWith !== null) return;
      // This client's own grid. The PTY has one size for all its clients: the one used last sets it — resized OR typed
      // in (tmux's `window-size latest` counts both). With "last resize" alone, opening the session in the app shrank
      // the PTY to the app's grid, and a terminal attached to it stayed drawn for that size while you typed in it.
      let size: { cols: number; rows: number } | null = grid ?? null;
      ws.on('message', (raw, isBinary) => {
        if (isBinary) return;
        let msg: ClientFrame;
        try {
          msg = JSON.parse(raw.toString('utf-8')) as ClientFrame;
        } catch {
          return;
        }
        if (msg.type === 'input' && typeof msg.data === 'string') {
          const parts = replyParts(msg.data);
          if (parts) {
            // What it sent on its own (terminal-replies.ts): not someone using it, and only one client answers the
            // agent's queries (terminal-rendering.md, "Who answers a query").
            const out = attached.replies(parts);
            if (out) registry.write(id, out);
            return;
          }
          // Someone typed in it (a frame with typing in it goes through whole, any replies in it too): back to this
          // client's grid first (a no-op when it is), and it answers the agent from now on.
          attached.lead();
          if (size) registry.resize(id, size.cols, size.rows);
          registry.input(id, msg.data);
        } else if (msg.type === 'resize') {
          // Only a grid the PTY would take is this client's size, and makes it the one used last.
          const asked = validGrid(msg.cols, msg.rows);
          if (!asked) return;
          size = asked;
          attached.lead();
          registry.resize(id, asked.cols, asked.rows);
        } else if (msg.type === 'ack' && Number.isSafeInteger(msg.chars) && msg.chars > 0) {
          attached.ack(msg.chars);
        } else if (msg.type === 'redraw') {
          // ⋯ → Reconnect terminal: the agent draws its screen again (registry.redraw). Not someone using it: no size taken.
          registry.redraw(id);
        }
      });
      ws.on('close', () => attached.detach());
      ws.on('error', () => attached.detach());
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  const info: HostInfo = { pid: process.pid, port, token, version: PROTOCOL_VERSION };
  if (opts.writeInfo !== false) {
    atomicWriteFile(hostInfoPath(), JSON.stringify(info));
  }
  if (opts.restore !== false) {
    // An older host that outlived the upgrade kept its list in the old
    // file: take it over before restoring (see adoptLegacyRestoreList).
    if (!opts.registry) {
      const adopted = bestEffort('adopt the old pty-sessions.json', () => adoptLegacyRestoreList(), null);
      if (adopted !== null && adopted !== undefined)
        report('info', `[pty-host] adopted ${adopted} session(s) from an older host's pty-sessions.json`);
    }
    // What a start decides at once (Claude Code's version: its `--plugin-dir`) is learnt first, briefly.
    if (!opts.registry) await warmAgents();
    await registry.restore();
    // The turns the last host's stop cut off (restart-carry-on.ts): each told to continue once its agent is ready.
    // Not on a registry a test hands in.
    if (!opts.registry) {
      // Read, not taken: each is taken out once dealt with, so a host stopped again first leaves the rest to the next.
      const interrupted = bestEffort('read the interrupted sessions', () => pendingInterrupted(), []) ?? [];
      if (interrupted.length) {
        report('info', `[pty-host] ${interrupted.length} session(s) were mid-turn when the last host stopped: telling them to continue`);
        const idleIn = (id: string, pid: number) => {
          const tool = registry.get(id)?.tool ?? 'claude';
          return (
            agentById(tool)
              .live?.running()
              .some((a) => a.pid === pid && a.state === 'idle') ?? false
          );
        };
        void carryOn(interrupted, {
          // Not restored, or its terminal ended meanwhile: nothing to wait for.
          pidOf: (id) => {
            const p = registry.get(id);
            return p && !p.exited ? p.pid : null;
          },
          ready: (id, pid) => idleIn(id, pid),
          // Never over what you started typing in it meanwhile (prompt-gate.ts): looked at again until it is free, and
          // not at all once its agent is at work again (you sent something of your own).
          submit: async (id, text) => {
            const how = await typeWhenFree((t) => registry.typeIn(id, t), text, {
              ready: () => {
                const p = registry.get(id);
                return !!p && !p.exited && idleIn(id, p.pid);
              },
            });
            return how === 'left' ? 'left' : how === 'typed';
          },
          done: (id) => bestEffort(`mark ${id} carried on`, () => doneInterrupted(id)),
          outcome: (id, how) => bestEffort(`keep ${id}'s carry-on for Activity`, () => recordCarriedOn(id, how)),
        }).then(
          (out) =>
            report(
              'info',
              `[pty-host] carried on: ${Object.entries(out)
                .map(([id, how]) => `${id} ${how}`)
                .join(', ')}`,
            ),
          () => {},
        );
      }
    }
  }

  return {
    info,
    registry,
    async stop() {
      registry.disposeAllKeepingState();
      // Every attached terminal's connection ends now: server.close() waits for open connections, and a dashboard
      // page connected straight here (a ticket) keeps its WebSocket for as long as the tab is open — the host
      // never stopped (`dirigent pty-host --stop` / `--restart` hung while a Terminal tab was open). A Chat page's too.
      for (const c of [...wss.clients, ...followers.clients]) c.terminate();
      wss.close();
      followers.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      if (opts.writeInfo !== false) {
        try {
          const cur = JSON.parse(fs.readFileSync(hostInfoPath(), 'utf-8')) as HostInfo;
          if (cur.pid === process.pid) fs.unlinkSync(hostInfoPath());
        } catch {
          /* */
        }
      }
    },
  };
}
