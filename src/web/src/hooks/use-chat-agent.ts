import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatState } from '../../../core/chat/chat-live.js';
import { chatItems, type ChatItem, type ChatMessage } from '../../../core/chat/chat-view.js';
import { fetchAgentPage, waitAfter, type AgentOf } from '../api/chat-api.js';
import { withAgentNews, withAgentOlder, type AgentRead } from '../state/chat.js';
import { useChatPart, useChatPage } from './use-chat-page.js';

export type { AgentOf } from '../api/chat-api.js';

/** A subagent's conversation, to read: nothing is sent to one. */
export interface AgentChat {
  /** False until its first page was read. */
  loaded: boolean;
  /** Why it can't be read; null: fine. It is tried again by itself; `retry` does it now. */
  error: string | null;
  retry: () => void;
  items: ChatItem[];
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder: () => void;
  /** It is at work: what it writes comes here. */
  running: boolean;
}

/** How often one that runs is read again: nobody tells the page when it writes. */
export const AGENT_EVERY_MS = 2000;
/** Its last lines may be written a moment after it is said to have ended. */
const LAST_LOOK_MS = 1000;
const NO_MESSAGES: ChatMessage[] = [];

/** Whether that subagent is at work: by its task, or as one of a workflow's. */
export function agentRuns(state: ChatState | null, of: AgentOf): boolean {
  const tasks = state?.tasks ?? [];
  if ('tool' in of) return tasks.some((t) => t.toolId === of.tool && t.is === 'running');
  return tasks.some((t) => t.workflow?.agents.some((a) => a.id === of.agent && a.is === 'running'));
}

/** A subagent's conversation, read again while it runs and it is shown. Key what uses it by the subagent. */
export function useAgentChat(of: AgentOf): AgentChat {
  const { session, shown } = useChatPage();
  const running = useChatPart((chat) => agentRuns(chat.state, of));
  const [name, id] = 'tool' in of ? (['tool', of.tool] as const) : (['agent', of.agent] as const);
  const [read, setRead] = useState<AgentRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** Counts the times it is asked for by hand. */
  const [asked, setAsked] = useState(0);
  const latest = useRef(read);
  const put = useCallback((next: AgentRead | null) => setRead((latest.current = next)), []);

  useEffect(() => {
    if (!shown) return;
    const agent = { [name]: id } as AgentOf;
    let gone = false;
    let failed = 0;
    let onceMore = !running;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async (): Promise<void> => {
      // Hidden: it is asked once it is shown.
      if (document.hidden) return;
      const after = latest.current?.after;
      const page = await fetchAgentPage(session.id, agent, after ? { after } : {});
      if (gone) return;
      setError(page.ok ? null : page.error);
      if (page.ok) put(withAgentNews(latest.current, page.wire));
      if (page.ok && page.wire.more) return look();
      failed = page.ok ? 0 : failed + 1;
      clearTimeout(timer);
      if (!page.ok) timer = setTimeout(() => void look(), waitAfter(failed));
      else if (running) timer = setTimeout(() => void look(), AGENT_EVERY_MS);
      else if (onceMore) {
        onceMore = false;
        timer = setTimeout(() => void look(), LAST_LOOK_MS);
      }
    };
    const seen = (): void => {
      if (!document.hidden) void look();
    };
    document.addEventListener('visibilitychange', seen);
    void look();
    return () => {
      gone = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [shown, session.id, name, id, running, asked, put]);

  const loadOlder = (): void => {
    const before = latest.current?.before;
    if (!before || loadingOlder) return;
    setLoadingOlder(true);
    void fetchAgentPage(session.id, of, { before }).then((page) => {
      setLoadingOlder(false);
      setError(page.ok ? null : page.error);
      if (page.ok) put(withAgentOlder(latest.current, page.wire, before));
    });
  };

  const messages = read?.messages ?? NO_MESSAGES;
  return {
    loaded: read !== null,
    error,
    retry: () => setAsked((n) => n + 1),
    items: useMemo(() => chatItems(messages), [messages]),
    hasOlder: !!read?.before,
    loadingOlder,
    loadOlder,
    running,
  };
}
