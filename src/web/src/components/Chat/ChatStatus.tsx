import { useChatPage, useChatPart } from '../../hooks/use-chat-page.js';
import { useNow } from '../../hooks/use-now.js';
import { countsOn, doingInWords } from '../../state/chat-status.js';

/** The line over the box: what its agent does now, and how many of your messages wait. Always there, so nothing moves as it changes. */
export function ChatStatus() {
  const { closed, settingUp, asks, shown } = useChatPage();
  const { state, runs, heard } = useChatPart((chat) => ({ state: chat.state, runs: chat.runs, heard: chat.heard }));
  // Only to draw it again: what its agent says between two ticks is counted from then, not from the last tick.
  useNow(shown && countsOn(state) ? 1000 : null);
  // Asleep while it is switched: nothing to say of it.
  const { is, counts, aloud } = closed && !state ? { is: '' } : doingInWords({ state, runs, heard, settingUp, now: Date.now() });
  const queued = state?.queued ?? 0;
  return (
    <div className={'wd-chat-status' + (asks.length ? ' wd-chat-status-waits' : '')}>
      <p className="wd-chat-status-now" title={[is, counts].filter(Boolean).join(' · ') || undefined}>
        <span role="status" className={aloud ? 'wd-visually-hidden' : 'wd-chat-status-is'}>
          {aloud ?? is}
        </span>
        {aloud && <span className="wd-chat-status-is">{is}</span>}
        {counts && <span className="wd-chat-status-counts"> · {counts}</span>}
      </p>
      {queued > 0 && <p className="wd-chat-status-queued">{queued === 1 ? '1 message waits' : `${queued} messages wait`}</p>}
    </div>
  );
}
