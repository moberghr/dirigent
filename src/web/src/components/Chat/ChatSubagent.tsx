import { useState, type ComponentType } from 'react';
import type { ChatItem } from '../../../../core/chat/chat-view.js';
import { useAgentChat, type AgentOf } from '../../hooks/use-chat-agent.js';
import { useChatPage, useChatPart } from '../../hooks/use-chat-page.js';
import { useNow } from '../../hooks/use-now.js';
import { useStaysAtEnd } from '../../hooks/use-stays-at-end.js';
import { agentAbout } from '../../state/chat-tasks.js';
import { Button } from '../../ui/index.js';
import { TICK_MS } from './ChatTask.js';
import { Output, type StartedAgent } from './ChatTool.js';

/** What draws a conversation: ChatMessages' `ChatItems`. Handed in, because the conversation draws a subagent's in turn. */
export type DrawsItems = ComponentType<{ items: ChatItem[]; loaded: boolean; working: boolean }>;

/**
 * What a subagent did: its own conversation, to read, going on while it works. By the call that started it, a workflow's by its
 * id. `headed`: a line over it says which one it is and what it counts; not where a line of its own says so already.
 */
export function ChatSubagent({
  of,
  Items,
  headed = true,
  started = {},
}: {
  of: AgentOf;
  Items: DrawsItems;
  headed?: boolean;
  started?: StartedAgent;
}) {
  const { shown } = useChatPage();
  const { loaded, error, retry, items, hasOlder, loadingOlder, loadOlder, running } = useAgentChat(of);
  const tasks = useChatPart((chat) => chat.state?.tasks);
  const about = agentAbout(tasks, of, useNow(headed && running && shown ? TICK_MS : null));
  const name = about?.name ?? started.type;
  // Its first words are what it was asked, not yours; on an older page they are still to come.
  const asked = !hasOlder && items[0]?.kind === 'you' ? items[0] : null;
  const steps = asked ? items.slice(1) : items;
  const prompt = asked?.text ?? started.prompt;
  // Its last words, as a rule: said once.
  const answer = started.answer?.trim();
  const isThere = !answer || steps.some((i) => i.kind === 'text' && i.text.trim() === answer);
  const { box, onScroll, onClickCapture } = useStaysAtEnd<HTMLDivElement>(items.length, items[0]?.key);
  return (
    // It is written to every few seconds, in a log: not read out for that.
    <section className="wd-chat-subagent" aria-label="What this agent did" aria-live="off">
      {headed && name && (
        <p className="wd-chat-subagent-head">
          <span className="wd-chat-task-name">{name}</span>
          <span className="wd-chat-quiet wd-chat-counts">{[about?.is, about?.counts].filter(Boolean).join(' · ')}</span>
        </p>
      )}
      <div className="wd-chat-subagent-steps" ref={box} onScroll={onScroll} onClickCapture={onClickCapture}>
        <div>
          {hasOlder && (
            <Button variant="link" tone="muted" aria-disabled={loadingOlder} onClick={loadOlder}>
              {loadingOlder ? 'Loading older steps…' : 'Show older steps'}
            </Button>
          )}
          {prompt && <Asked text={prompt} />}
          {!items.length && !error && <p className="wd-chat-quiet">{nothingYet(loaded, running)}</p>}
          <Items items={steps} loaded={loaded} working={running} />
          {running && about?.now && <p className="wd-chat-quiet wd-chat-subagent-now">{about.now}</p>}
        </div>
      </div>
      {!isThere && (loaded || error) && <Output text={answer} isError={false} />}
      {error && (
        <p className="wd-chat-bad">
          {error}{' '}
          <Button variant="link" onClick={retry}>
            Try again
          </Button>
        </p>
      )}
    </section>
  );
}

const nothingYet = (loaded: boolean, running: boolean): string => {
  if (!loaded) return 'Reading what it did…';
  return running ? 'It has written nothing yet.' : 'Nothing is kept of what it did.';
};

/** What it was told to do: often long, and you know it. */
function Asked({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="wd-chat-subagent-asked">
      <Button variant="link" tone="muted" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide what it was asked' : 'Show what it was asked'}
      </Button>
      {open && <p>{text}</p>}
    </div>
  );
}
