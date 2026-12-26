import { createContext, useContext } from 'react';
import type { RunsIn } from '../../../core/api-types.js';
import type { ChatAsk } from '../../../core/chat/chat-live.js';
import type { SessionSummary } from '../api/client.js';
import type { ChatPanel } from '../state/chat-panels.js';
import { usePart, type Chat, type ChatActs, type ChatStore } from './use-chat.js';

/**
 * The page of a session in Chat, for its parts. ChatView gives it; a part takes no props for what is in it:
 *
 *   const { session, name, closed, toBox } = useChatPage();      where it is, and what the page does for it
 *   const model = useChatPart((chat) => chat.state?.model);      what is known of the session's Chat: pick as little as you show
 *   const { send, set, ask, act } = useChatActs();               what you can do in it
 *
 * What is in the context changes only when something was pressed or the session itself did. What its agent does comes through
 * `useChatPart` alone, and draws only the parts that picked what changed: `live`, the text being written, changes many times a
 * second, so nothing but what shows that text may pick it.
 */
export interface ChatPage {
  store: ChatStore;
  session: SessionSummary;
  /** Its agent, by name. */
  name: string;
  /** To read only: nothing can be sent. */
  archived: boolean;
  /** Its tab is the one you see. */
  shown: boolean;
  /** Its setup script runs: until that ends nothing starts its agent, a message neither. */
  settingUp: boolean;
  /** Why nothing can be done here now, in words (it is being switched); null: it can. */
  closed: string | null;
  /** What it asks you, with the ones whose answer is on its way. */
  asks: ChatAsk[];
  /** The panel over the box; null: none. Opening one closes the one before. */
  panel: ChatPanel | null;
  openPanel: (panel: ChatPanel | null) => void;
  /** What went wrong with something you pressed, said over the box until you press something else; null: nothing did. */
  say: (wrong: string | null) => void;
  /** The keyboard to the message box: for when what you pressed is off or gone. An archived one has none: to the conversation. */
  toBox: () => void;
  /** The conversation to its end, and it stays there. */
  toEnd: () => void;
  /** The conversation to one of its items, by its key, and `on` from there to a place in it; false: that one isn't drawn (yet). */
  toItem: (key: string, on?: () => void) => boolean;
  /** A picture of the conversation, large. */
  showPicture: (src: string) => void;
  /** Switch it to Terminal, for what Chat can't do, or to Chat. */
  onSwitch: (to: RunsIn) => void;
}

export const ChatPageContext = createContext<ChatPage | null>(null);

export function useChatPage(): ChatPage {
  const page = useContext(ChatPageContext);
  if (!page) throw new Error('a part of Chat outside its page');
  return page;
}

/** What `pick` takes of the session's Chat; drawn again only when that changed (`usePart`). */
export const useChatPart = <Part>(pick: (chat: Chat) => Part): Part => usePart(useChatPage().store, pick);

export const useChatActs = (): ChatActs => useChatPage().store.view();
