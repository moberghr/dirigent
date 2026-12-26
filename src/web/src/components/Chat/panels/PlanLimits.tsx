import type { ChatLimit } from '../../../../../core/chat/chat-live.js';
import { useChatPage } from '../../../hooks/use-chat-page.js';
import { useNow } from '../../../hooks/use-now.js';
import { limitRows, limitsNow, percent } from '../../../state/chat-status.js';
import type { UsageLevel } from '../../../state/usage-view.js';

/** A limit that starts over is noticed within this. */
export const LIMITS_EVERY_MS = 60_000;

/** Those of your plan's limits that still hold. */
export function useLimitsNow(limits: readonly ChatLimit[] = []): ChatLimit[] {
  const { shown } = useChatPage();
  return limitsNow(limits, useNow(shown ? LIMITS_EVERY_MS : null));
}

/** How much of your plan is used. `none`: what stands there without a limit; absent: nothing does. */
export function PlanLimits({ limits, none }: { limits: readonly ChatLimit[]; none?: string }) {
  if (!limits.length && !none) return null;
  return (
    <section className="wd-chat-plan" aria-label="Your plan">
      <h3 className="wd-chat-panel-group">Your plan</h3>
      {limits.length ? (
        limitRows(limits, Date.now()).map(({ window, ...row }) => <Fill key={window} {...row} />)
      ) : (
        <p className="wd-chat-quiet">{none}</p>
      )}
    </section>
  );
}

/** How full something is, in words and as a bar, which says nothing more. The bar is the usage meter's. */
export function Fill({ name, words, used, level }: { name: string; words: string; used: number; level: UsageLevel }) {
  return (
    <div className="wd-chat-fill">
      <p>
        <span>{name}</span>
        <span className="wd-chat-fill-words">{words}</span>
      </p>
      <div className="wd-usage-bar" aria-hidden="true">
        <span className={`wd-usage-fill wd-usage-fill-${level}`} style={{ width: percent(used) }} />
      </div>
    </div>
  );
}
