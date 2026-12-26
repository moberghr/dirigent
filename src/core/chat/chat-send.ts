import { agentOf } from '../agents/index.js';
import { isArchiving } from '../archive/archiving.js';
import { isConversationId } from '../platform/ai-launcher.js';
import { OLD_HOST_ACCOUNTS, OLD_HOST_CHAT, OLD_HOST_CHAT_ASK, OTHER_FORM, type ChatTold } from '../pty/pty-pool.js';
import { isFinalStart, SETTING_UP } from '../pty/start-refused.js';
import { stillUnsafeMessage, type LegacyUnsafe } from '../sessions/legacy-unsafe.js';
import { MAX_PASTED_IMAGES } from '../sessions/pasted-images.js';
import { archivedRefusal, MAX_SEND_CHARS } from '../sessions/session-control.js';
import type { WorktreeSession } from '../sessions/session-types.js';
import type { ChatRefusal, ChatSend } from './chat-live.js';
import type { ChatMessageRequest } from './chat-wire.js';

/**
 * A message to a session in Chat, from its composer: its agent gets it, started first if none runs, or it is refused and
 * the reason says what to do. The policy is here; I/O is passed in (server/routes/chat-routes.ts gives the real one, tests
 * a fake).
 *
 * It goes on as you wrote it, and never twice: only what the PTY host refused is sent again. A call that failed on the way
 * may have arrived, so that is said and you look. A message keeps its pictures until its agent took it, so one that didn't
 * get there can be sent again; the PTY host removes them then.
 */
export interface ChatSendDeps {
  session: (id: string) => WorktreeSession | null;
  /** Its agent can run without a terminal. */
  canChat: (session: WorktreeSession) => boolean;
  /** Its agent runs in a terminal outside Dirigent, as far as dirigent web knows what the PTY host runs. */
  runningOutside: (id: string) => boolean;
  /** The file of a picture kept by dirigent web, by its id; null: not one, or gone. */
  picture: (id: string) => string | null;
  send: (id: string, message: ChatSend) => Promise<ChatTold>;
  /** Start its agent; throws why it can't. */
  start: (id: string) => Promise<void>;
  /** Its agent still runs as started `--unsafe` before the retirement (legacy-unsafe.ts). REMOVE IN THE NEXT RELEASE. */
  stillUnsafe?: (id: string) => LegacyUnsafe | null;
  sleep: (ms: number) => Promise<void>;
}

type Refused = { ok: false; status: 400 | 404 | 409 | 502; error: string };
export type ChatSendResult = { ok: true; how: 'sent' | 'started' } | Refused;

/**
 * How long its agent may be between two processes before you are told. As long as a stop may take (`KILL_MS`,
 * pty/pty-host-client.ts): the host lists what the old one started first (2 to 3 s on Windows, up to 20 s), then gives it 3 s to end.
 */
const BUSY_FOR_MS = 25_000;
/** How long one that was just started for it may not be there: by then it ended again. */
const GONE_FOR_MS = 5000;
const RETRY_MS = 250;

const PICTURE_GONE = "a picture of the message isn't there any more: paste it again";

const no = (status: Refused['status'], error: string): Refused => ({ ok: false, status, error });
const wordsOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** `body`: the request's, unknown and shape-checked here (`ChatMessageRequest`). */
export async function sendChatMessage(id: string, body: unknown, deps: ChatSendDeps): Promise<ChatSendResult> {
  const refused = stateRefusal(id, deps);
  if (refused) return refused;
  const message = messageFrom(body, deps.picture);
  if ('error' in message) return no(400, message.error);

  let started = false;
  let waited = 0;
  for (;;) {
    let told: ChatTold;
    try {
      told = await deps.send(id, message);
    } catch (err) {
      return no(
        502,
        `sending failed, but the message may have arrived: look in the conversation before you send it again (${wordsOf(err)})`,
      );
    }
    if (told.ok) return { ok: true, how: started ? 'started' : 'sent' };
    if (told.why === 'gone' && !started) {
      const failed = await startFor(id, deps);
      if (failed) return failed;
      started = true;
      waited = 0; // what it waited before was for the old process
      continue;
    }
    // `gone` right after a start: the new process isn't there for the host yet, or ended at once. Never started again for it.
    if (told.why !== 'busy' && told.why !== 'gone') return chatRefused(told.why, id, deps);
    if (waited >= (told.why === 'gone' ? GONE_FOR_MS : BUSY_FOR_MS))
      return told.why === 'gone'
        ? (stateRefusal(id, deps) ??
            no(409, 'its agent was started and ended again before it took the message: its Chat says why. Then send it again'))
        : chatRefused(told.why, id, deps);
    await deps.sleep(RETRY_MS);
    waited += RETRY_MS;
  }
}

/** Start its agent for the message; what stops that, or null once it runs. */
async function startFor(id: string, deps: ChatSendDeps): Promise<Refused | null> {
  // Asked again: it may have been archived, or switched to its terminal (which would be started here), while this waited.
  const refused = stateRefusal(id, deps);
  if (refused) return refused;
  // A second one would share its conversation. Asked only here, once the host said it runs none: after a list it didn't
  // answer, dirigent web takes the host's own for one outside.
  if (deps.runningOutside(id))
    return no(409, 'its agent is open in another terminal, outside Dirigent: write to it there, or close it there and send this again');
  try {
    await deps.start(id);
    return null;
  } catch (err) {
    return no(isRefusal(err, id, deps) ? 409 : 502, wordsOf(err));
  }
}

/**
 * The session's state refused the start, rather than a start that failed. The pool marks only the final ones; the others
 * are known by their words, or by the archiving.
 */
function isRefusal(err: unknown, id: string, deps: ChatSendDeps): boolean {
  return isFinalStart(err) || [SETTING_UP, OLD_HOST_ACCOUNTS].includes(wordsOf(err)) || isArchiving(id) || !!deps.session(id)?.archivedAt;
}

/** Why the session takes no message now, whatever the message is. */
export function stateRefusal(id: string, deps: ChatSendDeps): Refused | null {
  const session = deps.session(id);
  if (!session) return no(404, 'unknown session');
  if (session.archivedAt) return no(409, archivedRefusal(session));
  if (!deps.canChat(session)) return no(409, `${agentOf(session).name} can't run without a terminal: write to it in its Terminal`);
  if (session.runsIn !== 'chat')
    return no(409, 'this session is in Terminal, not in Chat: write to it there, or switch it to Chat in its first tab');
  // It would act on this unreviewed (legacy-unsafe.ts; remove next release).
  const unsafe = deps.stillUnsafe?.(id);
  return unsafe ? no(409, stillUnsafeMessage(unsafe)) : null;
}

/** The message of a request, or why there is none in it. Its text stays as it was written, line breaks and spaces too. */
function messageFrom(body: unknown, picture: ChatSendDeps['picture']): ChatSend | { error: string } {
  const { text, id, images = [] } = (body ?? {}) as Partial<Record<keyof ChatMessageRequest, unknown>>;
  if (typeof text !== 'string') return { error: 'text is required' };
  if (id !== undefined && !isConversationId(id)) return { error: "a message's id is a UUID" };
  if (!Array.isArray(images) || !images.every((i) => typeof i === 'string')) return { error: "images are pictures' ids" };
  if (images.length > MAX_PASTED_IMAGES) return { error: `a message takes at most ${MAX_PASTED_IMAGES} pictures` };
  if (!text.trim() && !images.length) return { error: 'the message is empty' };
  if (text.length > MAX_SEND_CHARS) return { error: `the message is over ${MAX_SEND_CHARS} characters: shorten it, or send it in parts` };
  const files = images.map(picture);
  if (!files.every((f) => f !== null)) return { error: PICTURE_GONE };
  return { text, ...(id !== undefined ? { id } : {}), ...(files.length ? { images: files } : {}) };
}

/**
 * The host refused a message, an answer, a stop or a setting: why, as it is now. The session comes first: it may have been
 * switched to Terminal or archived since it was asked, and the host's refusals are put for one in Chat. `newer`: it was
 * asked for what hosts can do only since `chat-ask` (HOST_FEATURES).
 */
export function chatRefused(why: ChatRefusal | 'old-host', id: string, deps: ChatSendDeps, { newer = false } = {}): Refused {
  const refused = stateRefusal(id, deps);
  if (refused) return refused;
  if (newer && why === 'old-host') return no(409, OLD_HOST_CHAT_ASK);
  return { ok: false, ...chatRefusal(why, agentOf(deps.session(id)).name) };
}

/** What a refusal of the host's means to you, in words, for a session that is in Chat. `agent`: its name. */
export function chatRefusal(why: ChatRefusal | 'old-host', agent: string): { status: 400 | 409; error: string } {
  switch (why) {
    case 'gone':
      return { status: 409, error: `${agent} isn't running in this session: a message starts it` };
    case 'busy':
      return { status: 409, error: `${agent} is being restarted or is just ending: try again in a moment` };
    case 'terminal':
      return { status: 409, error: OTHER_FORM.terminal };
    case 'old-host':
      return { status: 409, error: OLD_HOST_CHAT };
    case 'no-ask':
      return { status: 409, error: `${agent} doesn't ask that any more: it was answered, or its turn ended` };
    case 'picture':
      return { status: 400, error: PICTURE_GONE };
    case 'bad-answer':
      return { status: 400, error: "that isn't an answer to what it asks" };
  }
}
