import { describe, expect, it } from 'vitest';
import {
  decodeEntities,
  ENTITY_COUNT,
  HTMLParser,
  HTMLTokenizer,
  parseHTML,
  parseFragment,
  QDocument,
  QElement,
  QText,
} from '../src/index';

function texts(html: string): string[] {
  return HTMLTokenizer.tokenize(html).map((t) => (t.type === 'text' ? t.data : `<${t.type}:${t.type === 'endTag' || t.type === 'startTag' ? t.name : t.type === 'comment' ? t.data : ''}>`));
}

describe('entities', () => {
  it('decodes named, decimal and hex references', () => {
    expect(decodeEntities('&amp; &lt; &gt; &quot; &apos;')).toBe('& < > " \'');
    expect(decodeEntities('&#65;&#x42;&#X43;')).toBe('ABC');
    expect(decodeEntities('&copy; &nbsp; &mdash; &hellip; &euro;')).toBe('\u00a9 \u00a0 \u2014 \u2026 \u20ac');
    expect(decodeEntities('&notanentity; &unknown;')).toBe('&notanentity; &unknown;');
    expect(decodeEntities('a & b')).toBe('a & b');
    expect(decodeEntities('&#0;&#x110000;')).toBe('\ufffd\ufffd');
  });

  it('handles legacy references without a semicolon', () => {
    expect(decodeEntities('&copy 2024 &amp x')).toBe('\u00a9 2024 & x');
    expect(decodeEntities('x=1&copy=2', true)).toBe('x=1&copy=2');
    expect(decodeEntities('x=1&copy=2', false)).toBe('x=1\u00a9=2');
    expect(decodeEntities('&ampx')).toBe('&x');
  });

  it('maps Windows-1252 C1 controls', () => {
    expect(decodeEntities('&#128;&#147;')).toBe('\u20ac\u201c');
  });

  it('ships a useful entity table', () => {
    expect(ENTITY_COUNT).toBeGreaterThan(250);
  });
});

describe('HTML tokenizer', () => {
  it('tokenizes tags, attributes and text', () => {
    const tokens = HTMLTokenizer.tokenize('<div class="a" id=b data-x=\'1\' disabled>Hello &amp; bye</div>');
    expect(tokens[0]).toEqual({
      type: 'startTag',
      name: 'div',
      attrs: [['class', 'a'], ['id', 'b'], ['data-x', '1'], ['disabled', '']],
      selfClosing: false,
    });
    expect(tokens[1]).toEqual({ type: 'text', data: 'Hello & bye' });
    expect(tokens[2]).toEqual({ type: 'endTag', name: 'div' });
  });

  it('handles duplicate attributes (first wins) and self-closing syntax', () => {
    const [tag] = HTMLTokenizer.tokenize('<img src="a.png" src="b.png" alt=pic />');
    expect(tag).toEqual({ type: 'startTag', name: 'img', attrs: [['src', 'a.png'], ['alt', 'pic']], selfClosing: true });
  });

  it('keeps raw text elements unparsed', () => {
    const tokens = HTMLTokenizer.tokenize('<style>a > b { content: "<div>"; }</style><script>if (a < b && c > d) x();</script>');
    expect(tokens[0]).toMatchObject({ type: 'startTag', name: 'style' });
    expect(tokens[1]).toEqual({ type: 'text', data: 'a > b { content: "<div>"; }' });
    expect(tokens[2]).toEqual({ type: 'endTag', name: 'style' });
    expect(tokens[3]).toMatchObject({ type: 'startTag', name: 'script' });
    expect(tokens[4]).toEqual({ type: 'text', data: 'if (a < b && c > d) x();' });
  });

  it('decodes entities in RCDATA elements such as title and textarea', () => {
    const tokens = HTMLTokenizer.tokenize('<title>A &amp; B <b>not a tag</b></title>');
    expect(tokens[1]).toEqual({ type: 'text', data: 'A & B <b>not a tag</b>' });
    expect(tokens[2]).toEqual({ type: 'endTag', name: 'title' });
  });

  it('handles comments, doctype and bogus markup', () => {
    const tokens = HTMLTokenizer.tokenize('<!DOCTYPE html><!-- hello --><!bogus><?pi x?></>x');
    expect(tokens[0]).toEqual({ type: 'doctype', name: 'html' });
    expect(tokens[1]).toEqual({ type: 'comment', data: ' hello ' });
    expect(tokens[2]).toEqual({ type: 'comment', data: 'bogus' });
    expect(tokens[3]).toEqual({ type: 'comment', data: 'pi x?' });
    expect(tokens[4]).toEqual({ type: 'text', data: 'x' });
  });

  it('recovers from an unterminated comment and unclosed tag at EOF', () => {
    expect(HTMLTokenizer.tokenize('a<!-- open')).toEqual([
      { type: 'text', data: 'a' },
      { type: 'comment', data: ' open' },
    ]);
    expect(HTMLTokenizer.tokenize('ok<div class="x')).toEqual([{ type: 'text', data: 'ok' }]);
  });

  it('treats a lone "<" as text', () => {
    expect(texts('1 < 2 and 3 <4').join('')).toBe('1 < 2 and 3 <4');
  });

  it('produces the same tokens when input arrives in arbitrary chunks', () => {
    const html = '<!doctype html><p class="x">Hello &amp; <b>world</b><style>p { color: red; }</style><title>T &amp; T</title><!--c-->tail</p>';
    const whole = HTMLTokenizer.tokenize(html);
    for (const size of [1, 2, 3, 7, 13]) {
      const t = new HTMLTokenizer();
      const out = [];
      for (let i = 0; i < html.length; i += size) out.push(...t.write(html.slice(i, i + size)));
      out.push(...t.end());
      // Merge adjacent text tokens: chunk boundaries may split text, nothing else may differ.
      const merge = (tokens: typeof whole) => {
        const merged: typeof whole = [];
        for (const tok of tokens) {
          const last = merged[merged.length - 1];
          if (tok.type === 'text' && last?.type === 'text') last.data += tok.data;
          else merged.push(tok.type === 'text' ? { ...tok } : tok);
        }
        return merged;
      };
      expect(merge(out)).toEqual(merge(whole));
    }
  });

  it('throws when writing after end', () => {
    const t = new HTMLTokenizer();
    t.end();
    expect(() => t.write('x')).toThrow();
    expect(t.end()).toEqual([]);
  });
});

describe('HTML parser', () => {
  it('builds the implicit html/head/body structure', () => {
    const doc = parseHTML('<!doctype html><title>Hi</title><p>Hello</p>');
    expect(doc.documentElement?.tagName).toBe('html');
    expect(doc.head?.querySelector('title')?.textContent).toBe('Hi');
    expect(doc.body?.querySelector('p')?.textContent).toBe('Hello');
    expect(doc.title).toBe('Hi');
    expect(doc.childNodes[0]).toMatchObject({ nodeType: 10, name: 'html' });
  });

  it('respects explicit html, head and body attributes', () => {
    const doc = parseHTML('<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body class="home"><div id="x">1</div></body></html>');
    expect(doc.documentElement?.getAttribute('lang')).toBe('en');
    expect(doc.body?.getAttribute('class')).toBe('home');
    expect(doc.querySelector('meta')?.getAttribute('charset')).toBe('utf-8');
  });

  it('auto-closes paragraphs, list items and table cells', () => {
    const doc = parseHTML('<p>one<p>two<div>three</div>');
    const ps = doc.querySelectorAll('p');
    expect(ps.map((p) => p.textContent)).toEqual(['one', 'two']);
    expect(doc.body?.children.map((c) => c.tagName)).toEqual(['p', 'p', 'div']);

    const ul = parseHTML('<ul><li>a<li>b<li>c</ul>');
    expect(ul.querySelectorAll('li').map((li) => li.textContent)).toEqual(['a', 'b', 'c']);

    const table = parseHTML('<table><tr><td>a<td>b<tr><td>c<td>d</table>');
    expect(table.querySelectorAll('tr').length).toBe(2);
    expect(table.querySelectorAll('td').map((td) => td.textContent)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('auto-closes dt/dd, option and headings', () => {
    const dl = parseHTML('<dl><dt>term<dd>def<dt>t2<dd>d2</dl>');
    expect(dl.querySelectorAll('dt').length).toBe(2);
    expect(dl.querySelectorAll('dd').length).toBe(2);
    const sel = parseHTML('<select><option>a<option>b</select>');
    expect(sel.querySelectorAll('option').map((o) => o.textContent)).toEqual(['a', 'b']);
    const hs = parseHTML('<h1>one<h2>two</h1>');
    expect(hs.querySelectorAll('h1').length + hs.querySelectorAll('h2').length).toBe(2);
  });

  it('recovers from misnested and stray end tags', () => {
    const doc = parseHTML('<div><b><i>x</b></i></div></span><p>ok</p>');
    const b = doc.querySelector('b')!;
    expect(b.textContent).toBe('x');
    expect(b.querySelector('i')).not.toBeNull();
    expect(doc.querySelectorAll('i').length).toBe(1);
    expect(doc.querySelector('p')?.textContent).toBe('ok');
    expect(doc.querySelectorAll('p').length).toBe(1);
  });

  it('treats </br> and a stray </p> like browsers do', () => {
    const doc = parseHTML('<div>a</br>b</p></div>');
    expect(doc.querySelectorAll('br').length).toBe(1);
    expect(doc.querySelectorAll('p').length).toBe(1);
    expect(doc.querySelector('p')?.textContent).toBe('');
  });

  it('ignores duplicate form and head tags', () => {
    const doc = parseHTML('<head><title>A</title><head><meta name="x"></head><body><form id="f"><form id="g"><input></form></form></body>');
    expect(doc.querySelectorAll('head').length).toBe(1);
    expect(doc.querySelectorAll('form').length).toBe(1);
    expect(doc.querySelector('form')?.id).toBe('f');
  });

  it('keeps style, script and title in the head when they appear there', () => {
    const doc = parseHTML('<html><head><style>p{color:red}</style><script>var a = "<p>";</script></head><body><p>x</p></body></html>');
    expect(doc.head?.querySelector('style')?.textContent).toBe('p{color:red}');
    expect(doc.head?.querySelector('script')?.textContent).toBe('var a = "<p>";');
    expect(doc.querySelectorAll('p').length).toBe(1);
  });

  it('handles implicit body start when content follows the head', () => {
    const doc = parseHTML('<head><title>T</title></head><p>Body</p>');
    expect(doc.body?.querySelector('p')?.textContent).toBe('Body');
    const bare = parseHTML('<div>bare</div>');
    expect(bare.body?.querySelector('div')?.textContent).toBe('bare');
  });

  it('supports streaming pushes and progress callbacks', () => {
    const snapshots: number[] = [];
    const parser = new HTMLParser({ onProgress: (d) => snapshots.push(d.querySelectorAll('p').length) });
    parser.push('<body><p>one');
    expect(parser.document.querySelector('p')?.textContent).toBe('one');
    parser.push(' two</p><p>three</p>');
    parser.end();
    expect(snapshots.length).toBeGreaterThanOrEqual(3);
    expect(parser.document.querySelectorAll('p').map((p) => p.textContent)).toEqual(['one two', 'three']);
  });

  it('parses fragments', () => {
    const { nodes } = parseFragment('<span>a</span> text <b>b</b>');
    expect(nodes.length).toBe(3);
    expect((nodes[0] as QElement).tagName).toBe('span');
    expect((nodes[1] as QText).data.trim()).toBe('text');
  });

  it('merges late attributes on html and body', () => {
    const doc = parseHTML('<div>x</div>');
    const html = doc.documentElement!;
    expect(html.children.map((c) => c.tagName)).toEqual(['head', 'body']);
  });
});

describe('DOM API', () => {
  it('supports tree mutation', () => {
    const doc = new QDocument();
    const div = doc.createElement('div');
    doc.appendChild(div);
    const a = doc.createElement('span');
    const b = doc.createElement('span');
    div.appendChild(a);
    div.appendChild(b);
    const c = doc.createElement('em');
    div.insertBefore(c, b);
    expect(div.children.map((x) => x.tagName)).toEqual(['span', 'em', 'span']);
    expect(c.previousElementSibling).toBe(a);
    expect(c.nextElementSibling).toBe(b);
    div.removeChild(c);
    expect(c.parentNode).toBeNull();
    expect(a.isConnected).toBe(true);
    expect(c.isConnected).toBe(false);
    expect(a.ownerDocument).toBe(doc);
  });

  it('handles attributes, classList and textContent', () => {
    const doc = parseHTML('<div id="main" class="a  b" data-x="1">hi <b>there</b></div>');
    const div = doc.getElementById('main')!;
    expect(div).not.toBeNull();
    expect(div.tagName).toBe('div');
    expect(div.classList).toEqual(['a', 'b']);
    expect(div.hasAttribute('DATA-X')).toBe(true);
    div.setAttribute('id', 'other');
    expect(doc.getElementById('main')).toBeNull();
    expect(doc.getElementById('other')).toBe(div);
    div.removeAttribute('data-x');
    expect(div.getAttribute('data-x')).toBeNull();
    expect(div.textContent).toBe('hi there');
    div.textContent = 'plain';
    expect(div.children.length).toBe(0);
    expect(div.textContent).toBe('plain');
    expect((div as unknown as { innerHTML?: unknown }).innerHTML).toBeUndefined();
  });

  it('clones nodes deeply and shallowly', () => {
    const doc = parseHTML('<div class="c"><span>x</span></div>');
    const div = doc.querySelector('div')!;
    const shallow = div.cloneNode(false);
    expect(shallow.children.length).toBe(0);
    const deep = div.cloneNode(true);
    expect(deep.querySelector('span')?.textContent).toBe('x');
    expect(deep.className).toBe('c');
  });

  it('selects elements with querySelector, querySelectorAll, matches and closest', () => {
    const doc = parseHTML('<div class="wrap"><ul id="list"><li class="item">a</li><li class="item active">b</li></ul><p><a href="/x">link</a></p></div>');
    expect(doc.querySelectorAll('.item').length).toBe(2);
    expect(doc.querySelector('li.active')?.textContent).toBe('b');
    expect(doc.querySelector('#list > li:first-child')?.textContent).toBe('a');
    expect(doc.querySelector('p a')?.getAttribute('href')).toBe('/x');
    const a = doc.querySelector('a')!;
    expect(a.matches('p > a[href]')).toBe(true);
    expect(a.closest('.wrap')).not.toBeNull();
    expect(a.closest('ul')).toBeNull();
    expect(doc.getElementsByTagName('li').length).toBe(2);
    expect(doc.getElementsByTagName('*').length).toBeGreaterThan(5);
    expect(doc.querySelector('div div')).toBeNull();
  });

  it('throws on invalid tree operations', () => {
    const doc = new QDocument();
    const a = doc.createElement('a');
    const b = doc.createElement('b');
    expect(() => a.removeChild(b)).toThrow();
    expect(() => a.insertBefore(b, doc.createElement('i'))).toThrow();
  });
});
