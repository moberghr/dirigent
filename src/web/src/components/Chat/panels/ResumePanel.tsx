import { useEffect, useState } from 'react';
import type { ChatConversation } from '../../../../../core/chat/chat-wire.js';
import type { Heard } from '../../../hooks/use-chat.js';
import { useChatActs, useChatPage, useChatPart } from '../../../hooks/use-chat-page.js';
import { ask as confirm } from '../../../state/ask.js';
import { whenInWords } from '../../../state/chat-panels.js';
import { NoAnswer, Panel, PickList, useAway, useOutcome, Wrong } from './Panel.js';

/** /resume: the other conversations of this folder, to go on in one of them. Its agent needn't run for it. */
export function ResumePanel() {
  const { name, closed, toEnd } = useChatPage();
  const { conversations, goOnIn } = useChatActs();
  const away = useAway();
  const inTerminal = useChatPart((chat) => !chat.state && chat.runs === 'terminal');
  const [heard, setHeard] = useState<Heard<ChatConversation[]> | null>(null);
  const [n, setN] = useState(0);
  const [going, setGoing] = useState(false);
  const { wrong, tell, done } = useOutcome();
  useEffect(() => {
    let gone = false;
    void conversations().then((h) => {
      if (!gone) setHeard(h);
    });
    return () => {
      gone = true;
    };
  }, [conversations, n]);

  if (!heard?.ok)
    return (
      <Panel>
        {heard ? (
          <NoAnswer
            of={{
              away: null,
              error: heard.error,
              again: () => {
                setHeard(null);
                setN(n + 1);
              },
            }}
          />
        ) : (
          <p className="wd-chat-quiet" role="status">
            Looking for its conversations…
          </p>
        )}
      </Panel>
    );

  const go = async (id: string): Promise<string | null> => {
    let r = await goOnIn(id);
    if (!r.ok && r.working) {
      const why = `${r.error[0].toUpperCase()}${r.error.slice(1)}.`;
      if (!(await confirm(why, { title: 'Go on in the other conversation anyway?', ok: 'Go on there', danger: true }))) return null;
      r = await goOnIn(id, true);
    }
    if (!r.ok) return r.error;
    done();
    toEnd();
    return null;
  };
  const pick = async (id: string): Promise<void> => {
    if (going) return;
    setGoing(true);
    tell(null);
    const why = await go(id);
    setGoing(false);
    tell(why);
  };

  const others = heard.answer.filter((c) => !c.current);
  const what = !others.length
    ? 'There is no other conversation in this folder.'
    : going
      ? 'Going on there…'
      : inTerminal
        ? away
        : `${away ? 'Your next message goes to' : `${name} stops here and goes on in`} the one you pick. This one stays as it is: you come back to it the same way.`;
  return (
    <Panel>
      <p className="wd-chat-quiet" role="status">
        {what}
      </p>
      {others.length > 0 && (
        <PickList
          label="Conversations"
          off={!!closed || going || inTerminal}
          picks={heard.answer.map(({ id, title, at, current }) => ({
            ...{ id, title, on: current, off: current },
            about: current ? 'The one you are in' : whenInWords(at),
          }))}
          onPick={(id) => void pick(id)}
        />
      )}
      <Wrong why={wrong} />
    </Panel>
  );
}
