import { useEffect, useRef } from 'react';
import { formatTokens } from '../../../../../core/usage/usage.js';
import { useChatActs, useChatPage, useChatPart } from '../../../hooks/use-chat-page.js';
import { asWritten } from '../../../state/chat.js';
import { FILLING, partsInWords, percent } from '../../../state/chat-status.js';
import { Button } from '../../../ui/index.js';
import { useContextNow } from '../ChatContext.js';
import { NoAnswer, Panel, useAnswer } from './Panel.js';
import { Fill, PlanLimits, useLimitsNow } from './PlanLimits.js';

/** /context, and a click on the ring: how full its context is and what fills it, Compact now, and how much of your plan is used. */
export function ContextPanel() {
  const { name, closed, openPanel, toBox, toEnd } = useChatPage();
  const { send } = useChatActs();
  const { working, compacting } = useChatPart(({ state }) => ({
    working: state?.work === 'working',
    compacting: state?.doing?.is === 'compacting',
  }));
  const known = useContextNow();
  const fills = useAnswer({ ask: 'context' });
  const { answer, again } = fills;
  // A reply came while this is open: what fills it is another then.
  const used = known?.used;
  const asked = useRef(used);
  useEffect(() => {
    if (asked.current !== used) again();
    asked.current = used;
  }, [used, again]);

  // As its agent said last; asked for when it hasn't yet.
  const said = useLimitsNow(useChatPart((chat) => chat.state?.limits));
  const usage = useAnswer({ ask: 'usage' }, said.length ? 'It said so by itself.' : null);
  const toldNow = useLimitsNow(usage.answer?.limits);

  // The ring's own number: the two never say something else.
  const context = known ?? answer;
  const full = context ? context.used / context.window : 0;
  const compact = (): void => {
    send({ text: '/compact', pictures: [] });
    openPanel(null);
    toBox();
    toEnd();
  };
  return (
    <Panel>
      {context && (
        <Fill
          name={`${formatTokens(context.used)} of ${formatTokens(context.window)} tokens`}
          words={`${percent(full)} full`}
          used={full}
          level={full >= FILLING ? 'warn' : 'ok'}
        />
      )}
      <div className="wd-chat-compact">
        <p className="wd-chat-quiet">
          Compacting makes room: {name} goes on with a summary of what was said so far. You still see all of it here.
          {answer?.compactAt ? ` It does that by itself at ${formatTokens(answer.compactAt)} tokens.` : ''}
        </p>
        <Button size="sm" disabled={!!closed || compacting} title={closed ?? undefined} onClick={compact}>
          {compacting ? 'Compacting…' : working ? 'Compact after this turn' : 'Compact now'}
        </Button>
      </div>
      {answer && (
        <table className="wd-chat-panel-table" aria-label="What fills it">
          <tbody>
            {partsInWords(answer.parts, answer.window).map((p) => (
              <tr key={p.name} className={p.room ? 'wd-chat-panel-table-room' : undefined}>
                <th scope="row">{asWritten(p.name)}</th>
                <td>{p.tokens}</td>
                <td>{p.share}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {(!answer || fills.error) && <NoAnswer of={fills} />}
      <PlanLimits limits={said.length ? said : toldNow} />
    </Panel>
  );
}
