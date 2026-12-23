/**
 * What the agent copied when you dragged over it. Claude Code runs full screen and takes the mouse, so a plain drag
 * selects in Claude Code, not in the terminal: it copies the text itself (plain text only, pbcopy) and also tells the
 * terminal with OSC 52 (`ESC ] 52 ; c ; <base64> BEL`). Pasted as plain text, a box-drawn table falls apart in Teams'
 * proportional font. So the text an OSC 52 carries right after your own mouse-up is kept, and your Cmd+C (the
 * browser's copy event, with nothing selected in the terminal) puts it on the clipboard again with its HTML beside it
 * (terminal-copy.ts makes a box-drawn table a real one).
 *
 * Only after your own drag: a program can send OSC 52 whenever it likes, and what it sends must never reach your
 * clipboard unless you just selected something and then copied. Anything typed in between forgets it. Pure apart from
 * the clock it is given.
 */

/** How soon after your mouse-up the agent's OSC 52 must come to count as the copy of what you dragged over. */
export const AFTER_MOUSE_UP_MS = 5_000;
/** How long a kept copy waits for your Cmd+C. */
export const KEPT_MS = 5 * 60_000;

/** The text of an OSC 52 payload (`c;<base64>`, any selection letters), or null: a query (`?`), empty, or not base64. */
export function osc52Text(data: string): string | null {
  const semi = data.indexOf(';');
  if (semi < 0) return null;
  const b64 = data.slice(semi + 1).trim();
  if (!b64 || b64 === '?' || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text || null;
  } catch {
    return null;
  }
}

/** The most of an unfinished OSC 52 kept between two pieces of output. */
const OSC52_MAX = 1024 * 1024;
const OSC52 = /\x1b\]52;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

/** OSC 52 payloads in raw output, for an engine whose parser doesn't tell of them; one split between two pieces is read whole. */
export class Osc52Reader {
  private held = '';

  read(output: string): string[] {
    const text = this.held + output;
    this.held = '';
    const found: string[] = [];
    let end = 0;
    for (const m of text.matchAll(OSC52)) {
      found.push(m[1]!);
      end = m.index + m[0].length;
    }
    // The start of one the next piece finishes: from its ESC on.
    const rest = text.slice(end);
    const open = rest.lastIndexOf('\x1b]52;');
    if (open >= 0) {
      if (rest.length - open <= OSC52_MAX && /^\x1b\]52;[^\x07\x1b]*\x1b?$/.test(rest.slice(open))) this.held = rest.slice(open);
    } else {
      const tail = /\x1b(?:\](?:5(?:2)?)?)?$/.exec(rest);
      if (tail) this.held = tail[0];
    }
    return found;
  }

  clear(): void {
    this.held = '';
  }
}

export class AgentCopy {
  private mouseUpAt = Number.NEGATIVE_INFINITY;
  private kept: { text: string; at: number } | null = null;

  /** A new drag starts: what was kept is not what this one will select. */
  mouseDown(): void {
    this.kept = null;
  }

  mouseUp(now: number): void {
    this.mouseUpAt = now;
  }

  /** Whether an OSC 52 that came now would be kept: an engine need not look for one otherwise. */
  listening(now: number): boolean {
    return now >= this.mouseUpAt && now - this.mouseUpAt <= AFTER_MOUSE_UP_MS;
  }

  /** The agent's OSC 52: kept when it follows your mouse-up closely, else ignored. Returns whether it was kept. */
  received(text: string, now: number): boolean {
    if (!this.listening(now)) return false;
    this.kept = { text, at: now };
    return true;
  }

  /** A key that isn't a copy: you moved on. */
  forget(): void {
    this.kept = null;
  }

  /** The text to copy now, or null. */
  current(now: number): string | null {
    if (!this.kept || now - this.kept.at > KEPT_MS) return null;
    return this.kept.text;
  }
}
