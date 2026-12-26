import { useCallback, useEffect, useRef, useState } from 'react';
import { actOnMessageHolds, fetchMessageHolds } from '../../api/client.js';
import { useSse } from '../../api/events.js';
import type { MessageHoldsWire } from '../../../../core/api-types.js';

/**
 * Under a session's header while messages between it and another session are held: its agent and the other's wrote
 * to each other with no file changed, so Dirigent stopped delivering (core/sessions/message-threads.ts). Shown on both
 * sessions' pages; you read what waits and Release it (delivered in order) or Drop it.
 *
 * The texts are agents': drawn as text, never as HTML or Markdown.
 */
export function HeldMessagesStrip({ sessionId }: { sessionId: string }) {
  const [wire, setWire] = useState<MessageHoldsWire | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** Why the list could not be read: gone with the next read that works. */
  const [readError, setReadError] = useState<string | null>(null);
  /** What went wrong with Release or Drop, by pair: shown under that pair only. */
  const [actError, setActError] = useState<Record<string, string>>({});
  const request = useRef(0);
  const reload = useCallback(() => {
    const n = ++request.current;
    fetchMessageHolds().then(
      (w) => {
        if (n !== request.current) return;
        setWire(w);
        setReadError(null);
      },
      (e: Error) => {
        if (n === request.current) setReadError(e.message);
      },
    );
  }, []);
  useEffect(reload, [reload]);
  useSse('/events', { events: { 'message-holds-changed': reload } });

  const pairs = (wire?.holds ?? []).filter((h) => h.a === sessionId || h.b === sessionId);
  const unread = readError && <div className="wd-held wd-held-error">Held messages could not be read: {readError}</div>;
  if (!pairs.length) return unread || null;

  const nameOf = (id: string) => (id === sessionId ? 'this session' : (wire?.labels[id] ?? 'a session that is gone'));
  const act = (kind: 'release' | 'drop', a: string, b: string) => {
    const key = `${a}|${b}`;
    const say = (text: string | null) => setActError(({ [key]: _was, ...rest }) => (text ? { ...rest, [key]: text } : rest));
    setBusy(key);
    say(null);
    actOnMessageHolds(kind, a, b)
      .then((r) => {
        // Handed over with something to say (its agent could not be started), or some still held.
        if (r.left) say(`${r.left} still held: ${r.error ?? 'not sent'}`);
        else if (r.error) say(r.error);
      })
      .catch((e: Error) => say(e.message))
      .finally(() => {
        setBusy(null);
        reload();
      });
  };

  return (
    <>
      {unread}
      {pairs.map((h) => {
        const other = h.a === sessionId ? h.b : h.a;
        const n = h.messages.length;
        const key = `${h.a}|${h.b}`;
        return (
          <div key={key} className="wd-held" role="status">
            <div className="wd-held-head">
              <span className="wd-held-label">Held</span>
              <span className="wd-held-text">
                {n} {n === 1 ? 'message' : 'messages'} between this session and {nameOf(other)}: their agents wrote to each other with no
                file changed.
              </span>
              <button
                type="button"
                className="wd-btn-secondary wd-held-btn"
                disabled={busy !== null}
                onClick={() => act('release', h.a, h.b)}
              >
                Release
              </button>
              <button type="button" className="wd-btn-secondary wd-held-btn" disabled={busy !== null} onClick={() => act('drop', h.a, h.b)}>
                Drop
              </button>
            </div>
            <ol className="wd-held-list">
              {h.messages.map((m) => (
                <li key={m.id}>
                  <span className="wd-held-from">
                    {nameOf(m.from)} → {nameOf(m.to)}
                  </span>
                  <span className="wd-held-body">{m.text}</span>
                </li>
              ))}
            </ol>
            {actError[key] && <div className="wd-held-error">{actError[key]}</div>}
          </div>
        );
      })}
    </>
  );
}
