import { useMemo, useRef, useState, type ReactNode } from 'react';
import { stripAnsi } from '../../../../core/chat/chat-view.js';
import { useChatPage, useChatPart } from '../../hooks/use-chat-page.js';
import { useConversation } from '../../hooks/use-conversation.js';
import { asWritten, commandAsWritten } from '../../state/chat.js';
import { colouredCode, colouredLines, languageOf } from '../../state/chat-code.js';
import {
  callWords,
  changesOf,
  editsIn,
  isObj,
  linesOf,
  resultState,
  runWords,
  type Call,
  type CallState,
  type Changes,
  type Step,
  type TextEdit,
} from '../../state/chat-items.js';
import { stateBeside, taskOfCall } from '../../state/chat-tasks.js';
import { DEFAULT_ROUTE, toHash } from '../../state/dashboard-route.js';
import { Button, buttonClass, Icon, type IconName } from '../../ui/index.js';
import { leavesOut } from '../Markdown.js';
import { FileName } from './ChatFile.js';
import { ChatCallOutput, ChatCallTask } from './ChatTask.js';
import { ItsText, When } from './ChatText.js';

/**
 * A tool call in the conversation: one quiet line that says what it did ("Edited `src/a.ts` +12 −3"), and what it was given and
 * gave once you open it. All of that is text an agent or a tool wrote: shown as text, with its terminal codes taken out.
 * `agent` draws what the subagent it started did.
 */
export function ToolCall({
  call,
  state: told,
  agent,
}: {
  call: Call;
  state: CallState;
  agent: (toolId: string, started: StartedAgent) => ReactNode;
}) {
  const { sessionId, roots, files } = useConversation();
  const { id, name, input, result, time } = call;
  // An archived session isn't followed: nothing is heard there, and nothing runs.
  const { archived } = useChatPage();
  const state = useChatPart((chat) => (told === 'background' && id ? stateBeside({ ...chat, heard: chat.heard || archived }, id) : told));
  const words = useMemo(() => callWords(name, input, state, roots), [name, input, state, roots]);
  const changes = changesOf(name, input);
  /** It runs, or went on beside the turn: more is known of it than its result. */
  const started = !!id && (state === 'running' || !!result?.background);
  const isOver = state !== 'running' && state !== 'waiting';
  const startsAgent = SUBAGENTS.includes(name);
  const answered = startsAgent && result && resultState(result) === 'done';
  const how = (
    <>
      {words.where && (
        <>
          {' '}
          <span className="wd-chat-tool-where">
            in <code>{words.where}</code>
          </span>
        </>
      )}
      {changes && (
        <>
          {' '}
          <Changed {...changes} />
        </>
      )}{' '}
      {started ? <StartedState toolId={id} state={state} /> : <State is={state} />}
    </>
  );
  return (
    <Fold
      icon={words.icon}
      title={isObj(input) && typeof input.description === 'string' ? `${name}: ${asWritten(input.description)}` : name}
      label={
        <>
          {/* The spaces aren't drawn: they are for who hears the line, or looks for its words. */}
          <span className="wd-chat-tool-verb">{words.verb}</span>
          {/* A file is a link of its own beside it: here only its words, for who hears the button's name. */}
          {words.object && (
            <>
              {' '}
              <About words={words.object} code={words.code} hidden={!!words.file} />
            </>
          )}
          {!words.file && how}
        </>
      }
      beside={
        <>
          {words.file && <FileName raw={isOver ? placeIn(words.file, input) : null} shown={words.object} />}
          {words.file && how}
          {started && <ChatCallTask toolId={id} />}
          <When time={time} />
        </>
      }
    >
      {() => (
        <>
          <ToolInput name={name} input={startsAgent ? besideAgent(input) : withoutUsual(name, input)} />
          {changes && files && (
            <p className="wd-chat-quiet">
              <a className={buttonClass('link')} href={toHash({ ...DEFAULT_ROUTE, sessionId, sessionSubTab: 'diff' })}>
                See all changes in the Diff tab
              </a>
            </p>
          )}
          {id && startsAgent && agent(id, { ...startedOf(input), ...(answered && { answer: result.text }) })}
          {started && <ChatCallOutput toolId={id} />}
          {result && !(id && answered) && <Output text={result.text} isError={resultState(result) === 'failed'} />}
        </>
      )}
    </Fold>
  );
}

/** The tools that start a subagent. */
const SUBAGENTS = ['Agent', 'Task'];

/** What the call that started one says of a subagent: its conversation may be gone, and its agent knows only the last few. */
export interface StartedAgent {
  type?: string;
  prompt?: string;
  /** What it answered; '': it only began. */
  answer?: string;
}

/** What it is called and was asked: said over its conversation (`agent`), and what it is for in the call's own line. */
const startedOf = (input: unknown): StartedAgent => {
  const field = (key: string) => (isObj(input) && typeof input[key] === 'string' ? asWritten(input[key]) : undefined);
  return { type: field('subagent_type'), prompt: field('prompt') };
};
/** The rest of what it was given. That it went on in the background, its line says. */
const besideAgent = (input: unknown): unknown => {
  if (!isObj(input)) return input;
  const rest = Object.entries(input).filter(([key]) => !['subagent_type', 'prompt', 'description', 'run_in_background'].includes(key));
  return rest.length ? Object.fromEntries(rest) : undefined;
};

/** What a tool does anyway (Claude Code's own, 2.1.358): to be given it says nothing. */
const USUAL: Record<string, Record<string, unknown>> = {
  Bash: { run_in_background: false, dangerouslyDisableSandbox: false, timeout: 120_000 },
  Edit: { replace_all: false },
  ToolSearch: { max_results: 5 },
};
USUAL.PowerShell = USUAL.Bash;
/** What a call that was made was given, but for that. Never of one you are asked about: there you see all of it. */
function withoutUsual(name: string, input: unknown): unknown {
  if (!isObj(input) || !Object.hasOwn(USUAL, name)) return input;
  // In the background a command may run for longer, unless it is told.
  const says = (key: string) => key === 'timeout' && input.run_in_background === true;
  return Object.fromEntries(Object.entries(input).filter(([key, v]) => says(key) || USUAL[name][key] !== v));
}

/** A file, with the line it was read from: its link leads there. */
const placeIn = (file: string, input: unknown): string =>
  isObj(input) && typeof input.offset === 'number' && input.offset > 1 ? `${file}:${input.offset}` : file;

/** What it did it to. */
const About = ({ words, code, hidden }: { words: string; code: boolean; hidden: boolean }) => {
  if (hidden) return <span className="wd-visually-hidden">{words}</span>;
  return code ? <code className="wd-chat-tool-about">{words}</code> : <span className="wd-chat-tool-about">{words}</span>;
};

const STATE_WORDS: Record<CallState, string> = {
  running: 'running',
  background: 'in the background',
  waiting: 'waits for you',
  done: 'done',
  failed: 'failed',
  denied: 'denied',
  stopped: 'stopped',
  none: 'no result',
};

/** How a call goes. That it runs or is done, its verb says too: seen are only a dot, or nothing. `told`: something beside it says so. */
function State({ is, told = false }: { is: CallState; told?: boolean }) {
  const seen = !told && is !== 'done' && is !== 'running';
  return (
    <span className={`wd-chat-tool-state wd-chat-tool-${is}`} aria-hidden={told || undefined}>
      {!told && (is === 'running' || is === 'background') && <span className="wd-chat-tool-dot" />}
      <span className={seen ? undefined : 'wd-visually-hidden'}>{STATE_WORDS[is]}</span>
    </span>
  );
}

/** Of one whose agent still says how it stands (`ChatCallTask`): not said twice. */
const StartedState = ({ toolId, state }: { toolId: string; state: CallState }) => (
  <State is={state} told={useChatPart((chat) => !!taskOfCall(chat.state?.tasks, toolId))} />
);

/** "+12 −3", without the one that is none. */
const Changed = ({ added, removed }: Changes) => (
  <span className="wd-chat-changed">
    {added > 0 && <span className="wd-diffstat-add">+{added}</span>}
    {removed > 0 && <span className="wd-diffstat-del">−{removed}</span>}
  </span>
);

/** Several calls that are done, in one line: "Read 4 files, searched 2 times". Open, each has its own line again. */
export function CallRun({ steps, children }: { steps: readonly Step[]; children: () => ReactNode }) {
  const { roots } = useConversation();
  const did = useMemo(() => runWords(steps, roots), [steps, roots]);
  return (
    <Fold
      icon={did.length === 1 ? did[0].icon : 'list'}
      className="wd-chat-run"
      label={
        <span className="wd-chat-run-words">
          {did.map((d, i) => (
            <span key={i}>
              {i > 0 && ', '}
              {d.words}
              {d.object && <> {d.code ? <code>{d.object}</code> : d.object}</>}
              {d.changes && (
                <>
                  {' '}
                  <Changed {...d.changes} />
                </>
              )}
            </span>
          ))}
        </span>
      }
      beside={<When time={steps.at(-1)?.item.time} />}
    >
      {children}
    </Fold>
  );
}

/** A result whose call is further up than what is loaded. */
export const LostResult = ({ state, children }: { state: CallState; children: () => ReactNode }) => (
  <Fold
    label={
      <>
        <span className="wd-chat-tool-verb">Result</span> <span className="wd-chat-tool-where">of a call further up</span>{' '}
        <State is={state} />
      </>
    }
  >
    {children}
  </Fold>
);

/** A line that unfolds on a click, wherever on it; what is `beside` its words may be pressed by itself. Its body isn't made, nor in the page, until then. */
export function Fold({
  icon,
  label,
  beside,
  title,
  className,
  children,
}: {
  /** What it is about, in the place of the sign that it unfolds, which is there once you point at it. */
  icon?: IconName;
  label: ReactNode;
  beside?: ReactNode;
  title?: string;
  className?: string;
  children: () => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={className}>
      <div className="wd-chat-row">
        <Button variant="link" tone="inherit" className="wd-chat-fold" aria-expanded={open} title={title} onClick={() => setOpen(!open)}>
          <span className={'wd-chat-fold-mark' + (icon ? ' wd-chat-fold-mark-of' : '')}>
            {icon && <Icon name={icon} />}
            <Icon name={open ? 'chevron-down' : 'chevron-right'} />
          </span>
          {label}
        </Button>
        {beside}
      </div>
      {open && <div className="wd-chat-fold-body">{children()}</div>}
    </div>
  );
}

/** How much of a long text stands there until you ask for all of it. */
const LINES_SHOWN = 20;
const CHARS_SHOWN = 4000;

/** What a tool or a command printed: text in a box of its own. */
export function Output({ text, isError }: { text: string; isError: boolean }) {
  const [all, setAll] = useState(false);
  const box = useRef<HTMLPreElement>(null);
  const clean = useMemo(() => stripAnsi(text), [text]);
  if (!clean.trim()) return <p className="wd-chat-quiet">It printed nothing.</p>;
  const start = clean.split('\n', LINES_SHOWN).join('\n').slice(0, CHARS_SHOWN);
  const lines = clean.split('\n').length;
  return (
    <div>
      <pre className={'wd-chat-pre' + (isError ? ' wd-chat-pre-bad' : '')} ref={box} tabIndex={-1}>
        {all ? clean : start}
      </pre>
      {!all && start.length < clean.length && (
        <Button
          variant="link"
          aria-expanded={false}
          onClick={() => {
            // It goes: the focus to what it shows.
            box.current?.focus({ preventScroll: true });
            setAll(true);
          }}
        >
          Show all {lines > LINES_SHOWN ? `${lines} lines` : `${clean.length} characters`}
        </Button>
      )}
    </div>
  );
}

/**
 * A tool call's input, readable: a command, a path, old and new text; what is left field by field, a text as it is and
 * anything else as JSON. All of it is there, in the order it is in (`asWritten`): what you allow is what you see. So a plan is
 * Markdown only while that shows the whole of it (`leavesOut`). Used by the tool card and by ChatAsk.
 */
export function ToolInput({ name, input }: { name: string; input: unknown }) {
  if (input === undefined) return null;
  if (!isObj(input)) return <pre className="wd-chat-pre">{asWritten(JSON.stringify(input, null, 2))}</pre>;
  const rest = { ...input };
  /** A field that is text, out of what is left. */
  const take = (key: string): string | null => {
    const v = rest[key];
    if (typeof v !== 'string') return null;
    delete rest[key];
    return v;
  };
  const plan = name === 'ExitPlanMode' ? take('plan') : null;
  const command = take('command');
  const description = take('description');
  const file = take('file_path') ?? take('notebook_path');
  const lang = file === null ? null : languageOf(file);
  const edits = takeEdits(rest);
  const content = file !== null ? take('content') : null;
  return (
    <div className="wd-chat-input">
      {plan !== null && (leavesOut(plan) ? <pre className="wd-chat-pre">{asWritten(plan)}</pre> : <ItsText source={asWritten(plan)} />)}
      {command !== null && <Code text={commandAsWritten(command)} lang="bash" />}
      {description && <p className="wd-chat-quiet">{asWritten(description)}</p>}
      {file !== null && <code className="wd-chat-path">{asWritten(file)}</code>}
      {edits.map((e, i) => (
        <Edit key={i} {...e} lang={lang} />
      ))}
      {content !== null && <Code text={content} lang={lang} />}
      {Object.entries(rest).map(([key, v]) => (
        <div key={key}>
          <span className="wd-chat-quiet">{asWritten(key)}</span>
          <pre className="wd-chat-pre">{asWritten(typeof v === 'string' ? v : JSON.stringify(v, null, 2))}</pre>
        </div>
      ))}
    </div>
  );
}

/** Code, in its colours where its language is known. */
function Code({ text, lang }: { text: string; lang: string | null }) {
  const shown = asWritten(text);
  const html = useMemo(() => colouredCode(shown, lang), [shown, lang]);
  if (html === null) return <pre className="wd-chat-pre">{shown}</pre>;
  return <pre className="wd-chat-pre" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** An edit's texts, out of what is left; none when they aren't all there: they are shown as they came. */
function takeEdits(rest: Record<string, unknown>): TextEdit[] {
  const edits = editsIn(rest);
  if (!edits) return [];
  if (typeof rest.old_string === 'string') {
    delete rest.old_string;
    delete rest.new_string;
  } else delete rest.edits;
  return edits;
}

const MARKS = { added: '+ ', removed: '- ', same: '  ' };
const LINE_CLASS = { added: 'wd-chat-line-added', removed: 'wd-chat-line-removed', same: 'wd-chat-line' };

function Edit({ before, after, lang }: TextEdit & { lang: string | null }) {
  const parts = useMemo(() => {
    const [was, is] = [asWritten(before), asWritten(after)];
    // Each text coloured as a whole: a line by itself doesn't say that it stands in a comment.
    const colours = { was: colouredLines(was.split('\n'), lang), is: colouredLines(is.split('\n'), lang) };
    const at = { was: 0, is: 0 };
    return linesOf({ before: was, after: is }).map((p) => {
      const from = p.is === 'removed' ? 'was' : 'is';
      const html = colours[from]?.slice(at[from], at[from] + p.lines.length);
      if (p.is !== 'added') at.was += p.lines.length;
      if (p.is !== 'removed') at.is += p.lines.length;
      return { ...p, html };
    });
  }, [before, after, lang]);
  return (
    <pre className="wd-chat-pre">
      {parts.map((p, i) => {
        const inLines = (lines: string[]) => lines.map((l) => MARKS[p.is] + l).join('\n');
        return p.html?.length === p.lines.length ? (
          <span key={i} className={LINE_CLASS[p.is]} dangerouslySetInnerHTML={{ __html: inLines(p.html) }} />
        ) : (
          <span key={i} className={LINE_CLASS[p.is]}>
            {inLines(p.lines)}
          </span>
        );
      })}
    </pre>
  );
}
