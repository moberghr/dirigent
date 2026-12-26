import { formatTokens } from '../../../../core/usage/usage.js';
import { useChatPage, useChatPart } from '../../hooks/use-chat-page.js';
import { useNow } from '../../hooks/use-now.js';
import { contextOf, FILLING, limitInWords, percent } from '../../state/chat-status.js';
import { Button, Ring } from '../../ui/index.js';
import { LIMITS_EVERY_MS } from './panels/PlanLimits.js';

/** How full its context is, as far as it is known (panels/ContextPanel.tsx says what fills it). */
export const useContextNow = () => {
  const { session } = useChatPage();
  return useChatPart((chat) => contextOf(chat.state, session.context));
};

/** How full its context is, in the box's foot; a click opens what fills it. Not known yet: nothing there. */
export function ChatContextRing() {
  const { panel, openPanel } = useChatPage();
  const context = useContextNow();
  if (!context) return null;
  const used = context.used / context.window;
  const open = panel?.is === 'context';
  return (
    <Button
      variant="quiet"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`Context ${percent(used)} full`}
      title={`Context: ${formatTokens(context.used)} of ${formatTokens(context.window)} tokens`}
      onClick={() => openPanel(open ? null : { is: 'context' })}
    >
      <Ring used={used} tone={used >= FILLING ? 'warn' : 'neutral'} />
      <span className="wd-chat-context-words">{percent(used)}</span>
    </Button>
  );
}

/** A limit of your plan that is nearly used up, or is: said over the box. The time in it is the clock's: one that counts down would be read out as it goes. */
export function ChatLimitLine() {
  const { openPanel, shown } = useChatPage();
  const limited = useChatPart((chat) => !!chat.state?.limits.length);
  const now = useNow(limited && shown ? LIMITS_EVERY_MS : null);
  const words = useChatPart((chat) => limitInWords(chat.state?.limits ?? [], now));
  return (
    words && (
      <div className="wd-chat-notice-line wd-chat-limit">
        <p>{words}</p>
        <Button size="sm" aria-haspopup="dialog" onClick={() => openPanel({ is: 'usage' })}>
          See usage
        </Button>
      </div>
    )
  );
}
