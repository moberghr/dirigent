import { useChatPage, useChatPart } from '../../../hooks/use-chat-page.js';
import { useAppTheme } from '../../../state/appearance.js';
import { currentModel, effortName } from '../../../state/chat-status.js';
import type { ChatPanelName } from '../../../state/chat-panels.js';
import { buttonClass } from '../../../ui/index.js';
import { Panel, PickList } from './Panel.js';
import { THEMES } from './ThemePanel.js';

/** /config: what can be set from here, each with what holds now, and where the rest is. */
export function ConfigPanel() {
  const { name, openPanel } = useChatPage();
  const { choice } = useAppTheme();
  const { models, model, effort } = useChatPart((chat) => ({
    models: chat.about?.models ?? [],
    model: chat.state?.model ?? null,
    effort: chat.state?.effort ?? null,
  }));
  const now = models.find((m) => m.value === currentModel(models, model));
  const known = (value: string | null | undefined) => (value ? `Now: ${value}` : 'Not known yet');
  const picks: { id: ChatPanelName; title: string; about: string }[] = [
    { id: 'model', title: 'Model', about: known(now?.name ?? model) },
    ...(!now || now.efforts?.length ? [{ id: 'effort' as const, title: 'Effort', about: known(effort && effortName(effort)) }] : []),
    { id: 'permissions', title: 'Permission rules', about: 'What it may do without asking you' },
    { id: 'mcp', title: 'MCP servers', about: 'Programs that give it more tools' },
    { id: 'theme', title: 'Theme', about: `Dirigent's own. ${known(THEMES.find((t) => t.id === choice)?.label)}` },
  ];
  return (
    <Panel
      footer={
        <a className={buttonClass('secondary', { size: 'sm' })} href="#/settings">
          All of Dirigent&apos;s settings
        </a>
      }
    >
      <PickList label="Settings" picks={picks} onPick={(id) => openPanel({ is: id as ChatPanelName })} />
      <p className="wd-chat-quiet">{name}&apos;s own settings are changed with /config in Terminal.</p>
    </Panel>
  );
}
