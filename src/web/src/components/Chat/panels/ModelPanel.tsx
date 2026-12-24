import { useChatPage, useChatPart } from '../../../hooks/use-chat-page.js';
import { currentModel } from '../../../state/chat-status.js';
import { Panel, PickList, useAway, useSet } from './Panel.js';

/** /model: the models its agent can work with. */
export function ModelPanel() {
  const { name, closed, openPanel } = useChatPage();
  const set = useSet();
  const away = useAway();
  const { models, model } = useChatPart((chat) => ({ models: chat.about?.models ?? [], model: chat.state?.model ?? null }));
  const now = currentModel(models, model);
  return (
    <Panel>
      <p className="wd-chat-quiet" role="status">
        {away ??
          (models.length
            ? `The conversation stays: ${name} goes on in it with the model you pick.`
            : `${name} hasn't said which models there are.`)}
      </p>
      <PickList
        label="Models"
        off={!!closed || !!away}
        picks={models.map((m) => ({ id: m.value, title: m.name, about: m.description, on: m.value === now }))}
        onPick={(value) => (value === now ? openPanel(null) : set({ model: value }))}
      />
    </Panel>
  );
}
