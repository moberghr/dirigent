import { useEffect, useRef, useState } from 'react';
import type { ChatAct } from '../../../../../core/chat/chat-live.js';
import { useChatActs, useChatPage } from '../../../hooks/use-chat-page.js';
import { asWritten } from '../../../state/chat.js';
import { serverInWords, type McpServer } from '../../../state/chat-panels.js';
import { Badge, Button } from '../../../ui/index.js';
import { NoAnswer, Panel, ToTerminal, useAnswer, useOutcome, Wrong } from './Panel.js';

/** How often it is asked again while a server is connecting, and how many times at most. */
const LOOK_AGAIN_MS = 2000;
const LOOKS = 15;

type ServerAct = Extract<ChatAct, { server: string }>;

/** /mcp: the MCP servers its agent has, how each is, and what can be done about it here. */
export function McpPanel() {
  const { name, closed } = useChatPage();
  const { act } = useChatActs();
  const asked = useAnswer({ ask: 'mcp' });
  const { answer, away, error, again } = asked;
  const { wrong, tell } = useOutcome();
  /** What is being done, or was last: a server's own line says what went wrong with it. */
  const [last, setLast] = useState<{ act: ServerAct; done: boolean } | null>(null);
  const looks = useRef(0);

  const connecting = !away && !!answer?.servers.some((s) => s.is === 'pending');
  useEffect(() => {
    if (!connecting) looks.current = 0;
    if (!connecting || looks.current >= LOOKS) return;
    const timer = setTimeout(() => {
      looks.current++;
      again();
    }, LOOK_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [connecting, answer, again]);

  if (away || !answer)
    return (
      <Panel>
        <NoAnswer of={asked} />
      </Panel>
    );

  const does = async (doing: ServerAct): Promise<void> => {
    // One at a time. The button isn't switched off for it: it would lose the keyboard.
    if (closed || (last && !last.done)) return;
    setLast({ act: doing, done: false });
    tell(null);
    const told = await act(doing);
    setLast({ act: doing, done: true });
    tell(told.ok ? null : told.error);
    again();
  };
  const { servers } = answer;
  const needSignIn = servers.filter((s) => s.is === 'needs-auth').map((s) => asWritten(s.name));

  return (
    <Panel footer={needSignIn.length > 0 && <ToTerminal />}>
      <p className="wd-chat-quiet">
        {servers.length
          ? `Programs that give ${name} more tools. Turned off, a server's tools are gone for it until you turn it on again.`
          : `${name} has no MCP servers here. They are programs that give it more tools, and are added with “claude mcp add” in a terminal.`}
      </p>
      <ul className="wd-chat-rows">
        {servers.map((s) => (
          <Server
            key={s.name}
            server={s}
            doing={last && !last.done && last.act.server === s.name ? last.act : null}
            wrong={last?.act.server === s.name ? wrong : null}
            off={!!closed}
            onDo={(a) => void does(a)}
          />
        ))}
      </ul>
      {error && <NoAnswer of={asked} />}
      {needSignIn.length > 0 && (
        <p className="wd-chat-quiet">
          You sign in to {needSignIn.join(', ')} with /mcp in Terminal. Switching stops {name} here and starts it there, in the same
          conversation.
        </p>
      )}
    </Panel>
  );
}

function Server({
  server: { name, is, tools, error },
  doing,
  wrong,
  off,
  onDo,
}: {
  server: McpServer;
  doing: ServerAct | null;
  wrong: string | null;
  off: boolean;
  onDo: (act: ServerAct) => void;
}) {
  const { words, tone } = serverInWords({ is });
  const shown = asWritten(name);
  const about = error ? asWritten(error) : tools === undefined ? null : `${tools} ${tools === 1 ? 'tool' : 'tools'}`;
  const on = is !== 'disabled';
  const toggle = on ? 'Turn off' : 'Turn on';
  // Several rows have the same buttons: a screen reader hears whose each is.
  const labelOf = (label: string) => (doing ? undefined : `${label} ${shown}`);
  return (
    <li>
      <span className="wd-chat-panel-server">
        <b>{shown}</b> <Badge kind="status" tone={tone} children={words} />
        {about && <span className="wd-chat-quiet wd-chat-rows-about">{about}</span>}
      </span>
      <span className="wd-chat-rows-actions">
        {on && is !== 'pending' && (
          <Button
            size="sm"
            disabled={off}
            aria-label={labelOf('Reconnect')}
            title="End its connection and make a new one"
            onClick={() => onDo({ do: 'mcp-reconnect', server: name })}
          >
            {doing?.do === 'mcp-reconnect' ? 'Reconnecting…' : 'Reconnect'}
          </Button>
        )}
        <Button size="sm" disabled={off} aria-label={labelOf(toggle)} onClick={() => onDo({ do: 'mcp-toggle', server: name, on: !on })}>
          {doing?.do === 'mcp-toggle' ? (doing.on ? 'Turning on…' : 'Turning off…') : toggle}
        </Button>
      </span>
      <Wrong why={wrong} />
    </li>
  );
}
