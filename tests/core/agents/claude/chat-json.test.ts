import { describe, expect, it } from 'vitest';
import { literal, words } from '../../../../src/core/agents/claude/chat-json.js';

/** What Claude Code's lines hold, as text that is shown (agents/claude/chat-json.ts). */

/** A token written in characters that are drawn as nothing. */
const HIDDEN = '\u{e0074}\u{e006f}\u{e006b}';

describe('what can’t be seen', () => {
  it('is written out in a text that counts to the letter: a rule, a server’s name', () => {
    expect(literal(`Bash(gh${HIDDEN}:*)`)).toBe('Bash(gh\\u{e0074}\\u{e006f}\\u{e006b}:*)');
    expect(literal('a\u00adb\u3164c\u202ed\u0007')).toBe('a\\u00adb\\u3164c\\u202ed\\u0007');
    expect(literal('Bash(git push:*)')).toBe('Bash(git push:*)');
  });

  it('is left out of a name or a label; what shapes its letters and emoji stays', () => {
    expect(words(`Run${HIDDEN} the\u00ad\n\u202etests\u0007`)).toBe('Run the tests');
    expect(words('\u{1f469}\u200d\u{1f4bb} \u0645\u06cc\u200c\u062e')).toBe('\u{1f469}\u200d\u{1f4bb} \u0645\u06cc\u200c\u062e');
  });
});
