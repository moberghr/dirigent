/**
 * The words of a failed request. The API wrappers throw the response body as the message, and the server's refusals
 * are `{"error":"…"}`: shown as they are, a toast read `Couldn't create web · x: {"error":"Base branch not found"}`.
 * The `error` is taken out of such a body; any other text is kept as it is. Pure.
 */
export function errorText(message: string): string {
  const text = message.trim();
  if (!text.startsWith('{')) return message;
  try {
    const body = JSON.parse(text) as { error?: unknown };
    return typeof body.error === 'string' && body.error.trim() ? body.error.trim() : message;
  } catch {
    return message;
  }
}
