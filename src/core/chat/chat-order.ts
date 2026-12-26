/**
 * The messages of a session in Chat go on one after the other, in the order their requests came: the first may be starting
 * its agent, which takes seconds, and the next would be there before it. When one is refused, those that came behind it
 * while it was on its way are refused with it, never sent before it. Nothing here waits for ever: each send has its limits.
 */

type Refused = { ok: false; status: 409; error: string };

/** The last message on its way to each session: why it was refused, or the one before it that took it along; null: it went. */
const lastOf = new Map<string, Promise<string | null>>();

/** Take a place behind what is on its way to the session, now, and `send` once it is its turn. */
export function inOrder<R extends { ok: true } | { ok: false; error: string }>(id: string, send: () => Promise<R>): Promise<R | Refused> {
  const before = lastOf.get(id) ?? Promise.resolve(null);
  const sent = before.then((why): R | Refused | Promise<R> =>
    why === null ? send() : { ok: false, status: 409, error: `not sent, because a message before it was refused: “${why}”` },
  );
  // The first one's reason goes to all behind it, not one more "a message before it" each time.
  const why = Promise.all([before, sent]).then(
    ([first, r]) => first ?? (r.ok ? null : r.error),
    (err: unknown) => (err instanceof Error ? err.message : String(err)),
  );
  lastOf.set(id, why);
  void why.then(() => {
    if (lastOf.get(id) === why) lastOf.delete(id);
  });
  return sent;
}
