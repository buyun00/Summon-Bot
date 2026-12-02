import { lineAt } from './repository.mjs';

const blank = text => text.replace(/[^\n]/g, ' ');
const codeSpan = /(?<!\\)(?<!\x60)(\x60+)(?!\x60)((?:(?!\n[ \t]*\n)[\s\S])*?)(?<!\x60)\1(?!\x60)/g;
const htmlTag = /<\/?([a-zA-Z][\w:-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/y;

function visibleBlocks(source) {
  let fence = '';
  let htmlBlock = false;
  let listIndent = 0;
  return source.split('\n').map(line => {
    const content = line.replace(/^(?: {0,3}>[ \t]?)+/, '');
    const marker = /^\s*(\x60{3,}|~{3,})(.*)$/.exec(content);
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = '';
      return blank(line);
    }
    if (marker && (marker[1][0] !== '`' || !marker[2].includes('`'))) {
      fence = marker[1];
      return blank(line);
    }
    // Indentation inside a raw HTML block (notably the README <picture>) belongs to the tag.
    if (!content.trim()) htmlBlock = false;
    if (/^ {0,3}<\/?(?:a|details|div|p|picture|summary|table|ul|ol)(?=[\s/>])/i.test(content)) htmlBlock = true;
    const item = /^( *([-+*]|\d+[.)]) +)/.exec(content);
    if (item) listIndent = item[1].length;
    else if (/^\S/.test(content)) listIndent = 0;
    if (!htmlBlock && /^(?: {4}|\t)/.test(content.slice(listIndent))) return blank(line);
    return line;
  }).join('\n');
}

function entities(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (whole, name) => {
    if (name[0] !== '#') return named[name.toLowerCase()];
    const n = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  });
}

function unescapeLink(text) {
  return entities(text.replace(/\\([!-/:-@[-\x60{-~])/g, '$1'));
}

function headingText(text) {
  const code = [];
  const markup = text.replace(codeSpan, (_, ticks, value) => '\0' + (code.push(value) - 1) + '\0');
  let plain = '';
  let start = 0;
  for (const match of markup.matchAll(/\]\(/g)) {
    if (match.index < start) continue;
    const link = inlineDestination(markup, match.index + 1);
    if (!link) continue;
    plain += markup.slice(start, match.index + 1);
    start = link.end;
  }
  plain = (plain + markup.slice(start)).replace(/\]\[[^\]]*\]/g, ']')
    .replace(/<\/?[a-z][\w:-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi, '')
    .replace(/(?<![\p{L}\p{N}])(_{1,2})(?!\s)(.+?)\1(?![\p{L}\p{N}])/gu, '$2')
    .replace(/\0(\d+)\0/g, (_, i) => code[i]);
  return unescapeLink(plain).trim();
}

function headingsIn(body) {
  const result = [];
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const content = lines[i].replace(/^(?: {0,3}>[ \t]?)+/, '');
    const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(content);
    if (atx) {
      result.push({ line: i + 1, level: atx[1].length, text: headingText((atx[2] ?? '').replace(/\s+#+\s*$/, '')) });
    } else if (/^ {0,3}(?:=+|-+)\s*$/.test(content) && i > 0 && /^\s*[^#<\s]/.test(lines[i - 1])) {
      result.push({ line: i, level: content.trim()[0] === '=' ? 1 : 2, text: headingText(lines[i - 1]) });
    }
  }
  return result;
}

function headingAnchors(headings) {
  const anchors = new Set();
  for (const { text } of headings) {
    const base = text.toLowerCase().replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Nl}\p{Pc} -]/gu, '').replaceAll(' ', '-');
    let slug = base;
    for (let n = 1; anchors.has(slug); n++) slug = base + '-' + n;
    anchors.add(slug);
  }
  return anchors;
}

function inlineDestination(body, opening) {
  let begin = opening + 1;
  while (/\s/.test(body[begin] ?? 'x')) begin++;
  let i = begin;
  let value;
  if (body[i] === '<') {
    const close = /^(?:\\.|[^\n<>\\])*>/.exec(body.slice(++i));
    if (!close) return;
    value = close[0].slice(0, -1);
    i += close[0].length;
  } else {
    let nested = 0;
    while (i < body.length && !/\s/.test(body[i])) {
      if (body[i] === '\\') { i += 2; continue; }
      if (body[i] === '(') nested++;
      if (body[i] === ')') {
        if (!nested) break;
        nested--;
      }
      i++;
    }
    value = body.slice(begin, i);
  }
  const end = /^(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\)))?\s*\)/.exec(body.slice(i));
  if (end) return { target: unescapeLink(value), offset: begin, end: i + end[0].length };
}

const refKey = label => label.trim().replace(/\s+/g, ' ').toLowerCase();

export function parseMarkdown(source) {
  // A literal comment opener inside a code span must not hide the rest of the document.
  const opaque = new RegExp(codeSpan.source + '|<!--[\\s\\S]*?(?:-->|$)|<(pre|code|script|style)\\b[^>]*>[\\s\\S]*?<\\/\\3>', 'gi');
  const body = visibleBlocks(source).replace(opaque, (whole, ticks) => ticks ? whole : blank(whole));
  const headings = headingsIn(body);
  const anchors = headingAnchors(headings);
  const links = [];
  const problems = [];
  const addLink = (target, offset, image = false) => links.push({ target, line: lineAt(source, offset), image });
  const refs = new Map();
  const text = body.replace(codeSpan, blank).replace(/^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:\n[ \t]*)?(?:<([^<>\n]*)>|((?:\\.|[^\s\\])+))[^\n]*$/gm,
    (whole, label, angled, bare, offset) => {
      const key = refKey(label);
      const target = angled ?? bare;
      if (!refs.has(key)) refs.set(key, { target: unescapeLink(target), offset: offset + whole.indexOf(target, whole.indexOf(']:') + 2) });
      return blank(whole);
    });

  const tokens = /\\[!-/:-@[-\x60{-~]|[\[\]<]|\bhttps?:\/\//gi;
  const brackets = [];
  for (let token; (token = tokens.exec(text));) {
    const i = token.index;
    if (token[0][0] === '\\') continue;
    if (token[0] === '<') {
      const auto = /^<(https?:\/\/[^<>\s]+)>/i.exec(text.slice(i));
      if (auto) {
        addLink(entities(auto[1]), i);
        tokens.lastIndex = i + auto[0].length;
        continue;
      }
      htmlTag.lastIndex = i;
      const tag = htmlTag.exec(text);
      if (!tag) continue;
      const attrs = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      for (const attr of tag[0].matchAll(attrs)) {
        const name = attr[1].toLowerCase();
        const value = attr[2] ?? attr[3] ?? attr[4];
        if (value === undefined) continue;
        if (name === 'href' || name === 'src') addLink(entities(value), i + attr.index, name === 'src');
        if (name === 'id' || (name === 'name' && tag[1].toLowerCase() === 'a')) anchors.add(entities(value));
      }
      tokens.lastIndex = htmlTag.lastIndex;
    } else if (token[0] === '[') {
      brackets.push(i);
    } else if (token[0] === ']') {
      const open = brackets.pop();
      if (open === undefined) continue;
      const next = tokens.lastIndex;
      const image = text[open - 1] === '!';
      if (text[next] === '(') {
        const link = inlineDestination(text, next);
        if (link) {
          addLink(link.target, link.offset, image);
          tokens.lastIndex = link.end;
        }
      } else {
        const suffix = /^\[([^\]\n]*)\]/.exec(text.slice(next));
        const label = suffix?.[1] || text.slice(open + 1, i);
        const ref = refs.get(refKey(label));
        if (ref) addLink(ref.target, ref.offset, image);
        else if (suffix) problems.push({ line: lineAt(source, open), target: label, reason: 'undefined Markdown link reference' });
        if (suffix) tokens.lastIndex += suffix[0].length;
      }
    } else if (!brackets.length) {
      const match = /^[^\s<>"'`\u3000]+/.exec(text.slice(i));
      let url = match[0].replace(/[.,:;!?。，、；！]+$/, '');
      while (url.endsWith(')') && url.split(')').length > url.split('(').length) url = url.slice(0, -1);
      addLink(entities(url), i);
      tokens.lastIndex = i + url.length;
    }
  }
  return { body, headings, anchors, links, problems };
}
