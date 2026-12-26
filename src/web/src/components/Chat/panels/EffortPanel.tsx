import { useChatPage, useChatPart } from '../../../hooks/use-chat-page.js';
import { currentModel, effortAbout, effortName } from '../../../state/chat-status.js';
import { Button } from '../../../ui/index.js';
import { Panel, PickList, useAway, useSet } from './Panel.js';

/** /effort: how hard its model thinks, for a model that can be told. */
export function EffortPanel() {
  const { name, closed, openPanel } = useChatPage();
  const set = useSet();
  const away = useAway();
  const { models, model, effort } = useChatPart((chat) => ({
    models: chat.about?.models ?? [],
    model: chat.state?.model ?? null,
    effort: chat.state?.effort ?? null,
  }));
  const now = models.find((m) => m.value === currentModel(models, model));
  const efforts = now?.efforts ?? [];
  if (away || !efforts.length)
    return (
      <Panel
        footer={
          !away && (
            <Button size="sm" onClick={() => openPanel({ is: 'model' })}>
              Pick another model
            </Button>
          )
        }
      >
        <p className="wd-chat-quiet" role="status">
          {away ?? `${now?.name ?? model ?? 'This model'} can't be told how hard to think.`}
        </p>
      </Panel>
    );
  return (
    <Panel>
      <p className="wd-chat-quiet">
        How hard {name} thinks before it answers, with {now?.name}. More takes longer and uses more tokens.
      </p>
      <PickList
        label="Efforts"
        off={!!closed}
        picks={efforts.map((e) => ({ id: e, title: effortName(e), about: effortAbout(e), on: e === effort }))}
        onPick={(value) => (value === effort ? openPanel(null) : set({ effort: value }))}
      />
    </Panel>
  );
}
