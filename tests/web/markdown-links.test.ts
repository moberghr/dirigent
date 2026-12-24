// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import DOMPurify from 'dompurify';
import { markdownToHtml } from '../../src/web/src/components/Markdown.js';

const links = (html: string) => [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('a')];

describe('markdownToHtml — links open outside the page', () => {
  it('a URL in a comment opens in a new tab, never in place', () => {
    const all = links(markdownToHtml('see https://my.adventures.is and [docs](https://example.com/x)'));
    expect(all.map((l) => l.getAttribute('href'))).toEqual(['https://my.adventures.is', 'https://example.com/x']);
    for (const l of all) {
      expect(l.getAttribute('target')).toBe('_blank');
      expect(l.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it('a relative link in a .md preview too; an in-page anchor stays', () => {
    const [rel, anchor] = links(markdownToHtml('[a](docs/a.md) [b](#usage)', true));
    expect(rel.getAttribute('target')).toBe('_blank');
    expect(anchor.hasAttribute('target')).toBe(false);
  });

  it('still sanitized, and the hook stays on its own DOMPurify', () => {
    const html = markdownToHtml('[x](javascript:alert(1)) <img src=x onerror=alert(1)>');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('onerror');
    expect(DOMPurify.sanitize('<a href="https://a.b">a</a>')).not.toContain('target');
  });
});

/** The body of `plain` HTML, parsed the way the page parses it. */
const plain = (source: string) => new DOMParser().parseFromString(markdownToHtml(source, true, true), 'text/html').body;

describe('markdownToHtml — plain, for text an agent wrote', () => {
  it('a picture becomes a link with its alt text: nothing to fetch', () => {
    const body = plain('Look: ![the graph](https://example.com/g.png?leak=1)');
    expect(body.querySelector('img')).toBeNull();
    const [link] = body.querySelectorAll('a');
    expect(link.textContent).toBe('the graph');
    expect(link.getAttribute('href')).toBe('https://example.com/g.png?leak=1');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('one written as HTML too; without words, its address says what it is; in a link, only its words', () => {
    const html = plain('<img src="https://example.com/a.png" srcset="https://example.com/b.png 2x" onerror="alert(1)">');
    expect(html.innerHTML).not.toMatch(/<img|srcset|onerror/);
    expect(html.querySelector('a')!.textContent).toBe('https://example.com/a.png');
    const badge = plain('[![build](https://ci.example/badge.svg)](https://ci.example/run)');
    expect(badge.querySelectorAll('a')).toHaveLength(1);
    expect(badge.querySelector('a')!.getAttribute('href')).toBe('https://ci.example/run');
    expect(badge.textContent!.trim()).toBe('build');
  });

  it('a picture that is a file or written out in the text is words, not a link', () => {
    for (const [source, words] of [
      ['![](docs/flow.png)', 'docs/flow.png'],
      ['![flow](/api/sessions/x/show/image)', 'flow'],
      ['![](data:image/png;base64,AAAA)', 'picture'],
      ['![x](javascript:alert(1))', 'x'],
    ]) {
      const body = plain(source);
      expect(body.textContent!.trim(), source).toBe(words);
      expect(body.querySelector('a[href], img'), source).toBeNull();
    }
  });

  it('only http, https and mailto lead anywhere; a relative link, a path or an anchor is text', () => {
    const kept = plain('[a](https://a.example) [b](http://b.example) [c](mailto:x@c.example) https://d.example');
    expect([...kept.querySelectorAll('a')].map((l) => l.getAttribute('href'))).toEqual([
      'https://a.example',
      'http://b.example',
      'mailto:x@c.example',
      'https://d.example',
    ]);
    for (const l of kept.querySelectorAll('a')) {
      expect(l.getAttribute('target')).toBe('_blank');
      expect(l.getAttribute('rel')).toBe('noopener noreferrer');
    }
    for (const href of [
      'docs/a.md',
      '/api/sessions',
      '#/settings',
      '//evil.example/x',
      'http:api/sessions',
      'file:///C:/x',
      'C:/git/x.ts',
      'javascript:alert(1)',
      'data:text/html,hi',
    ]) {
      const body = plain(`[here](${href})`);
      expect(body.textContent!.trim(), href).toContain('here');
      expect(body.querySelector('[href], [target]'), href).toBeNull();
    }
  });

  it('no style, class, form control, frame or media; the words inside stay', () => {
    const body = plain(
      [
        '<style>body { display: none }</style>',
        '',
        '<div style="position:fixed;inset:0" class="wd-modal-backdrop" id="root" data-x="1" aria-label="y">over it all</div>',
        '',
        '<form action="https://evil.example"><input name="token" value="secret"><textarea>note</textarea><select><option>one</option></select><button>Sign in</button></form>',
        '',
        '<iframe src="https://evil.example"></iframe><video src="https://evil.example/v.mp4" autoplay></video><audio src="https://evil.example/a.mp3"></audio>',
        '<object data="https://evil.example"></object><embed src="https://evil.example"><svg onload="alert(1)"><text>svg</text></svg>',
      ].join('\n'),
    );
    expect(body.querySelector('style, form, input, textarea, select, option, button, iframe, video, audio, object, embed, svg')).toBeNull();
    expect(body.querySelector('[style], [class], [id], [data-x], [aria-label], [src]')).toBeNull();
    expect(body.innerHTML).not.toContain('display: none');
    expect(body.innerHTML).not.toContain('evil.example');
    expect(body.textContent).toContain('over it all');
    expect(body.textContent).toContain('Sign in');
  });

  it('a task list says what is ticked in words', () => {
    const body = plain('- [x] done\n- [ ] not yet');
    expect(body.querySelector('input')).toBeNull();
    expect([...body.querySelectorAll('li')].map((li) => li.textContent!.trim())).toEqual(['☑ done', '☐ not yet']);
  });

  it('what Markdown makes stays: headings, lists, tables with their alignment, code as it was written', () => {
    const body = plain('## Two\n\n3. three\n\n| a | b |\n|---|--:|\n| **1** | 2<br>3 |\n\n```html\n<b class="x">&amp;</b>\n```');
    expect(body.querySelector('h2')!.textContent).toBe('Two');
    expect(body.querySelector('ol')!.getAttribute('start')).toBe('3');
    expect(body.querySelector('td strong')!.textContent).toBe('1');
    expect(body.querySelectorAll('td')[1].getAttribute('align')).toBe('right');
    expect(body.querySelector('td br')).not.toBeNull();
    expect(body.querySelector('pre code')!.textContent).toBe('<b class="x">&amp;</b>\n');
  });

  it('text still being written holds together: an open fence, half a table, half a tag', () => {
    expect(plain('Before\n\n```ts\nconst a = 1;').querySelector('pre code')!.textContent).toContain('const a = 1;');
    expect(plain('| a | b |\n|--').textContent).toContain('| a | b |');
    expect(plain('| a | b |\n|---|---|\n| 1').querySelectorAll('td')).toHaveLength(2);
    expect(plain('Look <img src="https://example.com/x.p').querySelector('img')).toBeNull();
    expect(plain('<div><b>open').textContent!.trim()).toBe('open');
    expect(plain('**bold and [a link](https://exam').textContent).toContain('bold and');
  });

  it('without the option nothing changed, byte for byte', () => {
    const source =
      'A ![graph](https://example.com/g.png) and [a](docs/a.md)\n<b style="color:red" class="x">b</b>\n\n- [x] done\n\n<button>Go</button>';
    const html = (block: boolean) => markdownToHtml(source, block);
    const rest = '<ul>\n<li><input checked="" disabled="" type="checkbox"> done</li>\n</ul>\n<p><button>Go</button></p>\n';
    const first = (newline: string) =>
      `<p>A <img src="https://example.com/g.png" alt="graph"> and <a href="docs/a.md" target="_blank" rel="noopener noreferrer">a</a>${newline}` +
      '<b style="color:red" class="x">b</b></p>\n';
    expect(html(true)).toBe(first('\n') + rest);
    expect(html(false)).toBe(first('<br>') + rest);
    // Also once the other one was used: neither's rules reach the other.
    plain('![x](https://example.com/g.png)');
    expect(html(true)).toContain('<img src="https://example.com/g.png" alt="graph">');
  });
});
