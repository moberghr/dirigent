import { useChatPage } from '../../../hooks/use-chat-page.js';
import { currentAccount } from '../../../state/accounts.js';
import { buttonClass } from '../../../ui/index.js';
import { Panel, ToTerminal } from './Panel.js';

/** /login and /logout: nobody signs in from Chat. Which account this is, and where each thing is done. */
export function LoginPanel() {
  const { name, session } = useChatPage();
  return (
    <Panel
      footer={
        <>
          <ToTerminal />
          <a className={buttonClass('secondary', { size: 'sm' })} href="#/accounts">
            Open Accounts
          </a>
        </>
      }
    >
      <p>
        This session runs on the account <b>{currentAccount(session)}</b>.
      </p>
      <dl className="wd-chat-panel-places">
        <dt>Sign in, sign out, or add an account</dt>
        <dd className="wd-chat-quiet">On Dirigent&apos;s Accounts page, for every session on that account.</dd>
        <dt>Move this session to another account</dt>
        <dd className="wd-chat-quiet">
          Not possible while it is in Chat. Switch it to Terminal, pick Claude account… in the session&apos;s ⋯ menu, then switch it back.
          Switching stops {name} here and starts it there, in the same conversation.
        </dd>
      </dl>
    </Panel>
  );
}
