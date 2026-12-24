import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import type { SessionQuestion } from '../../../../core/api-types.js';
import type { ChatAnswer, ChatAsk as Ask, ChatQuestionAnswer } from '../../../../core/chat/chat-live.js';
import type { Told } from '../../hooks/use-chat.js';
import { asWritten } from '../../state/chat.js';
import { Button, Input } from '../../ui/index.js';
import { ToolInput } from './ChatMessages.js';

interface Props {
  ask: Ask;
  onAnswer: (answer: ChatAnswer) => Promise<Told>;
}

/**
 * What its agent asks and waits on: a permission prompt (what it wants to do, Allow, Deny) or a question menu. It says so to
 * a screen reader and never takes the focus: you may be writing. While your answer is on its way nothing in it can be
 * pressed; refused, it says why and is there to be answered again, as you had filled it in.
 */
export function ChatAsk({ ask, onAnswer }: Props) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What you answered with, to give the focus back to: it went when the button was off. */
  const pressed = useRef<Element | null>(null);
  useEffect(() => {
    if (error && document.activeElement === document.body && pressed.current instanceof HTMLElement) pressed.current.focus();
  }, [error]);

  const send = async (answer: ChatAnswer): Promise<void> => {
    pressed.current = document.activeElement;
    setSending(true);
    setError(null);
    const told = await onAnswer(answer);
    if (told.ok) return; // it goes from the page; until then there is nothing more to press
    setSending(false);
    setError(told.error);
  };

  return (
    <div className="wd-chat-ask" role="group" aria-label={ask.questions ? 'A question for you' : 'A permission prompt'}>
      {ask.questions ? (
        <Questions questions={ask.questions} sending={sending} onAnswer={(answers) => void send({ askId: ask.id, answers })} />
      ) : (
        <Prompt ask={ask} sending={sending} onAnswer={(answer) => void send({ askId: ask.id, answer })} />
      )}
      {error && (
        <p className="wd-chat-bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The line that says what is asked, read out at once wherever you are. */
const Title = ({ children }: { children: ReactNode }) => (
  <p className="wd-chat-ask-title" role="alert">
    {children}
  </p>
);

function Prompt({ ask, sending, onAnswer }: { ask: Ask; sending: boolean; onAnswer: (answer: 'allow' | 'always' | 'deny') => void }) {
  const id = useId();
  const { tool = 'a tool' } = ask.request ?? {};
  const detail = asWritten(ask.request?.detail ?? '');
  /** Not on the second click of a double click: the next prompt can stand here by then, and you haven't read that one. */
  const answerWith = (answer: 'allow' | 'always' | 'deny') => (e: MouseEvent) => {
    if (e.detail < 2) onAnswer(answer);
  };
  return (
    <>
      <Title>
        {tool === 'ExitPlanMode' ? (
          'Go ahead with this plan?'
        ) : (
          <>
            Allow {tool}?<span className="wd-visually-hidden"> {detail}</span>
          </>
        )}
      </Title>
      <div className="wd-chat-ask-body">
        {ask.input !== undefined ? <ToolInput name={tool} input={ask.input} /> : <pre className="wd-chat-pre">{detail}</pre>}
      </div>
      <div className="wd-chat-ask-actions">
        <Button variant="primary" disabled={sending} onClick={answerWith('allow')}>
          Allow
        </Button>
        {ask.always && (
          <Button disabled={sending} aria-describedby={`${id}-always`} onClick={answerWith('always')}>
            Allow and don&apos;t ask again
          </Button>
        )}
        <Button disabled={sending} aria-describedby={`${id}-deny`} onClick={answerWith('deny')}>
          Deny
        </Button>
      </div>
      {ask.always && (
        <p id={`${id}-always`} className="wd-chat-quiet">
          “Allow and don&apos;t ask again” will {asWritten(ask.always)}.
        </p>
      )}
      <p id={`${id}-deny`} className="wd-chat-quiet">
        “Deny” ends its turn: then write what it should do instead.
      </p>
    </>
  );
}

/** One question as you have answered it so far. `picks` are its options' numbers, from 1. */
interface Given {
  picks: number[];
  words: string;
}
const isAnswered = (g: Given): boolean => g.picks.length > 0 || g.words.trim() !== '';

/** Every question at once, with one button for all: they are answered together. */
function Questions({
  questions,
  sending,
  onAnswer,
}: {
  questions: SessionQuestion[];
  sending: boolean;
  onAnswer: (answers: ChatQuestionAnswer[]) => void;
}) {
  const [given, setGiven] = useState<Given[]>(() => questions.map(() => ({ picks: [], words: '' })));
  const change = (i: number, to: Partial<Given>) => setGiven((all) => all.map((g, j) => (j === i ? { ...g, ...to } : g)));
  const ready = given.every(isAnswered);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!ready || sending) return;
    onAnswer(given.map(({ picks, words }) => ({ ...(picks.length ? { picks } : {}), ...(words.trim() ? { text: words.trim() } : {}) })));
  };

  return (
    <form onSubmit={submit}>
      <Title>
        {questions.length === 1 ? 'A question for you' : `${questions.length} questions for you`}
        <span className="wd-visually-hidden">: {questions[0]?.question}</span>
      </Title>
      {questions.map((q, i) => (
        <Question key={i} question={q} given={given[i]} off={sending} onChange={(to) => change(i, to)} />
      ))}
      <div className="wd-chat-ask-actions">
        <Button type="submit" variant="primary" disabled={!ready || sending}>
          Answer
        </Button>
      </div>
    </form>
  );
}

function Question({
  question: q,
  given,
  off,
  onChange,
}: {
  question: SessionQuestion;
  given: Given;
  off: boolean;
  onChange: (to: Partial<Given>) => void;
}) {
  const name = useId();
  const pick = (n: number): number[] => {
    if (!q.multiSelect) return [n];
    return given.picks.includes(n) ? given.picks.filter((p) => p !== n) : [...given.picks, n].sort((a, b) => a - b);
  };
  return (
    <fieldset className="wd-chat-question" disabled={off}>
      <legend>
        {q.question}
        {q.multiSelect && <span className="wd-chat-quiet"> Pick as many as you like.</span>}
      </legend>
      {q.options.map((o, i) => (
        <label key={i} className="wd-chat-option">
          <input
            type={q.multiSelect ? 'checkbox' : 'radio'}
            name={name}
            checked={given.picks.includes(i + 1)}
            onChange={() => onChange({ picks: pick(i + 1) })}
          />
          <span>
            {o.label}
            {o.description && <span className="wd-chat-quiet wd-chat-option-about">{o.description}</span>}
          </span>
        </label>
      ))}
      <Input
        className="wd-chat-words"
        aria-label={`Your own words: ${q.question}`}
        placeholder="Your own words, alone or beside what you pick"
        value={given.words}
        onChange={(e) => onChange({ words: e.target.value })}
      />
      {/* A radio button can't be let go of again, and your own words alone are an answer too. */}
      {!q.multiSelect && given.picks.length > 0 && (
        <Button
          variant="link"
          tone="muted"
          onClick={(e) => {
            // It goes with the pick: the focus to the option it lets go of.
            e.currentTarget.closest('fieldset')?.querySelector<HTMLInputElement>('input:checked')?.focus();
            onChange({ picks: [] });
          }}
        >
          Pick none
        </Button>
      )}
    </fieldset>
  );
}
