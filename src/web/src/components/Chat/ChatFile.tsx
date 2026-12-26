import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { TerminalPathWire } from '../../../../core/api-types.js';
import { useConversation } from '../../hooks/use-conversation.js';
import { whenNear } from '../../hooks/use-near.js';
import { pathIn } from '../../state/chat-code.js';
import type { NamedFiles } from '../../state/chat-files.js';
import { DEFAULT_ROUTE, toHash } from '../../state/dashboard-route.js';

/** Where a file's link leads by itself, for a click that opens a tab of its own: the session's Code tab. */
const codeTab = (sessionId: string): string => toHash({ ...DEFAULT_ROUTE, sessionId, sessionSubTab: 'code' });

/** A plain click: the page does it. With a key held, or another button, the browser follows the link. */
const isPlain = (e: MouseEvent): boolean => e.button === 0 && !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey);

const wordsFor = ({ raw, kind }: TerminalPathWire): string => (kind === 'ambiguous' ? `Look for ${raw}` : `Open ${raw}`);

/**
 * The file a tool call is about: a link once the server says that it is there. `raw`: the path as the call was given it, with
 * its line; null while the call isn't over, and the file maybe not written. `shown`: that path as the line says it.
 */
export function FileName({ raw, shown }: { raw: string | null; shown: string }) {
  const { sessionId, files, openFile } = useConversation();
  const [is, setIs] = useState(() => {
    const was = raw && files?.known(raw);
    return was && was.kind !== 'missing' ? was : null;
  });
  const place = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!raw || !files || !place.current) return;
    let gone = false;
    const stop = whenNear(place.current, () => {
      void files.ask(raw).then((now) => {
        if (!gone && now.kind !== 'missing') setIs(now);
      });
    });
    return () => {
      gone = true;
      stop();
    };
  }, [raw, files]);

  // Its folders give way first: its name tells it.
  const name = shown.slice(shown.lastIndexOf('/') + 1);
  const words = (
    <>
      <span className="wd-chat-file-folder">{shown.slice(0, shown.length - name.length)}</span>
      <span className="wd-chat-file-name">{name}</span>
    </>
  );
  return (
    <span className="wd-chat-tool-file" ref={place}>
      {is && files ? (
        <a
          className="wd-chat-file"
          href={codeTab(sessionId)}
          title={wordsFor(is)}
          onClick={(e) => {
            if (!isPlain(e)) return;
            e.preventDefault();
            openFile(is);
          }}
        >
          {words}
        </a>
      ) : (
        // The line's button says it.
        <span aria-hidden="true">{words}</span>
      )}
    </span>
  );
}

/**
 * The files that an agent's text names, `src/a.ts:12` in it, become links. In the sanitized HTML's own elements, which React
 * leaves alone; a click on one comes to `openLinked`. Only `code`, and a link whose address the sanitizer took: those are meant
 * as a name, where a word of a sentence may only look like one.
 */
export async function linkFiles(text: HTMLElement, files: NamedFiles, sessionId: string): Promise<void> {
  const named = [...text.querySelectorAll<HTMLElement>('code, a:not([href])')].flatMap((el) => {
    const raw = el.closest('pre') || (el.tagName === 'CODE' && el.closest('a')) ? null : pathIn(el.textContent ?? '');
    return raw ? [{ el, raw }] : [];
  });
  await Promise.all(
    named.map(async ({ el, raw }) => {
      const is = await files.ask(raw);
      if (is.kind === 'missing' || !text.contains(el) || el.closest('.wd-chat-file')) return;
      const link = el instanceof HTMLAnchorElement ? el : document.createElement('a');
      link.className = 'wd-chat-file';
      link.href = codeTab(sessionId);
      link.title = wordsFor(is);
      link.dataset.raw = raw;
      if (link === el) return;
      el.replaceWith(link);
      link.append(el);
    }),
  );
}

/** A click in an agent's text, on one of the links `linkFiles` made. */
export function openLinked(e: MouseEvent, files: NamedFiles | null, open: (file: TerminalPathWire) => void): void {
  const link = (e.target as Element).closest<HTMLElement>('a.wd-chat-file');
  const is = link && files?.known(link.dataset.raw ?? '');
  if (!is || !isPlain(e)) return;
  e.preventDefault();
  open(is);
}
