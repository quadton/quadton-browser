// Incremental HTML tokenizer with error recovery.
// Feed chunks with write(); call end() when the stream finishes.

import { decodeEntities } from '../entities';

export type HTMLToken =
  | { type: 'doctype'; name: string }
  | { type: 'startTag'; name: string; attrs: [string, string][]; selfClosing: boolean }
  | { type: 'endTag'; name: string }
  | { type: 'text'; data: string }
  | { type: 'comment'; data: string };

export const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** Elements whose content is not parsed as markup. */
export const RAW_TEXT_ELEMENTS = new Set([
  'script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript',
]);
/** Elements with raw text that still decodes character references. */
export const RCDATA_ELEMENTS = new Set(['title', 'textarea']);

const WHITESPACE = new Set(['\t', '\n', '\f', ' ', '\r']);
const isAsciiAlpha = (c: string | undefined): boolean => !!c && /^[a-zA-Z]$/.test(c);
const isTagNameChar = (c: string | undefined): boolean => !!c && !WHITESPACE.has(c) && c !== '/' && c !== '>';

export class HTMLTokenizer {
  private buffer = '';
  private pos = 0;
  private rawTag: string | null = null;
  private rawMode: 'rawtext' | 'rcdata' | 'plaintext' | null = null;
  private finished = false;

  get inRawText(): string | null {
    return this.rawTag;
  }

  /** Tokenize a chunk. Incomplete trailing markup is kept for the next call. */
  write(chunk: string): HTMLToken[] {
    if (this.finished) throw new Error('Tokenizer already ended');
    this.buffer = this.buffer.slice(this.pos) + chunk;
    this.pos = 0;
    return this.scan(false);
  }

  /** Flush remaining input and emit EOF-recovered tokens. */
  end(): HTMLToken[] {
    if (this.finished) return [];
    this.finished = true;
    return this.scan(true);
  }

  /** Tokenize a complete string at once. */
  static tokenize(input: string): HTMLToken[] {
    const t = new HTMLTokenizer();
    const tokens = t.write(input);
    tokens.push(...t.end());
    return tokens;
  }

  private scan(final: boolean): HTMLToken[] {
    const tokens: HTMLToken[] = [];
    const buf = this.buffer;
    let pos = this.pos;
    // Coalesce adjacent text so chunk boundaries never change the token stream.
    const emitText = (data: string): void => {
      if (!data) return;
      const last = tokens[tokens.length - 1];
      if (last && last.type === 'text') last.data += data;
      else tokens.push({ type: 'text', data });
    };

    if (this.rawMode === 'plaintext') {
      if (final) {
        if (pos < buf.length) emitText(decodeEntities(buf.slice(pos)));
        pos = buf.length;
      } else if (pos < buf.length) {
        emitText(decodeEntities(buf.slice(pos)));
        pos = buf.length;
      }
      this.pos = pos;
      return tokens;
    }

    // Raw text / RCDATA: scan for the matching end tag.
    if (this.rawTag) {
      const tag = this.rawTag;
      const re = new RegExp('</' + tag + '(?=[\\t\\n\\f />])', 'ig');
      const rest = buf.slice(pos);
      const m = re.exec(rest);
      if (!m) {
        // Keep a tail that could be the start of an end tag ("</sty").
        const keep = final ? 0 : Math.min(rest.length, tag.length + 3);
        let emitEnd = rest.length - keep;
        if (!final && this.rawMode === 'rcdata' && emitEnd > 0) {
          // Do not split an entity across chunks in title/textarea.
          const seg = rest.slice(0, emitEnd);
          const amp = seg.lastIndexOf('&');
          if (amp !== -1 && !seg.slice(amp).includes(';') && seg.length - amp <= 12) emitEnd = amp;
        }
        emitText(this.rawMode === 'rcdata' ? decodeEntities(rest.slice(0, emitEnd)) : rest.slice(0, emitEnd));
        pos = pos + emitEnd;
        if (final) {
          this.rawTag = null;
          this.rawMode = null;
        }
        this.pos = pos;
        return tokens;
      }
      if (m.index > 0) {
        const data = rest.slice(0, m.index);
        emitText(this.rawMode === 'rcdata' ? decodeEntities(data) : data);
      }
      pos += m.index;
      this.rawTag = null;
      this.rawMode = null;
      // Loop continues with "</tag" in data state, which parses as an end tag.
    }

    while (pos < buf.length) {
      const lt = buf.indexOf('<', pos);
      if (lt === -1) {
        if (final) {
          emitText(decodeEntities(buf.slice(pos)));
          pos = buf.length;
        } else {
          // Hold back a trailing '&' in case it starts an entity.
          let end = buf.length;
          const amp = buf.lastIndexOf('&');
          if (amp >= pos && buf.length - amp <= 12 && !buf.slice(amp).includes(';')) end = amp;
          if (end > pos) emitText(decodeEntities(buf.slice(pos, end), false));
          pos = end;
        }
        break;
      }
      if (lt > pos) {
        const slice = buf.slice(pos, lt);
        // Do not decode a trailing partial entity that is not terminated yet.
        let text = slice;
        let holdFrom = lt;
        if (!final) {
          const amp = slice.lastIndexOf('&');
          if (amp !== -1 && !slice.slice(amp).includes(';') && slice.length - amp <= 12) {
            text = slice.slice(0, amp);
            holdFrom = pos + amp;
          }
        }
        if (text) emitText(decodeEntities(text));
        pos = holdFrom;
        if (holdFrom !== lt) break;
      }
      // buf[pos] === '<'
      const next = buf[pos + 1];
      if (next === undefined) {
        if (final) {
          emitText('<');
          pos++;
        }
        break;
      }
      if (next === '!') {
        if (buf.startsWith('<!--', pos)) {
          const end = buf.indexOf('-->', pos + 4);
          if (end === -1) {
            if (!final) break;
            tokens.push({ type: 'comment', data: buf.slice(pos + 4) });
            pos = buf.length;
            break;
          }
          let data = buf.slice(pos + 4, end);
          // "<!-->" and "<!--->" are empty comments per the HTML spec.
          if (data.startsWith('>')) data = '';
          else if (data.startsWith('->')) data = '';
          tokens.push({ type: 'comment', data });
          pos = end + 3;
          continue;
        }
        if (/^<!doctype/i.test(buf.slice(pos, pos + 9))) {
          const end = buf.indexOf('>', pos + 9);
          if (end === -1) {
            if (!final) break;
            pos = buf.length;
            break;
          }
          const body = buf.slice(pos + 9, end).trim();
          const name = body.split(/\s+/)[0]?.toLowerCase() ?? '';
          tokens.push({ type: 'doctype', name });
          pos = end + 1;
          continue;
        }
        // Bogus comment / CDATA in HTML content.
        const end = buf.indexOf('>', pos + 2);
        if (end === -1) {
          if (!final) break;
          tokens.push({ type: 'comment', data: buf.slice(pos + 2) });
          pos = buf.length;
          break;
        }
        tokens.push({ type: 'comment', data: buf.slice(pos + 2, end) });
        pos = end + 1;
        continue;
      }
      if (next === '?') {
        const end = buf.indexOf('>', pos + 2);
        if (end === -1) {
          if (!final) break;
          tokens.push({ type: 'comment', data: buf.slice(pos + 2) });
          pos = buf.length;
          break;
        }
        tokens.push({ type: 'comment', data: buf.slice(pos + 2, end) });
        pos = end + 1;
        continue;
      }
      if (next === '/') {
        const c = buf[pos + 2];
        if (c === undefined) {
          if (!final) break;
          emitText('</');
          pos = buf.length;
          break;
        }
        if (c === '>') {
          pos += 3; // "</>" is ignored
          continue;
        }
        if (!isAsciiAlpha(c)) {
          // Bogus comment: scan to '>'.
          const end = buf.indexOf('>', pos + 2);
          if (end === -1) {
            if (!final) break;
            tokens.push({ type: 'comment', data: buf.slice(pos + 2) });
            pos = buf.length;
            break;
          }
          tokens.push({ type: 'comment', data: buf.slice(pos + 2, end) });
          pos = end + 1;
          continue;
        }
        let i = pos + 2;
        while (i < buf.length && isTagNameChar(buf[i])) i++;
        const name = buf.slice(pos + 2, i).toLowerCase();
        const gt = buf.indexOf('>', i);
        if (gt === -1) {
          if (!final) break;
          pos = buf.length;
          break;
        }
        tokens.push({ type: 'endTag', name });
        pos = gt + 1;
        continue;
      }
      if (isAsciiAlpha(next)) {
        // Start tag
        let i = pos + 1;
        while (i < buf.length && isTagNameChar(buf[i])) i++;
        if (i >= buf.length && !final) break;
        const name = buf.slice(pos + 1, i).toLowerCase();
        const attrs: [string, string][] = [];
        const seen = new Set<string>();
        let selfClosing = false;
        let complete = false;
        let endPos = i;
        while (i < buf.length) {
          while (i < buf.length && WHITESPACE.has(buf[i])) i++;
          if (i >= buf.length) break;
          const ch = buf[i];
          if (ch === '>') {
            complete = true;
            endPos = i + 1;
            break;
          }
          if (ch === '/') {
            if (buf[i + 1] === '>') {
              selfClosing = true;
              complete = true;
              endPos = i + 2;
              break;
            }
            i++;
            continue;
          }
          // Attribute name
          const nameStart = i;
          while (i < buf.length && !WHITESPACE.has(buf[i]) && buf[i] !== '=' && buf[i] !== '>' && buf[i] !== '/') i++;
          const attrName = buf.slice(nameStart, i).toLowerCase();
          while (i < buf.length && WHITESPACE.has(buf[i])) i++;
          let value = '';
          if (buf[i] === '=') {
            i++;
            while (i < buf.length && WHITESPACE.has(buf[i])) i++;
            if (i >= buf.length) break;
            const q = buf[i];
            if (q === '"' || q === "'") {
              const close = buf.indexOf(q, i + 1);
              if (close === -1) {
                if (!final) i = buf.length;
                break;
              }
              value = buf.slice(i + 1, close);
              i = close + 1;
            } else {
              const vs = i;
              while (i < buf.length && !WHITESPACE.has(buf[i]) && buf[i] !== '>') i++;
              value = buf.slice(vs, i);
            }
          }
          if (attrName && !seen.has(attrName)) {
            seen.add(attrName);
            attrs.push([attrName, decodeEntities(value, true)]);
          }
        }
        if (!complete) {
          if (!final) break;
          // EOF inside a tag: the token is dropped.
          pos = buf.length;
          break;
        }
        tokens.push({ type: 'startTag', name, attrs, selfClosing });
        pos = endPos;
        if (!selfClosing && RAW_TEXT_ELEMENTS.has(name)) {
          this.rawTag = name;
          this.rawMode = 'rawtext';
          break; // continue scanning in raw mode on the next loop iteration
        }
        if (!selfClosing && RCDATA_ELEMENTS.has(name)) {
          this.rawTag = name;
          this.rawMode = 'rcdata';
          break;
        }
        if (name === 'plaintext') {
          this.rawMode = 'plaintext';
          this.rawTag = 'plaintext';
          break;
        }
        continue;
      }
      // A lone '<' that does not start markup is text.
      emitText('<');
      pos++;
    }

    this.pos = pos;
    // Continue the raw-text scan if we just switched modes inside this chunk.
    if (this.rawMode && this.pos < buf.length) {
      tokens.push(...this.scan(final));
    }
    return tokens;
  }
}
