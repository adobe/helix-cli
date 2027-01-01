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

import { iconButton } from './studio-icons.js';

const TAGS = new Set(('div p h1 h2 h3 h4 h5 h6 ul ol li table thead tbody tfoot tr th td '
  + 'picture img a strong b em i u s del ins blockquote pre code br hr span dl dt dd '
  + 'section header footer nav figure figcaption sup sub small mark').split(' '));
const ATTRIBUTES = new Set(['class', 'alt', 'title', 'colspan', 'rowspan']);

function authoringBody(html, file) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const content = template.content.querySelector('main') || template.content;
  for (const element of content.querySelectorAll('*')) {
    if (!TAGS.has(element.localName)) {
      element.remove();
    } else {
      for (const attribute of [...element.attributes]) {
        let keep = ATTRIBUTES.has(attribute.name);
        if (element.localName === 'a' && attribute.name === 'href') {
          try {
            const url = new URL(attribute.value, new URL(`/${file}`, window.location.origin));
            if (['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol)) {
              element.dataset.comparisonLink = url.href;
              element.title = `${element.getAttribute('title') || 'Link destination'}: ${url.href}`;
            }
          } catch {
            // Keep invalid links inert.
          }
        }
        if (element.localName === 'img' && attribute.name === 'src') {
          try {
            const url = new URL(attribute.value, new URL(`/${file}`, window.location.origin));
            if (url.protocol === 'https:' || url.origin === window.location.origin
              || /^data:image\/(?:png|jpeg|gif|webp|avif);/i.test(url.href)) {
              element.setAttribute('src', url.href);
              keep = true;
            }
          } catch {
            // Invalid or active media URLs are not part of a static comparison.
          }
        }
        if (!keep) {
          element.removeAttribute(attribute.name);
        }
      }
    }
  }
  const body = document.createElement('body');
  body.className = 'authoring comparison-authoring';
  body.append(...content.childNodes);
  return body;
}

function authoringDocument(body) {
  const sheet = document.createElement('link');
  sheet.rel = 'stylesheet';
  sheet.href = new URL('./studio.css', import.meta.url).href;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src ${sheet.href}; img-src ${window.location.origin} https: data:; base-uri 'none'; form-action 'none'">
${sheet.outerHTML}</head>${body.outerHTML}</html>`;
}

function contentChanges(before, after) {
  const changes = [];
  const nodes = (parent) => [...parent.childNodes]
    .filter((node) => node.nodeType === 1 || (node.nodeType === 3
      && (node.textContent.trim() || node.parentElement.closest('pre, code'))));
  const attributes = (node) => JSON.stringify([...node.attributes]
    .map(({ name, value }) => [name, value]).sort(([a], [b]) => a.localeCompare(b)));
  const signature = (node) => (node.nodeType === 3
    ? JSON.stringify(node.parentElement.closest('pre, code')
      ? node.textContent : node.textContent.replace(/\s+/g, ' '))
    : `${node.localName}${attributes(node)}[${nodes(node).map(signature).join(',')}]`);
  const mark = (node, kind, id) => {
    let element = node;
    if (node.nodeType === 3) {
      element = document.createElement('span');
      node.replaceWith(element);
      element.append(node);
    }
    element.dataset.comparisonChange = kind;
    element.dataset.comparisonId = id;
  };
  const change = (left, right) => {
    const id = changes.length;
    let kind = right ? 'added' : 'removed';
    if (left && right) {
      kind = 'updated';
    }
    if (left?.nodeType === 3 && right?.nodeType === 3) {
      const tokensOf = (text) => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) || [];
      const a = tokensOf(left.textContent);
      const b = tokensOf(right.textContent);
      let start = 0;
      let end = 0;
      while (start < Math.min(a.length, b.length) && a[start] === b[start]) {
        start += 1;
      }
      while (end < Math.min(a.length, b.length) - start
        && a[a.length - end - 1] === b[b.length - end - 1]) {
        end += 1;
      }
      if (a.length === start + end) {
        kind = 'added';
      } else if (b.length === start + end) {
        kind = 'removed';
      }
      for (const [node, tokens, side] of [[left, a, 'removed'], [right, b, 'added']]) {
        const highlight = document.createElement('span');
        highlight.textContent = tokens.slice(start, tokens.length - end).join('');
        if (highlight.textContent) {
          mark(highlight, side, id);
        } else {
          highlight.dataset.comparisonAnchor = String(id);
        }
        node.replaceWith(
          document.createTextNode(tokens.slice(0, start).join('')),
          highlight,
          document.createTextNode(tokens.slice(tokens.length - end).join('')),
        );
      }
    } else {
      if (left) {
        mark(left, 'removed', id);
      }
      if (right) {
        mark(right, 'added', id);
      }
    }
    changes.push(kind);
  };
  const compare = (left, right) => {
    if (!left || !right || left.nodeType !== 1 || right.nodeType !== 1
      || left.localName !== right.localName || attributes(left) !== attributes(right)) {
      change(left, right);
      return;
    }
    const a = nodes(left);
    const b = nodes(right);
    const keysA = a.map(signature);
    const keysB = b.map(signature);
    // Bound alignment work for large authored tables and lists.
    const matrix = a.length * b.length <= 40000
      ? Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1)) : null;
    if (matrix) {
      for (let i = a.length - 1; i >= 0; i -= 1) {
        for (let j = b.length - 1; j >= 0; j -= 1) {
          matrix[i][j] = keysA[i] === keysB[j]
            ? 1 + matrix[i + 1][j + 1] : Math.max(matrix[i + 1][j], matrix[i][j + 1]);
        }
      }
    }
    const anchors = [];
    if (matrix) {
      for (let i = 0, j = 0; i < a.length && j < b.length;) {
        if (keysA[i] === keysB[j]) {
          anchors.push([i, j]);
          i += 1;
          j += 1;
        } else if (matrix[i + 1][j] >= matrix[i][j + 1]) {
          i += 1;
        } else {
          j += 1;
        }
      }
    } else {
      const positions = new Map();
      keysB.forEach((key, index) => {
        if (!positions.has(key)) {
          positions.set(key, { indexes: [], cursor: 0 });
        }
        positions.get(key).indexes.push(index);
      });
      let nextIndex = 0;
      keysA.forEach((key, index) => {
        const entry = positions.get(key);
        if (!entry) {
          return;
        }
        while (entry.indexes[entry.cursor] < nextIndex) {
          entry.cursor += 1;
        }
        const match = entry.indexes[entry.cursor];
        if (match !== undefined) {
          anchors.push([index, match]);
          nextIndex = match + 1;
          entry.cursor += 1;
        }
      });
    }
    anchors.push([a.length, b.length]);
    let i = 0;
    let j = 0;
    for (const [endA, endB] of anchors) {
      while (i < endA || j < endB) {
        compare(i < endA ? a[i] : null, j < endB ? b[j] : null);
        if (i < endA) {
          i += 1;
        }
        if (j < endB) {
          j += 1;
        }
      }
      i = endA + 1;
      j = endB + 1;
    }
  };
  compare(before, after);
  return changes;
}

export function createComparisonDocuments(beforeHtml, afterHtml, file) {
  const before = authoringBody(beforeHtml, file);
  const after = authoringBody(afterHtml, file);
  contentChanges(before, after);
  return { before: authoringDocument(before), after: authoringDocument(after) };
}

export function createContentComparison(studio, reviewFile) {
  const pane = document.querySelector('#preview')?.closest('.pane');
  if (!pane) {
    return null;
  }
  const label = pane.getAttribute('aria-label');
  let restoreModel = null;
  let restoring = false;
  const region = document.createElement('section');
  region.className = 'content-comparison';
  region.setAttribute('aria-label', 'Content comparison');
  region.hidden = true;
  const header = document.createElement('div');
  header.className = 'pane-heading comparison-header';
  const title = document.createElement('h2');
  title.className = 'sr-only';
  title.textContent = 'Content comparison';
  const closeButton = iconButton('close', 'Back to preview');
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'quiet comparison-edit';
  edit.textContent = 'Edit page';
  const restore = document.createElement('button');
  restore.type = 'button';
  restore.className = 'quiet comparison-restore';
  restore.textContent = 'Revert file…';
  restore.hidden = true;
  restore.disabled = true;
  const context = document.createElement('div');
  context.className = 'comparison-context';
  const pathname = document.createElement('strong');
  const notice = document.createElement('span');
  notice.setAttribute('role', 'status');
  const updateDraft = () => {
    notice.hidden = !studio.dirty;
    notice.textContent = studio.dirty
      ? 'Unsaved editor changes are not included. Save to update this comparison.'
      : 'Saved versions only · read-only';
    region.querySelector('[data-comparison-review]')?.toggleAttribute('disabled', studio.dirty);
    restore.disabled = !restoreModel || studio.dirty || studio.busy || restoring;
    edit.disabled = studio.busy || restoring;
    restore.textContent = restoring ? 'Reverting…' : 'Revert file…';
    restore.title = studio.dirty ? 'Save or discard your unsaved draft before reverting a file.'
      : 'Replace the entire local file with its verified import or last-uploaded version.';
  };
  context.append(pathname, notice);
  const actions = document.createElement('div');
  actions.className = 'comparison-actions';
  const codeTools = document.createElement('div');
  codeTools.className = 'comparison-code-tools';
  codeTools.hidden = true;
  actions.append(codeTools, closeButton, edit, restore);
  header.append(title, context, actions);
  const basisLabel = document.createElement('label');
  basisLabel.className = 'comparison-basis';
  basisLabel.textContent = 'Compare';
  const basis = document.createElement('select');
  basis.setAttribute('aria-label', 'Comparison baseline');
  for (const [value, text] of [['local', 'Your edits'], ['da', 'DA source']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    basis.append(option);
  }
  basisLabel.append(basis);
  basisLabel.hidden = true;
  const scope = document.createElement('p');
  scope.className = 'comparison-scope';
  const help = document.createElement('details');
  help.className = 'comparison-help';
  const helpToggle = document.createElement('summary');
  helpToggle.textContent = 'About';
  helpToggle.setAttribute('aria-label', 'About this comparison');
  help.append(helpToggle, scope);
  help.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && help.open) {
      help.open = false;
      helpToggle.focus();
      event.preventDefault();
    }
  });
  const toolbar = document.createElement('div');
  toolbar.className = 'comparison-toolbar';
  const summary = document.createElement('p');
  summary.className = 'comparison-summary';
  summary.setAttribute('role', 'status');
  const position = document.createElement('span');
  position.className = 'comparison-position';
  position.setAttribute('role', 'status');
  const previous = document.createElement('button');
  previous.type = 'button';
  previous.className = 'quiet';
  previous.textContent = 'Previous';
  previous.setAttribute('aria-label', 'Previous change');
  const next = document.createElement('button');
  next.type = 'button';
  next.className = 'quiet';
  next.textContent = 'Next';
  next.setAttribute('aria-label', 'Next change');
  const navigation = document.createElement('div');
  navigation.className = 'comparison-navigation';
  navigation.append(previous, position, next);
  toolbar.append(basisLabel, summary, navigation, help);
  toolbar.hidden = true;
  const columns = document.createElement('div');
  columns.className = 'comparison-columns';
  region.append(header, toolbar, columns);
  pane.append(region);
  updateDraft();
  let generation = 0;
  let activeFile;
  let codeFile;
  let codeView;
  let opener;
  let changes = [];
  let selected = 0;

  const reveal = () => {
    position.textContent = changes.length ? `${selected + 1} of ${changes.length}` : '';
    columns.querySelectorAll('iframe').forEach((frame) => {
      const doc = frame.contentDocument;
      if (!doc?.body?.classList.contains('comparison-authoring')) {
        return;
      }
      for (const element of doc.querySelectorAll('[data-comparison-id]')) {
        element.toggleAttribute('data-comparison-active', element.dataset.comparisonId === String(selected));
      }
      const target = doc.querySelector(`[data-comparison-id="${selected}"], [data-comparison-anchor="${selected}"]`);
      if (target) {
        frame.contentWindow.scrollTo({
          top: Math.max(0, target.getBoundingClientRect().top
            + frame.contentWindow.scrollY - frame.contentWindow.innerHeight / 3),
          behavior: 'instant',
        });
      }
    });
  };
  previous.addEventListener('click', () => {
    selected = (selected + changes.length - 1) % changes.length;
    reveal();
  });
  next.addEventListener('click', () => {
    selected = (selected + 1) % changes.length;
    reveal();
  });

  const close = (restoreFocus = true) => {
    generation += 1;
    activeFile = null;
    codeFile = null;
    codeView = null;
    codeTools.hidden = true;
    codeTools.replaceChildren();
    columns.classList.remove('code-review-container');
    restoreModel = null;
    restore.hidden = true;
    edit.hidden = true;
    help.open = false;
    region.hidden = true;
    columns.replaceChildren();
    pane.classList.remove('comparing');
    if (label) {
      pane.setAttribute('aria-label', label);
    } else {
      pane.removeAttribute('aria-label');
    }
    if (restoreFocus && opener?.isConnected) {
      opener.focus({ preventScroll: true });
    }
  };
  closeButton.addEventListener('click', () => {
    close();
    const pages = document.querySelector('#tab-pages');
    pages?.click();
    pages?.focus({ preventScroll: true });
  });
  const status = (text) => {
    const message = document.createElement('p');
    message.className = 'comparison-empty';
    message.setAttribute('role', 'status');
    message.textContent = text;
    return message;
  };
  const version = (heading, detail, body, state, file, before) => {
    const article = document.createElement('section');
    article.className = 'comparison-version';
    const bar = document.createElement('div');
    bar.className = 'comparison-version-heading';
    const name = document.createElement('h3');
    name.textContent = heading;
    const description = document.createElement('p');
    description.className = 'sr-only';
    description.textContent = detail;
    bar.title = detail;
    bar.append(name, description);
    if (body.querySelector(`[data-comparison-change="${before ? 'removed' : 'added'}"]`)) {
      const key = document.createElement('span');
      key.className = 'comparison-key';
      key.dataset.comparisonKind = before ? 'removed' : 'added';
      key.textContent = before ? '− Previous' : '+ New';
      bar.append(key);
    }
    article.append(bar);
    if (state === 'present') {
      const frame = document.createElement('iframe');
      frame.title = `${heading} authoring content`;
      frame.setAttribute('sandbox', 'allow-same-origin');
      frame.referrerPolicy = 'no-referrer';
      frame.addEventListener('load', reveal);
      frame.srcdoc = authoringDocument(body);
      article.append(frame);
    } else {
      let text = before ? 'No earlier version is available.' : 'This page was deleted locally.';
      if (before && state === 'unreviewed') {
        text = 'The DA version has not been loaded. Connect DA and review this file to compare it.';
      } else if (before && state === 'missing') {
        text = 'This page does not exist in DA yet.';
      }
      article.append(status(text));
      if (before && state === 'unreviewed' && reviewFile) {
        const review = document.createElement('button');
        review.type = 'button';
        review.className = 'comparison-review';
        review.dataset.comparisonReview = '';
        review.textContent = 'Review DA version';
        review.disabled = studio.dirty;
        review.addEventListener('click', () => reviewFile(file));
        article.append(review, status('Loads DA source for review only. No content is uploaded.'));
      }
    }
    return article;
  };
  const show = async (file, focus = true) => {
    codeFile = null;
    codeView = null;
    codeTools.hidden = true;
    codeTools.replaceChildren();
    columns.classList.remove('code-review-container');
    title.textContent = 'Content comparison';
    region.setAttribute('aria-label', 'Content comparison');
    generation += 1;
    const current = generation;
    restoreModel = null;
    restore.hidden = true;
    edit.hidden = false;
    help.open = false;
    if (activeFile !== file) {
      basis.value = 'local';
    }
    activeFile = file;
    if (focus) {
      opener = document.activeElement;
    }
    pathname.textContent = file;
    updateDraft();
    toolbar.hidden = true;
    basisLabel.hidden = true;
    scope.textContent = '';
    changes = [];
    selected = 0;
    region.hidden = false;
    pane.classList.add('comparing');
    pane.setAttribute('aria-label', 'Content comparison');
    columns.replaceChildren(status('Loading saved authoring versions…'));
    region.setAttribute('aria-busy', 'true');
    if (focus) {
      document.querySelector('.view-switch [data-view="preview"]')?.click();
      closeButton.focus({ preventScroll: true });
      if (window.matchMedia('(max-width: 760px)').matches) {
        region.scrollIntoView({ block: 'start' });
      }
    }
    try {
      const result = await studio.request(`${studio.route}/changes/diff?target=content&path=${encodeURIComponent(file)}`);
      if (current !== generation) {
        return;
      }
      if (result.binary) {
        columns.replaceChildren(status('This file cannot be shown as an authoring document. Review it in your editor.'));
      } else {
        const hasLocal = typeof result.localBefore === 'string';
        const local = hasLocal && basis.value === 'local';
        basisLabel.hidden = !hasLocal;
        scope.textContent = local
          ? 'Your edits since import or the last upload. DA source may also differ because HTTP import transforms HTML.'
          : 'Full DA source comparison, including HTTP import transformations.';
        let beforeState = result.beforeState || (result.before ? 'present' : 'unavailable');
        if (local) {
          beforeState = 'present';
        }
        const afterState = result.afterState || (result.after ? 'present' : 'missing');
        if (local && afterState === 'present') {
          restore.hidden = false;
          if (result.afterRevision && result.localBefore.trim()
            && result.localBefore !== result.after) {
            restoreModel = {
              file, html: result.localBefore, revision: result.afterRevision,
            };
          }
        }
        updateDraft();
        const before = authoringBody(local ? result.localBefore : result.before, file);
        const after = authoringBody(result.after, file);
        const comparable = ['present', 'missing'].includes(beforeState);
        if (comparable) {
          changes = contentChanges(before, after);
          summary.replaceChildren();
          for (const [kind, labelText] of [['added', 'Added'], ['removed', 'Removed'], ['updated', 'Updated']]) {
            const count = changes.filter((entry) => entry === kind).length;
            if (count) {
              const badge = document.createElement('span');
              badge.dataset.comparisonKind = kind;
              badge.textContent = `${labelText} ${count}`;
              summary.append(badge);
            }
          }
          if (!changes.length) {
            summary.textContent = 'No visible body changes. Markup or metadata may still differ.';
          }
        } else {
          summary.textContent = 'Load a DA baseline to identify changes.';
        }
        previous.disabled = changes.length < 2;
        next.disabled = changes.length < 2;
        previous.hidden = changes.length < 2;
        next.hidden = changes.length < 2;
        position.hidden = changes.length < 2;
        toolbar.hidden = false;
        columns.replaceChildren(
          version(
            local ? 'Before your edits' : 'DA source',
            local ? result.localBaseline : result.baseline,
            before,
            beforeState,
            file,
            true,
          ),
          version(
            'Saved locally',
            'Your saved content',
            after,
            afterState,
            file,
            false,
          ),
        );
        reveal();
      }
    } catch (error) {
      if (current === generation) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Retry comparison';
        retry.addEventListener('click', () => show(file));
        columns.replaceChildren(status(error.message), retry);
      }
    } finally {
      if (current === generation) {
        region.setAttribute('aria-busy', 'false');
      }
    }
  };
  const fileOfPage = (page) => page
    && `${page.slice(1)}${page.endsWith('/') ? 'index' : ''}.html`;
  const pageOfFile = (file) => {
    const name = file.slice(0, -5);
    return name === 'index' ? '/' : `/${name.replace(/\/index$/, '/')}`;
  };
  edit.addEventListener('click', async () => {
    if (!activeFile || studio.busy || restoring) {
      return;
    }
    if (fileOfPage(studio.pagePath) !== activeFile
      && !(await studio.open(pageOfFile(activeFile)))) {
      return;
    }
    studio.showTab('pages');
    document.querySelector('.view-switch [data-view="edit"]')?.click();
    studio.editor?.focus({ preventScroll: true });
  });
  const empty = (text = 'Select a changed file to review its differences.') => {
    close(false);
    pane.classList.add('comparing');
    region.hidden = false;
    region.setAttribute('aria-busy', 'false');
    pathname.textContent = 'Saved changes';
    title.textContent = 'Saved changes';
    region.setAttribute('aria-label', 'Saved changes');
    toolbar.hidden = true;
    basisLabel.hidden = true;
    scope.textContent = '';
    updateDraft();
    columns.replaceChildren(status(text));
  };
  const showCode = (file, view, tools) => {
    empty();
    codeFile = file;
    codeView = view;
    pathname.textContent = file;
    title.textContent = 'Code comparison';
    region.setAttribute('aria-label', 'Code comparison');
    pane.setAttribute('aria-label', 'Code comparison');
    if (tools) {
      codeTools.replaceChildren(tools);
      codeTools.hidden = false;
    }
    columns.classList.add('code-review-container');
    columns.replaceChildren(view);
    document.querySelector('.view-switch [data-view="preview"]')?.click();
    if (window.matchMedia('(max-width: 760px)').matches) {
      pane.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    return closeButton;
  };
  region.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && codeView?.open) {
      event.preventDefault();
      codeView.close();
    }
  });
  restore.addEventListener('click', async () => {
    if (!restoreModel || restoring || studio.dirty || studio.busy) {
      return;
    }
    const model = restoreModel;
    const current = generation;
    const accepted = await studio.confirm({
      title: 'Revert local file?',
      description: `Replace all saved changes in ${model.file} with its verified import or last-uploaded version? This restores the entire file, including markup and metadata. DA and Git are not changed.`,
      confirmLabel: 'Revert file',
      danger: true,
    });
    if (!accepted || current !== generation || studio.dirty || studio.busy) {
      return;
    }
    restoring = true;
    studio.setBusy(true, 'Reverting…');
    updateDraft();
    try {
      await studio.mutate(`${studio.route}/page?path=${encodeURIComponent(pageOfFile(model.file))}`, 'PUT', {
        html: model.html, revision: model.revision,
      });
      empty('Local changes reverted. Select another file to review.');
      studio.setBusy(false);
      const currentFile = fileOfPage(studio.pagePath);
      if (currentFile === model.file) {
        const opened = await studio.open(studio.pagePath, { force: true });
        if (!opened) {
          studio.emit('project-changed');
          studio.message('The file was reverted on disk, but the editor could not reload. Reload the document before editing again.', true);
          return;
        }
      }
      studio.emit('project-changed');
      studio.message(`Reverted ${model.file} locally. Nothing was published.`);
    } catch (error) {
      studio.message(error.message, true);
    } finally {
      restoring = false;
      studio.setBusy(false);
      updateDraft();
    }
  });
  basis.addEventListener('change', () => show(activeFile, false));
  return {
    show,
    close,
    empty,
    showCode,
    updateDraft,
    get file() { return activeFile; },
    get codeFile() { return codeFile; },
    refresh: () => activeFile && show(activeFile, false),
  };
}
