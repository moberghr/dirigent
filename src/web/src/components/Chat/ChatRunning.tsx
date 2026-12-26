import { useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { ChatTask } from '../../../../core/chat/chat-live.js';
import { useChatPage, useChatPart } from '../../hooks/use-chat-page.js';
import { useNow } from '../../hooks/use-now.js';
import { runningOf, stripInWords, stripRows, taskAbout, taskCounts, taskName } from '../../state/chat-tasks.js';
import { FoldCard, Icon, IconButton, type IconName } from '../../ui/index.js';
import { ChatItems } from './ChatMessages.js';
import { ChatSubagent } from './ChatSubagent.js';
import { ChatTaskOutput, RunInBackground, StopTask, TaskLine, TICK_MS, useFocusWhenGone } from './ChatTask.js';
import { ChatWorkflow } from './ChatWorkflow.js';

const KIND_ICON: Record<ChatTask['kind'], IconName> = { shell: 'terminal', agent: 'agent', workflow: 'workflow', other: 'clock' };
const KIND_WORDS: Record<ChatTask['kind'], string> = { shell: 'Command', agent: 'Subagent', workflow: 'Workflow', other: 'Task' };
const NONE: ChatTask[] = [];

/**
 * What runs now, over the box: one line, and a row each once you open it. Nothing runs: nothing there. One row at a time shows
 * more of itself, and that one stays once it ended, until you close it: how it ended is what you were looking for.
 */
export function ChatRunning() {
  const tasks = useChatPart((chat) => chat.state?.tasks) ?? NONE;
  const [open, setOpen] = useState(false);
  const [into, lookInto] = useState<string | null>(null);
  const rows = stripRows(tasks, open ? into : null);
  // Quiet again: the next thing that runs doesn't open it by itself.
  if (!rows.length && (open || into)) {
    setOpen(false);
    lookInto(null);
  }
  if (!rows.length) return null;
  return (
    <Strip
      rows={rows}
      open={open}
      into={into}
      lookInto={lookInto}
      onToggle={(opens) => {
        setOpen(opens);
        // The only one there is: you open it for what is in it.
        lookInto(opens && rows.length === 1 && moreOf(rows[0]) ? rows[0].id : null);
      }}
    />
  );
}

function Strip({
  rows,
  open,
  into,
  lookInto,
  onToggle,
}: {
  rows: ChatTask[];
  open: boolean;
  into: string | null;
  lookInto: Dispatch<SetStateAction<string | null>>;
  onToggle: (open: boolean) => void;
}) {
  const { toBox, shown } = useChatPage();
  const now = useNow(shown && open && runningOf(rows).length ? TICK_MS : null);
  const head = useRef<HTMLSpanElement>(null);
  // In a small window the conversation gives way to it (chat-running.css). Said on the page itself: a `:has()` would look through
  // the whole conversation at every key.
  useLayoutEffect(() => {
    const page = head.current?.closest('.wd-chat');
    page?.toggleAttribute('data-strip-open', open);
    return () => page?.removeAttribute('data-strip-open');
  }, [open]);
  useFocusWhenGone(head, toBox);
  return (
    <FoldCard
      className="wd-chat-running"
      icon={KIND_ICON[(runningOf(rows)[0] ?? rows[0]).kind]}
      head={<span ref={head}>{stripInWords(rows, open)}</span>}
      open={open}
      onToggle={onToggle}
    >
      <ul className="wd-chat-tasks">
        {rows.map((task) => {
          const more = moreOf(task);
          const isOpen = task.id === into;
          return (
            <TaskLine
              key={task.id}
              mark={
                <>
                  <Icon name={KIND_ICON[task.kind]} />
                  <span className="wd-visually-hidden">{KIND_WORDS[task.kind]}: </span>
                </>
              }
              name={taskName(task)}
              about={taskAbout(task)}
              counts={taskCounts(task, now)}
              actions={
                task.is === 'running' ? (
                  <>
                    <RunInBackground task={task} />
                    {/* You are through with it: it goes as it ends. */}
                    <StopTask task={task} stopped={() => lookInto((was) => (was === task.id ? null : was))} />
                  </>
                ) : (
                  <IconButton icon="close" size="sm" label={`Close: ${taskName(task)}`} onClick={() => lookInto(null)} />
                )
              }
              open={isOpen}
              onToggle={more ? () => lookInto(isOpen ? null : task.id) : undefined}
            >
              {more ?? undefined}
            </TaskLine>
          );
        })}
      </ul>
    </FoldCard>
  );
}

/** What a row shows once you open it: a command's output, a subagent's conversation, a workflow's phases; null: there is nothing more. */
function moreOf(task: ChatTask): (() => ReactNode) | null {
  const { kind, toolId, workflow } = task;
  if (kind === 'shell') return () => <ChatTaskOutput task={task} />;
  if (kind === 'agent' && toolId) return () => <ChatSubagent of={{ tool: toolId }} Items={ChatItems} headed={false} />;
  if (workflow?.agents.length) return () => <ChatWorkflow workflow={workflow} Items={ChatItems} />;
  return null;
}
