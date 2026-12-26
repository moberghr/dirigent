import type { ReactNode } from 'react';
import { useChatPage } from '../../hooks/use-chat-page.js';
import type { ChatPanelName } from '../../state/chat-panels.js';
import { ConfigPanel } from './panels/ConfigPanel.js';
import { ContextPanel } from './panels/ContextPanel.js';
import { EffortPanel } from './panels/EffortPanel.js';
import { LoginPanel } from './panels/LoginPanel.js';
import { McpPanel } from './panels/McpPanel.js';
import { ModelPanel } from './panels/ModelPanel.js';
import { PermissionsPanel } from './panels/PermissionsPanel.js';
import { ResumePanel } from './panels/ResumePanel.js';
import { RewindPanel } from './panels/RewindPanel.js';
import { ThemePanel } from './panels/ThemePanel.js';
import { UsagePanel } from './panels/UsagePanel.js';

/**
 * The terminal's menus, as a panel over the box: the one that is open. Each is a file in panels/, in the frame they share
 * (panels/Panel.tsx); which command opens which is in state/chat-panels.ts.
 */
export function ChatPanels() {
  const { panel, archived } = useChatPage();
  if (!panel || archived) return null;
  const Open = PANELS[panel.is];
  // One opened for something else (another message to go back to, other words to look for) starts anew.
  return <Open key={JSON.stringify(panel)} />;
}

const PANELS: Record<ChatPanelName, () => ReactNode> = {
  model: ModelPanel,
  effort: EffortPanel,
  context: ContextPanel,
  usage: UsagePanel,
  permissions: PermissionsPanel,
  mcp: McpPanel,
  resume: ResumePanel,
  rewind: RewindPanel,
  config: ConfigPanel,
  theme: ThemePanel,
  login: LoginPanel,
};
