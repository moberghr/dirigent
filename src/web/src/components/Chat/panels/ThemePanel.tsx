import { APP_THEMES, isAppThemeId } from '../../../../../core/settings/app-theme.js';
import { setAppTheme, useAppTheme } from '../../../state/appearance.js';
import { Panel, PickList } from './Panel.js';

/** The themes there are, as Settings lists them. */
export const THEMES = [{ id: 'system', label: 'As this computer' }, ...APP_THEMES];

/** /theme: Dirigent's own. It stays open: you see each at once, and may want another. */
export function ThemePanel() {
  const { choice } = useAppTheme();
  return (
    <Panel>
      <p className="wd-chat-quiet">For all of Dirigent, not for this session alone.</p>
      <PickList
        label="Themes"
        picks={THEMES.map((t) => ({ id: t.id, title: t.label, on: t.id === choice }))}
        onPick={(id) => isAppThemeId(id) && setAppTheme(id)}
      />
    </Panel>
  );
}
