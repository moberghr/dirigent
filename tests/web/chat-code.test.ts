// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { codeBlocksIn, colouredCode, colouredLately, colouredLines, languageNamed, pathIn } from '../../src/web/src/state/chat-code.js';
import { blockName } from '../../src/web/src/state/chat.js';

/** Code in a conversation (state/chat-code.ts). */

/** What a browser makes of it, and whether that is only `<span>`s with a class. */
const drawn = (html: string) => {
  const box = document.createElement('pre');
  box.innerHTML = html;
  const plain = [...box.querySelectorAll('*')].every((e) => e.tagName === 'SPAN' && e.getAttributeNames().join() === 'class');
  return { text: box.textContent, plain };
};

describe('the language of a block', () => {
  it('as it is written behind the fence, whatever name it goes by', () => {
    expect(['ts', 'TypeScript', 'sh', 'console', 'py', 'json', 'cs'].map(languageNamed)).toEqual([
      expect.any(String),
      'typescript',
      expect.any(String),
      'bash',
      expect.any(String),
      'json',
      expect.any(String),
    ]);
    for (const none of ['', 'klingon', '<b>', 'constructor']) expect(languageNamed(none)).toBeNull();
  });

  it('the blocks of a text, in their order, also in a list', () => {
    const source = 'One\n\n```ts\nconst a = 1;\n```\n\n- two\n\n  ```sh title="x"\n  ls\n  ```\n\n~~~\nplain\n~~~';
    expect(codeBlocksIn(source)).toEqual([
      { text: 'const a = 1;', lang: 'ts' },
      { text: 'ls', lang: 'sh' },
      { text: 'plain', lang: '' },
    ]);
  });

  it('a text that names none isn’t read again for it', () => {
    expect(codeBlocksIn('Just words, `code` and\n\n```\nno language\n```')).toEqual([]);
  });

  it('is one short word; whatever else stands there isn’t', () => {
    expect(['ts', 'c++', 'sh title="x"', '', undefined].map((said) => blockName(said))).toEqual(['ts', 'c++', 'sh', '', '']);
    for (const none of ['{.sh}', 'then:git/push', 'x'.repeat(25)]) expect(blockName(none)).toBe('');
  });

  it('what isn’t a name is none', () => {
    expect(codeBlocksIn('```ts\na\n```\n\n```<img src=x>\nb\n```').map((b) => b.lang)).toEqual(['ts', '']);
  });
});

describe('its colours', () => {
  it('change nothing of what it says, whatever that is', () => {
    const texts = [
      'const a = "<img src=x onerror=alert(1)>"; // <b>x</b> & \'y\'',
      '/* one\n\n   two */\nlet x = `a ${b}\n`;\n',
      '</span></pre><script>x</script>',
      '&lt;span class="hljs-x"&gt;',
      'a\tb\u00a0c\n\n\n',
    ];
    for (const lang of ['ts', 'bash', 'html', 'diff', 'json'])
      for (const text of texts) {
        const html = colouredCode(text, lang);
        expect(html, lang).not.toBeNull();
        expect(drawn(html!), `${lang}: ${text}`).toEqual({ text, plain: true });
      }
    expect(colouredCode('const a = 1;', 'ts')).toContain('hljs-keyword');
  });

  it('a diff by the sign each line begins with', () => {
    expect(colouredLines(['--- a/x', '+++ b/x', '-one', '+two', ' three'], 'diff')!.map((l) => /hljs-\w+/.exec(l)?.[0])).toEqual([
      undefined,
      undefined,
      'hljs-deletion',
      'hljs-addition',
      undefined,
    ]);
  });

  it('none for a language it doesn’t know, nor for a text that would hold the page', () => {
    expect(colouredCode('x', null)).toBeNull();
    expect(colouredCode('x', 'klingon')).toBeNull();
    expect(colouredCode('let a = 1;\n'.repeat(10_000), 'ts')).toBeNull();
  });

  it('are kept for a moment: a text that was just written has them at once as a message', () => {
    expect(colouredLately('let kept = 1;', 'ts')).toBeUndefined();
    const html = colouredCode('let kept = 1;', 'ts');
    expect(colouredLately('let kept = 1;', 'ts')).toBe(html);
    for (let i = 0; i < 100; i++) colouredCode(`let other = ${i};`, 'ts');
    expect(colouredLately('let kept = 1;', 'ts')).toBeUndefined();
  });
});

describe('a file’s name among the words', () => {
  it('a path, with its line', () => {
    expect(pathIn('src/a.ts')).toBe('src/a.ts');
    expect(pathIn(' src/a.ts:12 ')).toBe('src/a.ts:12');
    expect(pathIn('src/a.ts:12-20')).toBe('src/a.ts:12');
    expect(pathIn('src/a.ts#L12-L20')).toBe('src/a.ts:12');
    expect(pathIn('/work/api/src/a.ts')).toBe('/work/api/src/a.ts');
  });
  it('not one with something beside it, nor other code', () => {
    for (const other of ['npm test', 'see src/a.ts', 'deliver()', 'a && b', '', 'https://example.com/a.ts'])
      expect(pathIn(other), other).toBeNull();
  });
});
