import { useEffect, useState } from 'react';
import { openTerminalPath } from '../../api/panes.js';
import { useChatPage } from '../../hooks/use-chat-page.js';
import { changedInWords, folderOf } from '../../state/chat-status.js';
import { toHash } from '../../state/dashboard-route.js';
import { platformOf, revealLabel } from '../../state/terminal-links.js';
import { Button, Icon, IconButton } from '../../ui/index.js';

/** How long the folder says that it was copied. */
const COPIED_MS = 1500;

/**
 * Where you are, at the head of the conversation: the folder its agent works in, and what changed there. Its repo, branch, pull
 * request and account stand right above, in the page's header, and how many files changed on the Diff tab: not here again.
 */
export function ChatWhere() {
  const { session, say } = useChatPage();
  const folder = folderOf(session);
  const changed = session.diffStat;
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async (path: string): Promise<void> => {
    say(null);
    try {
      await navigator.clipboard.writeText(path);
      setCopied((n) => n + 1);
    } catch {
      say("The folder's path couldn't be copied.");
    }
  };
  const open = (path: string): void => {
    say(null);
    openTerminalPath(session.id, path, 'reveal').catch((err: Error) => say(`The folder couldn't be shown: ${err.message}`));
  };
  return (
    <div className="wd-chat-where">
      {folder && (
        <span className="wd-chat-where-place">
          <Button
            variant="link"
            tone="muted"
            className="wd-chat-where-folder"
            title={`Copy the folder's path: ${folder}`}
            onClick={() => void copy(folder)}
          >
            <Icon name={copied ? 'check' : 'folder'} />
            {copied ? (
              <span>Copied</span>
            ) : (
              <span className="wd-chat-where-path">
                <bdi>{folder}</bdi>
              </span>
            )}
          </Button>
          <IconButton
            icon="open"
            size="sm"
            className="wd-chat-where-open"
            label={revealLabel(platformOf(navigator.userAgent))}
            onClick={() => open(folder)}
          />
        </span>
      )}
      {changed && changed.files > 0 && (
        <a
          className="wd-chat-where-changed"
          title={`${changedInWords(changed)}. Open the diff`}
          href={toHash({ tab: 'sessions', sessionId: session.id, sessionSubTab: 'diff' })}
        >
          Changes
          {changed.added > 0 && <span className="wd-chat-where-added"> +{changed.added}</span>}
          {changed.deleted > 0 && <span className="wd-chat-where-deleted"> −{changed.deleted}</span>}
        </a>
      )}
    </div>
  );
}
