import { useState } from 'react';
import { stillWrites } from '../../../../../core/chat/chat-live.js';
import type { YourMessage } from '../../../hooks/use-chat.js';
import { useChatActs, useChatPage, useChatPart } from '../../../hooks/use-chat-page.js';
import { asWritten } from '../../../state/chat.js';
import { withoutMark } from '../../../state/chat-composer.js';
import { linesBack, whenInWords } from '../../../state/chat-panels.js';
import { inPlain } from '../../../state/chat-tasks.js';
import { Button } from '../../../ui/index.js';
import { NoAnswer, Panel, PickList, useAnswer, useAway, useOutcome, Wrong } from './Panel.js';

/** /rewind: pick a message of yours, see which files would go back to before it, and only then have it done. */
export function RewindPanel() {
  const { panel } = useChatPage();
  const [picked, setPicked] = useState(panel?.is === 'rewind' ? panel.messageId : undefined);
  const yours = useChatPart((chat) => chat.yours);
  if (picked)
    return <Before key={picked} messageId={picked} message={yours.find((m) => m.id === picked)} toList={() => setPicked(undefined)} />;
  return <Messages yours={yours} onPick={setPicked} />;
}

function Messages({ yours, onPick }: { yours: YourMessage[]; onPick: (id: string) => void }) {
  const away = useAway();
  const { hasOlder, loadingOlder, loadOlder } = useChatPart((chat) => ({
    hasOlder: chat.hasOlder,
    loadingOlder: chat.loadingOlder,
    loadOlder: chat.loadOlder,
  }));
  return (
    <Panel step="pick">
      <p className="wd-chat-quiet" role="status">
        {away ??
          (yours.length
            ? 'Pick a message of yours: you then see which files go back to how they were before it. The conversation stays.'
            : 'There is no message of yours here to go back to.')}
      </p>
      <PickList
        label="Your messages"
        off={!!away}
        picks={[...yours].reverse().map((m) => ({ id: m.id, title: withoutMark(m.text), about: whenInWords(m.time) || undefined }))}
        onPick={onPick}
      />
      {hasOlder && (
        // Not `disabled` while they load: a browser takes the focus from such a button.
        <Button size="sm" className="wd-chat-panel-more" aria-disabled={loadingOlder} onClick={() => !loadingOlder && loadOlder()}>
          {loadingOlder ? 'Loading older messages…' : 'Look further back'}
        </Button>
      )}
    </Panel>
  );
}

const CHANGED = 'Nothing was put back: this has changed since you were shown it. Look at it again first.';

const filesInWords = (n: number): string => `${n} ${n === 1 ? 'file' : 'files'}`;

function Before({ messageId, message, toList }: { messageId: string; message: YourMessage | undefined; toList: () => void }) {
  const { name, closed, say } = useChatPage();
  const { act, ask } = useChatActs();
  // What it does now may change the files, and it is refused meanwhile (chat-process.ts).
  const works = useChatPart((chat) => chat.state?.work === 'working');
  const goesOn = useChatPart((chat) => stillWrites(chat.state?.tasks ?? [])?.name);
  const asked = useAnswer(
    { ask: 'rewind', messageId },
    works
      ? `${name} is working. Wait for its turn to end, or stop it: then files can be put back.`
      : goesOn !== undefined
        ? `“${inPlain(goesOn)}” still runs in the background and could change them again. Wait for it to end, or close this and stop it in its line above the message box: then files can be put back.`
        : null,
    false, // files it no longer names are not to be put back
  );
  const { wrong, tell, done } = useOutcome();
  const [doing, setDoing] = useState(false);
  const { answer, away } = asked;
  const files = !away && answer?.can ? answer.files : [];

  const putBack = async (): Promise<void> => {
    setDoing(true);
    tell(null);
    // It is told the message, not the files: only while they are still those you were shown (a turn may have gone by unheard).
    const now = await ask({ ask: 'rewind', messageId });
    const same = now.ok && JSON.stringify(now.answer) === JSON.stringify(answer);
    const told = !now.ok ? now : same ? await act({ do: 'rewind', messageId }) : { ok: false as const, error: CHANGED };
    setDoing(false);
    if (now.ok && !same) asked.again();
    if (!told.ok) return tell(told.error);
    done();
    say(told.but ? `The files are back, but ${told.but}.` : null);
  };

  return (
    <Panel
      step="look"
      footer={
        <>
          <Button size="sm" onClick={toList}>
            Pick another message
          </Button>
          {files.length > 0 && (
            // Not on the second click of a double click: other files can stand here by then, and you haven't read those.
            <Button size="sm" variant="danger" disabled={!!closed || doing} onClick={(e) => e.detail < 2 && void putBack()}>
              {doing ? 'Putting back…' : files.length === 1 ? 'Put this file back' : 'Put these files back'}
            </Button>
          )}
        </>
      }
    >
      {message && (
        <p className="wd-chat-panel-before">
          <span className="wd-chat-quiet">Before</span> <span>“{asWritten(withoutMark(message.text))}”</span>
        </p>
      )}
      {away || !answer ? (
        <NoAnswer of={asked} />
      ) : !answer.can ? (
        <p className="wd-chat-quiet">The files can&apos;t go back to there: {answer.why ?? 'it did not say why'}</p>
      ) : !files.length ? (
        <p className="wd-chat-quiet">
          {answer.stay
            ? `Nothing can be put back: what was in the ${filesInWords(answer.stay)} it changed wasn't kept.`
            : `${name} changed no file since, so there is nothing to put back.`}
        </p>
      ) : (
        <>
          {/* First, so a low window shows it with the button that does it. */}
          <p>
            {files.length === 1 ? 'This file goes back to how it was' : `These ${files.length} files go back to how they were`} before that
            message{linesBack(answer)}. What was changed in {files.length === 1 ? 'it' : 'them'} since is lost, also what you changed
            yourself.
          </p>
          <ul className="wd-chat-rows">
            {files.map((f) => (
              <li key={f}>
                <code>{asWritten(f)}</code>
              </li>
            ))}
          </ul>
          <p className="wd-chat-quiet">
            {answer.stay
              ? `${filesInWords(answer.stay)} more can't go back: what was in ${answer.stay === 1 ? 'it' : 'them'} wasn't kept. `
              : ''}
            Only what {name} wrote itself is known here, not what a command it ran has changed. The conversation stays.
          </p>
        </>
      )}
      <Wrong why={wrong} />
    </Panel>
  );
}
