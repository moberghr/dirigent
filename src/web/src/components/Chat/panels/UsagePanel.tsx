import type { ChatQueryAnswers } from '../../../../../core/chat/chat-live.js';
import { formatTokens } from '../../../../../core/usage/usage.js';
import { useChatPage, useChatPart } from '../../../hooks/use-chat-page.js';
import { asWritten } from '../../../state/chat.js';
import { modelInWords } from '../../../state/chat-panels.js';
import { timeAgo } from '../../../utils/time.js';
import { NoAnswer, Panel, useAnswer } from './Panel.js';
import { PlanLimits, useLimitsNow } from './PlanLimits.js';

type Usage = ChatQueryAnswers['usage'];

/** /usage: how much of your plan is used, and what its agent used since it started. */
export function UsagePanel() {
  const usage = useAnswer({ ask: 'usage' });
  const limits = useLimitsNow(usage.answer?.limits);
  if (usage.away || !usage.answer)
    return (
      <Panel>
        <NoAnswer of={usage} />
        {usage.away && <p className="wd-chat-quiet">The meter in the top bar has your plan&apos;s limits as they were last read.</p>}
      </Panel>
    );
  return (
    <Panel>
      <PlanLimits limits={limits} none="Its limits aren't known yet, or it has none: an account that pays by use doesn't." />
      <Since used={usage.answer} />
    </Panel>
  );
}

function Since({ used: { models, costUsd, ms } }: { used: Usage }) {
  const { name } = useChatPage();
  const about = useChatPart((chat) => chat.about);
  const dollars = (n: number | undefined) => (n === undefined ? '' : `$${n.toFixed(2)}`);
  return (
    <>
      <h3 className="wd-chat-panel-group">
        Since {name} started here{ms !== undefined && `, ${timeAgo(new Date(Date.now() - ms).toISOString())}`}
      </h3>
      {!models.length ? (
        <p className="wd-chat-quiet">Nothing was used yet.</p>
      ) : (
        <table className="wd-chat-panel-table">
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col">Read</th>
              <th scope="col">Written</th>
              <th scope="col">Price</th>
            </tr>
          </thead>
          <tbody>
            {models.map((m) => (
              <tr key={m.name}>
                <th scope="row">{asWritten(modelInWords(m.name, about?.models ?? []))}</th>
                <td>{formatTokens(m.input)}</td>
                <td>{formatTokens(m.output)}</td>
                <td>{dollars(m.costUsd)}</td>
              </tr>
            ))}
          </tbody>
          {costUsd !== undefined && models.length > 1 && (
            <tfoot>
              <tr>
                <th scope="row" colSpan={3}>
                  Together
                </th>
                <td>{dollars(costUsd)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      )}
      {models.length > 0 && (
        <p className="wd-chat-quiet">Read and written in tokens. The price is the API&apos;s list price, whatever your plan pays.</p>
      )}
    </>
  );
}
