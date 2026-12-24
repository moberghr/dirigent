import { vi, type Mock } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { NOTHING_SAID, type ChatState } from '../../src/core/chat/chat-live.js';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import type { Chat, ChatStore } from '../../src/web/src/hooks/use-chat.js';
import { ChatPageContext, type ChatPage } from '../../src/web/src/hooks/use-chat-page.js';

/**
 * For the tests of Chat's parts: a session's Chat the test says the state of, and the page a part stands on.
 *
 *   const page = pageWith({ store: new FakeChat(chatWith({ state: stateWith({ work: 'working' }) })) });
 *   act(() => root.render(inPage(createElement(ChatStatus), page)));
 *   page.store.say({ state: stateWith() });
 *
 * What can be done in it are `vi.fn`s that worked: `page.store.view().act`, `page.openPanel`.
 */
export const session = {
  id: 's1',
  alias: 'api',
  branch: 'feat/x',
  paths: ['/work/api'],
  agent: { id: 'claude', name: 'Claude', can: {} },
} as unknown as SessionSummary;

export const stateWith = (over: Partial<ChatState> = {}): ChatState => ({
  work: 'idle',
  conversation: 'c1',
  live: null,
  asks: [],
  queued: 0,
  sent: [],
  model: null,
  mode: null,
  ...NOTHING_SAID,
  ...over,
});

const worked = () => vi.fn(async () => ({ ok: true }) as const);
export const chatWith = (over: Partial<Chat> = {}): Chat => ({
  loaded: true,
  error: null,
  items: [],
  hasOlder: false,
  loadingOlder: false,
  yours: [],
  pending: [],
  live: null,
  asks: [],
  state: stateWith(),
  heard: true,
  ended: null,
  runs: 'chat',
  about: null,
  ownAbout: null,
  retry: vi.fn(),
  loadOlder: vi.fn(),
  send: vi.fn(),
  sendAgain: vi.fn(),
  edit: worked(),
  remove: worked(),
  answer: worked(),
  stop: worked(),
  set: worked(),
  ask: vi.fn(async () => ({ ok: false as const, error: 'nobody answers in this test' })),
  act: worked(),
  conversations: vi.fn(async () => ({ ok: true as const, answer: [] })),
  goOnIn: vi.fn(async () => ({ ok: true as const, wire: { id: 'c2', how: 'restarted' as const } })),
  ...over,
});

export class FakeChat implements ChatStore {
  private readonly listeners = new Set<() => void>();
  constructor(private now: Chat = chatWith()) {}
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  view = (): Chat => this.now;
  /** All of it, for a test that draws the page itself: what shows it hears so at `tell`. */
  is(chat: Chat): void {
    this.now = chat;
  }
  tell = (): void => this.listeners.forEach((listener) => listener());
  /** This of it changed, and what shows it is drawn again. */
  say(over: Partial<Chat>): void {
    this.now = { ...this.now, ...over };
    act(this.tell);
  }
}

/** What the page does for a part: here a test sees that it was asked to. */
type Does = 'openPanel' | 'say' | 'toBox' | 'toEnd' | 'toItem' | 'showPicture' | 'onSwitch';
export type TestPage = Omit<ChatPage, Does | 'store'> & { [D in Does]: Mock<ChatPage[D]> } & { store: FakeChat };

export const pageWith = (over: Partial<TestPage> = {}): TestPage => ({
  store: new FakeChat(),
  session,
  name: 'Claude',
  archived: false,
  shown: true,
  settingUp: false,
  closed: null,
  asks: [],
  panel: null,
  openPanel: vi.fn(),
  say: vi.fn(),
  toBox: vi.fn(),
  toEnd: vi.fn(),
  toItem: vi.fn(() => true),
  showPicture: vi.fn(),
  onSwitch: vi.fn(),
  ...over,
});

export const inPage = (part: ReactNode, page: ChatPage) => createElement(ChatPageContext, { value: page }, part);
