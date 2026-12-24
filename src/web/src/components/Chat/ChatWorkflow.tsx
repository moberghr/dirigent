import { useState } from 'react';
import type { ChatTask, ChatWorkflowAgent } from '../../../../core/chat/chat-live.js';
import { agentCounts, doneOf, inPlain, phasesOf } from '../../state/chat-tasks.js';
import { Icon } from '../../ui/index.js';
import { ChatSubagent, type DrawsItems } from './ChatSubagent.js';
import { TaskLine } from './ChatTask.js';

/** A workflow: its phases in their order, each with its agents, how each one does and what it answered. One that began opens its conversation. */
export function ChatWorkflow({ workflow, Items }: { workflow: NonNullable<ChatTask['workflow']>; Items: DrawsItems }) {
  /** The agent whose conversation is open. */
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="wd-chat-workflow">
      {phasesOf(workflow).map(({ title, agents }, i) => (
        <section key={i} aria-label={title || 'More agents'}>
          <p className="wd-chat-workflow-phase">
            <span className="wd-chat-task-name">{title || 'More agents'}</span>
            <span className="wd-chat-quiet">{doneOf(agents)}</span>
          </p>
          <ul className="wd-chat-tasks">
            {agents.map((agent, n) => (
              <Agent
                key={n}
                agent={agent}
                Items={Items}
                open={!!agent.id && agent.id === open}
                onToggle={(id) => setOpen(id === open ? null : id)}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Agent({
  agent,
  Items,
  open,
  onToggle,
}: {
  agent: ChatWorkflowAgent;
  Items: DrawsItems;
  open: boolean;
  onToggle: (id: string) => void;
}) {
  const { id, label, is, result } = agent;
  return (
    <TaskLine
      mark={<AgentMark is={is} />}
      name={inPlain(label)}
      about={!open && result ? inPlain(result) : undefined}
      counts={agentCounts(agent)}
      open={open}
      onToggle={id ? () => onToggle(id) : undefined}
    >
      {() => id && <ChatSubagent of={{ agent: id }} Items={Items} headed={false} />}
    </TaskLine>
  );
}

const AgentMark = ({ is }: Pick<ChatWorkflowAgent, 'is'>) => (
  <span className={`wd-chat-agent-mark wd-chat-agent-${is}`}>
    {is === 'running' ? (
      <span className="wd-chat-agent-dot" />
    ) : (
      <Icon name={({ waiting: 'clock', done: 'check', failed: 'close' } as const)[is]} />
    )}
    <span className="wd-visually-hidden">{is}: </span>
  </span>
);
