/**
 * Open a file of the session beside its conversation, in the Code tab at a line (POST …/show). `file`: its whole path, as
 * `resolveTerminalPaths` gave it. Rejects with the server's reason: it isn't one that the Code tab lists.
 */
export async function showFileInCode(sessionId: string, file: string, line?: number): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ view: 'code', file, ...(line && { line }) }),
  });
  if (res.ok) return;
  const { error } = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(error ?? `show: ${res.status}`);
}
