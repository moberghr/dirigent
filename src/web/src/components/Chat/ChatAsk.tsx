import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import type { SessionQuestion } from '../../../../core/api-types.js';
import type {
  ChatAnswer,
  ChatAsk as Ask,
  ChatForm,
  ChatFormField,
  ChatFormValues,
  ChatQuestionAnswer,
} from '../../../../core/chat/chat-live.js';
import type { Told } from '../../hooks/use-chat.js';
import { asWritten, commandAsWritten } from '../../state/chat.js';
import { OF_SERVER } from '../../state/chat-items.js';
import { Button, buttonClass, Input, Select } from '../../ui/index.js';
import { ToolInput } from './ChatTool.js';

interface Props {
  ask: Ask;
  onAnswer: (answer: ChatAnswer) => Promise<Told>;
}

/**
 * What its agent asks and waits on: a permission prompt (what it wants to do, Allow, Deny), a question menu, or what an MCP
 * server wants to know. It says so to a screen reader and never takes the focus: you may be writing. While your answer is on
 * its way nothing in it can be pressed; refused, it says why and is there to be answered again, as you had filled it in.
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
    <div
      className="wd-chat-ask"
      role="group"
      aria-label={ask.form ? 'A form for you' : ask.questions ? 'A question for you' : 'A permission prompt'}
    >
      {ask.form ? (
        <Form
          form={ask.form}
          sending={sending}
          onAnswer={(form) => void send({ askId: ask.id, form })}
          onDecline={() => void send({ askId: ask.id, decline: true })}
        />
      ) : ask.questions ? (
        <Questions questions={ask.questions} sending={sending} onAnswer={(answers) => void send({ askId: ask.id, answers })} />
      ) : (
        <Prompt
          ask={ask}
          sending={sending}
          onAnswer={(answer, words) => void send({ askId: ask.id, answer, ...(words ? { words } : {}) })}
        />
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

/** What it is about. It scrolls by itself, so its answers stay in view under it, and a shade says that there is more (chat-messages.css). */
const Body = ({ children }: { children: ReactNode }) => (
  <div className="wd-chat-ask-body">
    <div className="wd-chat-ask-scroll">
      <div className="wd-chat-ask-text">{children}</div>
    </div>
  </div>
);

/** The second click of a double click: the next thing it asks can stand here by then, and you haven't read that one. */
const isSecond = (e: MouseEvent): boolean => e.detail > 1;
/** For what does by itself what a click on it does: a form's button, a link. */
const notTheSecond = (e: MouseEvent): void => {
  if (isSecond(e)) e.preventDefault();
};

/** What the answers to a prompt are called: a call is allowed, a plan is gone ahead with. */
const TOOL_WORDS = {
  allow: 'Allow',
  always: "Allow and don't ask again",
  deny: 'Deny',
  instead: 'Deny and say what to do instead',
  what: 'What it should do instead',
  send: 'Deny and send',
};
const PLAN_WORDS: typeof TOOL_WORDS = {
  allow: 'Go ahead',
  always: "Go ahead and don't ask again",
  deny: 'Not yet',
  instead: 'Say what to change',
  what: 'What it should change in the plan',
  send: 'Send it back',
};

function Prompt({
  ask,
  sending,
  onAnswer,
}: {
  ask: Ask;
  sending: boolean;
  onAnswer: (answer: 'allow' | 'always' | 'deny', words?: string) => void;
}) {
  const id = useId();
  /** What it should do instead; null: you don't say. */
  const [instead, setInstead] = useState<string | null>(null);
  const { tool = 'a tool' } = ask.request ?? {};
  const words = tool === 'ExitPlanMode' ? PLAN_WORDS : TOOL_WORDS;
  const detail = commandAsWritten(ask.request?.detail ?? '');
  const [, server, its] = OF_SERVER.exec(tool) ?? [];
  const answerWith = (answer: 'allow' | 'always' | 'deny') => (e: MouseEvent) => {
    if (!isSecond(e)) onAnswer(answer);
  };
  return (
    <>
      <Title>
        {tool === 'ExitPlanMode' ? (
          'Go ahead with this plan?'
        ) : (
          <>
            Allow {server ? <span title={tool}>{asWritten(`${its} of the MCP server ${server}`)}</span> : asWritten(tool)}?
            <span className="wd-visually-hidden"> {detail}</span>
          </>
        )}
        {ask.why && <span className="wd-chat-quiet wd-chat-ask-why">{asWritten(ask.why)}</span>}
      </Title>
      <Body>{ask.input !== undefined ? <ToolInput name={tool} input={ask.input} /> : <pre className="wd-chat-pre">{detail}</pre>}</Body>
      <div className="wd-chat-ask-actions">
        <Button wrap variant="primary" disabled={sending} onClick={answerWith('allow')}>
          {words.allow}
        </Button>
        {ask.always && (
          <Button wrap disabled={sending} aria-describedby={`${id}-always`} onClick={answerWith('always')}>
            {words.always}
          </Button>
        )}
        <Button wrap disabled={sending} aria-describedby={`${id}-deny`} onClick={answerWith('deny')}>
          {words.deny}
        </Button>
        <Button
          wrap
          variant="quiet"
          disabled={sending}
          aria-expanded={instead !== null}
          onClick={() => setInstead(instead === null ? '' : null)}
        >
          {words.instead}
        </Button>
      </div>
      {instead !== null && (
        <form
          className="wd-chat-ask-instead"
          // In a low window the card scrolls: the focus alone brings the field into view, not its button.
          ref={(form) => form?.scrollIntoView?.({ block: 'nearest' })}
          onSubmit={(e) => {
            e.preventDefault();
            if (instead.trim() && !sending) onAnswer('deny', instead.trim());
          }}
        >
          <Input
            autoFocus
            aria-label={words.what}
            placeholder={words.what}
            value={instead}
            disabled={sending}
            onChange={(e) => setInstead(e.target.value)}
          />
          <Button type="submit" disabled={sending || !instead.trim()}>
            {words.send}
          </Button>
        </form>
      )}
      <p className="wd-chat-quiet">
        {ask.always && (
          <span id={`${id}-always`}>
            “{words.always}” will {asWritten(ask.always)}.{' '}
          </span>
        )}
        <span id={`${id}-deny`}>“{words.deny}” ends its turn.</span>
      </p>
    </>
  );
}

// ---- What an MCP server asks ----

/** Its message, its labels and its link are the server's own words: text only, and the link shown whole, opened by your click alone. */
function Form({
  form,
  sending,
  onAnswer,
  onDecline,
}: {
  form: ChatForm;
  sending: boolean;
  onAnswer: (values: ChatFormValues) => void;
  onDecline: () => void;
}) {
  const fields = 'fields' in form ? form.fields : [];
  const [values, setValues] = useState<ChatFormValues>(() => firstValues(fields));
  const ready = fields.every((f) => !f.required || isFilled(values[f.key]));
  const link = 'url' in form ? form.url : null;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !sending) onAnswer(filled(fields, values));
      }}
    >
      <Title>
        The MCP server {asWritten(form.server)} {link === null ? 'asks you something' : 'asks you to open a page'}
      </Title>
      <Body>
        <p className="wd-chat-ask-message">{asWritten(form.message)}</p>
        {link !== null && <code className="wd-chat-path">{asWritten(link)}</code>}
        {fields.map((f) => (
          <FormField
            key={f.key}
            field={f}
            value={values[f.key]}
            off={sending}
            onChange={(v) => setValues((all) => ({ ...all, [f.key]: v }))}
          />
        ))}
      </Body>
      <div className="wd-chat-ask-actions">
        {link !== null && /^https?:\/\//i.test(link) && (
          <a className={buttonClass('primary')} href={link} target="_blank" rel="noopener noreferrer" onClick={notTheSecond}>
            Open the page
          </a>
        )}
        <Button type="submit" variant={link === null ? 'primary' : 'secondary'} disabled={!ready || sending} onClick={notTheSecond}>
          {link === null ? 'Send' : 'Done there'}
        </Button>
        <Button
          disabled={sending}
          onClick={(e) => {
            if (!isSecond(e)) onDecline();
          }}
        >
          Decline
        </Button>
      </div>
    </form>
  );
}

const NOTHING: Record<ChatFormField['is'], string | boolean | string[]> = { text: '', number: '', 'yes-no': false, pick: '', picks: [] };
const firstValues = (fields: ChatFormField[]): ChatFormValues => Object.fromEntries(fields.map((f) => [f.key, f.first ?? NOTHING[f.is]]));
const isFilled = (v: ChatFormValues[string]): boolean => (Array.isArray(v) || typeof v === 'string' ? v.length > 0 : true);
/** What was left empty isn't sent; a number goes as one. */
const filled = (fields: ChatFormField[], values: ChatFormValues): ChatFormValues =>
  Object.fromEntries(
    fields.filter((f) => isFilled(values[f.key])).map((f) => [f.key, f.is === 'number' ? Number(values[f.key]) : values[f.key]]),
  );

function FormField({
  field: { is, label, about, required, options = [] },
  value,
  off,
  onChange,
}: {
  field: ChatFormField;
  value: ChatFormValues[string];
  off: boolean;
  onChange: (value: ChatFormValues[string]) => void;
}) {
  const id = useId();
  const name = (
    <>
      {asWritten(label)}
      {!required && is !== 'yes-no' && <span className="wd-chat-quiet"> (can be left empty)</span>}
      {about && <span className="wd-chat-quiet wd-chat-option-about">{asWritten(about)}</span>}
    </>
  );
  if (is === 'yes-no' || is === 'picks') {
    const picked = Array.isArray(value) ? value : [];
    const boxes =
      is === 'yes-no'
        ? [{ key: id, on: value === true, words: name, to: value !== true }]
        : options.map((o) => ({
            key: o.value,
            on: picked.includes(o.value),
            words: asWritten(o.label),
            to: picked.includes(o.value) ? picked.filter((v) => v !== o.value) : [...picked, o.value],
          }));
    return (
      <fieldset className="wd-chat-question" disabled={off}>
        {is === 'picks' && <legend>{name}</legend>}
        {boxes.map((b) => (
          <label key={b.key} className="wd-chat-option">
            <input type="checkbox" checked={b.on} onChange={() => onChange(b.to)} />
            <span>{b.words}</span>
          </label>
        ))}
      </fieldset>
    );
  }
  return (
    <div className="wd-chat-question">
      <label htmlFor={id}>{name}</label>
      {is === 'pick' ? (
        <Select
          id={id}
          className="wd-chat-words"
          value={String(value)}
          disabled={off}
          required={required}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">Pick one…</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {asWritten(o.label)}
            </option>
          ))}
        </Select>
      ) : (
        <Input
          id={id}
          type={is === 'number' ? 'number' : 'text'}
          step={is === 'number' ? 'any' : undefined}
          className="wd-chat-words"
          value={String(value)}
          disabled={off}
          required={required}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

// ---- A question menu ----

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
        <span className="wd-visually-hidden">: {asWritten(questions[0]?.question ?? '')}</span>
      </Title>
      <Body>
        {questions.map((q, i) => (
          <Question key={i} question={q} given={given[i]} off={sending} onChange={(to) => change(i, to)} />
        ))}
      </Body>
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
        {asWritten(q.question)}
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
            {asWritten(o.label)}
            {o.description && <span className="wd-chat-quiet wd-chat-option-about">{asWritten(o.description)}</span>}
          </span>
        </label>
      ))}
      <Input
        className="wd-chat-words"
        aria-label={`Your own words: ${asWritten(q.question)}`}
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
