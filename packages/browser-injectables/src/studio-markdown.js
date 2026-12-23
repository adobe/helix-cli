/*
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */

// A deliberately small Markdown subset for agent replies. It only creates elements and
// text nodes, so model output can never inject markup, scripts or event handlers.
const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\([^)\s]+\))|(\*[^*\s][^*\n]*\*)|(_[^_\s][^_\n]*_)/g;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^\s*```\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;

function safeHref(value) {
  if (value.startsWith('/') && !value.startsWith('//')) {
    return value;
  }
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function inline(text, doc, parent) {
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) {
      parent.append(doc.createTextNode(text.slice(last, match.index)));
    }
    const [token, code, bold, link, star, underscore] = match;
    if (code) {
      const element = doc.createElement('code');
      element.textContent = code.slice(1, -1);
      parent.append(element);
    } else if (bold) {
      const element = doc.createElement('strong');
      inline(bold.slice(2, -2), doc, element);
      parent.append(element);
    } else if (link) {
      const [, label, target] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(link);
      const href = safeHref(target);
      if (href) {
        const element = doc.createElement('a');
        element.href = href;
        element.target = '_blank';
        element.rel = 'noopener noreferrer';
        inline(label, doc, element);
        parent.append(element);
      } else {
        parent.append(doc.createTextNode(token));
      }
    } else {
      const element = doc.createElement('em');
      inline((star || underscore).slice(1, -1), doc, element);
      parent.append(element);
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    parent.append(doc.createTextNode(text.slice(last)));
  }
  return parent;
}

/**
 * Renders agent Markdown into a fragment of safe elements.
 */
export function renderMarkdown(text, doc = document) {
  const fragment = doc.createDocumentFragment();
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let index = 0;
  let paragraph = [];
  const flush = () => {
    if (paragraph.length) {
      const element = doc.createElement('p');
      paragraph.forEach((line, position) => {
        if (position) {
          element.append(doc.createElement('br'));
        }
        inline(line, doc, element);
      });
      fragment.append(element);
      paragraph = [];
    }
  };
  while (index < lines.length) {
    const line = lines[index];
    const fence = FENCE.exec(line);
    const heading = HEADING.exec(line);
    const item = LIST.exec(line);
    if (fence) {
      flush();
      const body = [];
      index += 1;
      while (index < lines.length && !FENCE.test(lines[index])) {
        body.push(lines[index]);
        index += 1;
      }
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      code.textContent = body.join('\n');
      if (fence[1]) {
        pre.dataset.lang = fence[1];
      }
      pre.tabIndex = 0;
      pre.append(code);
      fragment.append(pre);
      index += 1;
    } else if (heading) {
      flush();
      const element = doc.createElement('p');
      element.className = 'md-heading';
      element.append(inline(heading[2], doc, doc.createElement('strong')));
      fragment.append(element);
      index += 1;
    } else if (item) {
      flush();
      const ordered = /\d/.test(item[2]);
      const list = doc.createElement(ordered ? 'ol' : 'ul');
      if (ordered) {
        list.start = Number.parseInt(item[2], 10) || 1;
      }
      while (index < lines.length) {
        const next = LIST.exec(lines[index]);
        if (next && /\d/.test(next[2]) === ordered) {
          const element = doc.createElement('li');
          inline(next[3], doc, element);
          list.append(element);
        } else if (lines[index].trim() && /^\s+/.test(lines[index]) && list.lastElementChild) {
          list.lastElementChild.append(doc.createElement('br'));
          inline(lines[index].trim(), doc, list.lastElementChild);
        } else {
          break;
        }
        index += 1;
      }
      fragment.append(list);
    } else if (/^>\s?/.test(line)) {
      flush();
      const quote = doc.createElement('blockquote');
      while (index < lines.length && /^>\s?/.test(lines[index])) {
        quote.append(inline(lines[index].replace(/^>\s?/, ''), doc, doc.createElement('p')));
        index += 1;
      }
      fragment.append(quote);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      fragment.append(doc.createElement('hr'));
      index += 1;
    } else if (!line.trim()) {
      flush();
      index += 1;
    } else {
      paragraph.push(line);
      index += 1;
    }
  }
  flush();
  return fragment;
}

/**
 * Builds a line diff for small files. Large inputs fall back to removed-then-added lines.
 */
export function lineDiff(before, after) {
  const a = String(before ?? '').split('\n');
  const b = String(after ?? '').split('\n');
  if (!before) {
    return b.map((text) => ({ kind: 'added', text }));
  }
  if (a.length * b.length > 250000) {
    return [
      ...a.map((text) => ({ kind: 'removed', text })),
      ...b.map((text) => ({ kind: 'added', text })),
    ];
  }
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const result = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      result.push({ kind: 'same', text: a[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      result.push({ kind: 'removed', text: a[i] });
      i += 1;
    } else {
      result.push({ kind: 'added', text: b[j] });
      j += 1;
    }
  }
  a.slice(i).forEach((text) => result.push({ kind: 'removed', text }));
  b.slice(j).forEach((text) => result.push({ kind: 'added', text }));
  return result;
}
