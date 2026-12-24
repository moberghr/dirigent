import { useChatPage, useChatPart } from '../../../hooks/use-chat-page.js';
import { asWritten } from '../../../state/chat.js';
import { isFound, rulesByEffect } from '../../../state/chat-panels.js';
import { modeName } from '../../../state/chat-status.js';
import { NoAnswer, NoneFound, Panel, ToTerminal, useAnswer, useFind } from './Panel.js';

/** /permissions: the rules its agent goes by, to read, and where they are changed. */
export function PermissionsPanel() {
  const { name } = useChatPage();
  const mode = useChatPart((chat) => chat.state?.mode ?? null);
  const asked = useAnswer({ ask: 'rules' });
  const all = asked.answer?.rules ?? [];
  const { words, field } = useFind(all.length);
  if (asked.away || !asked.answer)
    return (
      <Panel>
        <NoAnswer of={asked} />
      </Panel>
    );
  const found = words ? all.filter((r) => isFound(words, r.rule, r.where)) : all;
  return (
    <Panel footer={<ToTerminal />}>
      {field}
      {rulesByEffect(found).map(({ does, title, rules }) => (
        <section key={does}>
          <h3 className="wd-chat-panel-group">{title}</h3>
          <ul className="wd-chat-rows">
            {rules.map((r) => (
              <li key={`${r.rule}\n${r.where}`}>
                <code>{asWritten(r.rule)}</code>
                <span className="wd-chat-quiet">{r.where}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <NoneFound words={words} found={found.length} of={all.length} />
      <p className="wd-chat-quiet">
        {all.length ? 'For anything else' : 'There are no rules, so'} its permission mode decides{mode && ` (now “${modeName(mode)}”)`}:
        that is picked under the message box.
      </p>
      <p className="wd-chat-quiet">
        Rules are changed with /permissions in Terminal. Switching stops {name} here and starts it there, in the same conversation.
      </p>
    </Panel>
  );
}
