import { createContext, useContext, useMemo } from 'react';
import type { TerminalPathWire } from '../../../core/api-types.js';
import { showFileInCode } from '../api/chat-files.js';
import { showSessionPath } from '../api/client.js';
import { openTerminalPath, resolveTerminalPaths } from '../api/panes.js';
import { namedFiles, type NamedFiles } from '../state/chat-files.js';
import { CODE_SEARCH_EVENT, openFailure, showsBeside, type CodeSearchDetail } from '../state/terminal-links.js';
import type { ChatStore } from './use-chat.js';
import { useChatPage } from './use-chat-page.js';

/**
 * What the lines of a conversation need of the page. Not the page itself (`useChatPage`): that is another one whenever anything
 * of the session changes, and there can be thousands of lines.
 */
export interface Conversation {
  sessionId: string;
  /** The session's folders. */
  roots: readonly string[];
  /** Which of the files it names are there; null: none is asked for (an archived one's folder can be gone). */
  files: NamedFiles | null;
  openFile: (file: TerminalPathWire) => void;
  /** Files back to how they were before that message of yours: it asks first. Null: not now. */
  rewindTo: ((messageId: string) => void) | null;
  /** What went wrong, over the box. */
  say: (wrong: string | null) => void;
}

export const ConversationContext = createContext<Conversation | null>(null);

export function useConversation(): Conversation {
  const conversation = useContext(ConversationContext);
  if (!conversation) throw new Error('a line of a conversation outside of it');
  return conversation;
}

/** By the session's Chat, so what is known of its files is, also when its tab is opened again. */
const filesBy = new WeakMap<ChatStore, NamedFiles>();
function filesOf(store: ChatStore, sessionId: string): NamedFiles {
  let files = filesBy.get(store);
  if (!files) filesBy.set(store, (files = namedFiles((raws) => resolveTerminalPaths(sessionId, raws).then((w) => w.results))));
  return files;
}

/** The page's, for its conversation: the same one as long as nothing in it changed. */
export function useItsConversation(): Conversation {
  const { store, session, archived, closed, openPanel, say } = useChatPage();
  const sessionId = session.id;
  const roots = session.paths.join('\n');
  return useMemo(
    () => ({
      sessionId,
      roots: roots.split('\n'),
      files: archived ? null : filesOf(store, sessionId),
      openFile: (file) => {
        say(null);
        openNamed(sessionId, file).catch((err: Error) => say(openFailure(file.raw, err.message)));
      },
      rewindTo: archived || closed ? null : (messageId) => openPanel({ is: 'rewind', messageId }),
      say,
    }),
    [store, sessionId, roots, archived, closed, openPanel, say],
  );
}

/** As the terminal's links do (PtyView `runPathAction`), but code opens in the Code tab beside the conversation, where it has one. */
async function openNamed(sessionId: string, { raw, kind, path, line }: TerminalPathWire): Promise<void> {
  if (kind === 'ambiguous' || (kind === 'file' && isNarrow())) {
    // Several files have that name, or there is no room beside: the code search, whose pick opens the Code tab.
    const query = (path ?? raw).replace(/:\d+(:\d+)?$/, '').split(/[\\/]/);
    window.dispatchEvent(new CustomEvent<CodeSearchDetail>(CODE_SEARCH_EVENT, { detail: { sessionId, query: query.at(-1)! } }));
    return;
  }
  const inItsApp = () => openTerminalPath(sessionId, raw, 'default');
  if (kind !== 'file' || !path) return void (await inItsApp());
  // Refused, it isn't one the Code tab lists: one ignored by git, or in the agent's scratch folder.
  await showFileInCode(sessionId, path, line)
    .catch((err: Error) => (showsBeside(path) ? showSessionPath(sessionId, path) : Promise.reject(err)))
    .catch(inItsApp);
}

/** As the page's stylesheet has it (chat.css): beside a pane nothing could be read any more. */
const isNarrow = (): boolean => !!window.matchMedia?.('(max-width: 700px)').matches;
