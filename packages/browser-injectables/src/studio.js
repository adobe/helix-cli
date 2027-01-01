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
/* global DOMParser */
import { isBlock, isSection } from './studio-model.js';
import { initBlockPicker } from './studio-blocks.js';
import { hydrateIcons, initTooltips } from './studio-icons.js';
import { initOutline } from './studio-outline.js';
import { initBlockVariants } from './studio-block-variants.js';
import { initPages } from './studio-pages.js';
import { initLayout } from './studio-layout.js';
import { initAgentWorkspace } from './studio-agents.js';
import { createDialog } from './studio-dialog.js';
import { initChanges } from './studio-changes.js';
import { initSites, initProjectConnections } from './studio-sites.js';
import { initDeveloper } from './studio-developer.js';
import { initEds } from './studio-eds.js';
import { initReset } from './studio-reset.js';
import { initImages } from './studio-images.js';

const route = '/.aem/cli/studio';
const authoringStyles = new URL('./studio.css', import.meta.url).href;
const $ = (selector) => document.querySelector(selector);
const pageInput = $('#page-path');
const saveButton = $('#save');
const reloadButton = $('#reload');
const undoButton = $('#undo');
const redoButton = $('#redo');
const documentFrame = $('#document');
const previewFrame = $('#preview');
const status = $('#status');
const stateBadge = $('#state');
const events = new EventTarget();
const dialog = createDialog();
const MARK = 'data-studio-selected';
let pagePath;
let revision;
let token;
let source;
let dirty = false;
let busy = false;
let fullDocument;
let bodyWrapper;
let editable;
let selected = null;
let undoStack = [];
let redoStack = [];
let lastSnapshot;
let beforeInput;
let savedHtml = '';
let lastInputType;
let lastInputTime = 0;
let changeTimer;
let toastTimer;
let busyLabel = 'Working…';

const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, { detail }));

function message(text, error = false) {
  const notice = $('#workspace-notice');
  if (notice) {
    notice.hidden = !error || !text;
    $('#notice-message').textContent = error ? text : '';
  }
  status.textContent = text;
  status.title = text;
  status.classList.toggle('error', error);
  status.hidden = !text || (error && !!notice);
  clearTimeout(toastTimer);
  if (text && !error) {
    toastTimer = setTimeout(() => {
      status.hidden = true;
    }, 3500);
  }
}

function showState() {
  const documentPath = $('#document-path');
  if (documentPath) {
    documentPath.textContent = pagePath || 'No page open';
    documentPath.title = pagePath || '';
  }
  const previewState = $('#preview-state');
  if (previewState) {
    previewState.textContent = dirty ? 'Save changes to update preview' : 'Saved content · local code';
  }
  const agentPage = $('#agent-page');
  if (agentPage) {
    agentPage.textContent = pagePath || 'No page open';
  }
  if (!stateBadge) {
    return;
  }
  let state = 'empty';
  if (pagePath) {
    state = dirty ? 'dirty' : 'saved';
  }
  if (busy) {
    state = 'busy';
  }
  stateBadge.dataset.state = state;
  stateBadge.textContent = {
    empty: 'No page', dirty: 'Unsaved changes', saved: 'Saved locally', busy: busyLabel,
  }[state];
}

function setBusy(value, label = 'Working…') {
  busy = value;
  busyLabel = label;
  saveButton.disabled = value || !dirty;
  reloadButton.disabled = value || !pagePath;
  documentFrame.setAttribute('aria-busy', String(value));
  if (undoButton) {
    undoButton.disabled = value || !undoStack.length;
  }
  if (redoButton) {
    redoButton.disabled = value || !redoStack.length;
  }
  $('#page-form button').disabled = value;
  // Controls opt in with data-idle; data-edit also needs a loaded document, and
  // data-blocked keeps a control disabled for a reason shown in its title.
  for (const control of document.querySelectorAll('[data-idle]')) {
    control.disabled = value || control.dataset.blocked === 'true'
      || ('edit' in control.dataset && !editable);
  }
  if (editable) {
    editable.contentEditable = String(!value);
  }
  showState();
}

async function request(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error('Cannot reach the local server. Keep this window open to preserve unsaved edits, check that aem up is running, and try again.');
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error('The local server returned an unreadable response. Your edits are still in this window. Check the terminal and try again.');
  }
  if (!response.ok) {
    throw Object.assign(new Error(body?.message || `The request failed (${response.status}). Check the terminal and try again.`), { status: response.status });
  }
  return body;
}

async function mutate(url, method, body) {
  const send = () => request(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-aem-studio-token': token },
    body: JSON.stringify(body || {}),
  });
  try {
    return await send();
  } catch (error) {
    if (error.status !== 401) {
      throw error;
    }
    ({ token } = await request(`${route}/session`));
    return send();
  }
}

async function confirmDiscard() {
  return !dirty || dialog.confirm({
    title: 'Discard unsaved changes?',
    description: 'Your edits have not been saved to the Studio workspace. Discard them to open the version on disk, or cancel to keep editing.',
    confirmLabel: 'Discard changes',
    danger: true,
  });
}

function refreshPreview() {
  const fresh = new URL(pagePath, window.location.origin);
  fresh.searchParams.set('_studio', window.crypto.randomUUID());
  previewFrame.src = fresh.href;
  emit('preview-refreshed');
}

// The editor document lives at the Studio URL, so media addresses are resolved against the
// page for display. Saving maps them back to exactly what the page file contained.
const mediaSources = new Map();
let mediaBase = window.location.origin;

function resolveMedia(value) {
  try {
    const url = new URL(value, mediaBase);
    return url.origin === window.location.origin ? `${url.pathname}${url.search}${url.hash}` : url.href;
  } catch {
    return value;
  }
}

function mapMedia(root, convert) {
  for (const media of root.querySelectorAll('[src], [srcset]')) {
    if (media.hasAttribute('src')) {
      const value = media.getAttribute('src');
      const mapped = convert(value);
      if (mapped !== value) {
        media.setAttribute('src', mapped);
      }
    }
    if (media.hasAttribute('srcset')) {
      let updated = false;
      const candidates = media.getAttribute('srcset').split(',').map((candidate) => {
        const [url, ...descriptor] = candidate.trim().split(/\s+/);
        const mapped = convert(url);
        updated ||= mapped !== url;
        return [mapped, ...descriptor].join(' ');
      });
      if (updated) {
        media.setAttribute('srcset', candidates.join(', '));
      }
    }
  }
}

function displayMedia(root) {
  mapMedia(root, (value) => {
    const shown = resolveMedia(value);
    if (shown !== value && !mediaSources.has(shown)) {
      mediaSources.set(shown, value);
    }
    return shown;
  });
}

function cleanHtml() {
  const copy = editable.cloneNode(true);
  copy.querySelectorAll(`[${MARK}]`).forEach((element) => element.removeAttribute(MARK));
  mapMedia(copy, (value) => mediaSources.get(value) ?? value);
  return copy.innerHTML;
}

function markDirty() {
  const wasDirty = dirty;
  dirty = cleanHtml() !== savedHtml;
  saveButton.disabled = busy || !dirty;
  showState();
  if (wasDirty !== dirty) {
    emit('dirty');
  }
}

function select(element, { scroll = true } = {}) {
  if (selected === element) {
    return;
  }
  selected?.removeAttribute(MARK);
  selected = element && editable?.contains(element) ? element : null;
  if (selected) {
    selected.setAttribute(MARK, '');
    if (scroll) {
      selected.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }
  emit('select', selected);
}

function snapshot() {
  // Keep caret addresses stable when adjacent text nodes are restored from HTML.
  editable.normalize();
  const result = { html: cleanHtml() };
  const selection = documentFrame.contentWindow.getSelection();
  if (selection?.rangeCount && editable.contains(selection.getRangeAt(0).commonAncestorContainer)) {
    const range = selection.getRangeAt(0);
    const address = (node) => {
      const indices = [];
      let current = node;
      while (current !== editable) {
        indices.unshift([...current.parentNode.childNodes].indexOf(current));
        current = current.parentNode;
      }
      return indices;
    };
    result.selection = {
      start: address(range.startContainer),
      startOffset: range.startOffset,
      end: address(range.endContainer),
      endOffset: range.endOffset,
    };
  }
  return result;
}

function remember(inputType) {
  const next = snapshot();
  if (next.html !== lastSnapshot?.html) {
    const typing = ['insertText', 'deleteContentBackward', 'deleteContentForward'].includes(inputType);
    const continuing = typing && inputType === lastInputType && Date.now() - lastInputTime < 750
      && JSON.stringify(beforeInput?.selection) === JSON.stringify(lastSnapshot?.selection);
    if (!continuing) {
      undoStack.push(beforeInput || lastSnapshot);
      undoStack = undoStack.slice(-50);
    }
    redoStack = [];
    lastSnapshot = next;
    lastInputTime = Date.now();
    undoButton.disabled = false;
    if (redoButton) {
      redoButton.disabled = true;
    }
  }
  lastInputType = inputType;
  beforeInput = null;
}

function updateFormatting() {
  if (!editable) {
    return;
  }
  const editorDocument = documentFrame.contentDocument;
  const selection = documentFrame.contentWindow.getSelection();
  const fixedWeight = selection?.rangeCount > 0
    && [...editable.querySelectorAll('h1,h2,h3,h4,h5,h6,th')]
      .some((node) => selection.getRangeAt(0).intersectsNode(node));
  const bold = $('#format-bar [data-command="bold"]');
  if (bold) {
    bold.dataset.blocked = String(fixedWeight);
    bold.disabled = busy || fixedWeight;
    bold.dataset.tip = fixedWeight ? 'Heading weight follows the text style. Choose Paragraph for normal text.' : 'Bold';
  }
  for (const command of ['bold', 'italic', 'insertUnorderedList', 'insertOrderedList']) {
    $(`#format-bar [data-command="${command}"]`)
      ?.setAttribute('aria-pressed', String(editorDocument.queryCommandState(command)));
  }
  const style = $('#format-block');
  if (style) {
    const value = editorDocument.queryCommandValue('formatBlock').toLowerCase().replace(/[<>]/g, '');
    style.value = [...style.options].some((option) => option.value === value) ? value : '';
  }
}

function changed() {
  displayMedia(editable);
  remember();
  markDirty();
  clearTimeout(changeTimer);
  updateFormatting();
  emit('change');
}

/**
 * Runs a structural change as one undo step. Returning false means nothing changed.
 */
function transaction(run) {
  if (!editable) {
    return false;
  }
  beforeInput = snapshot();
  const result = run();
  if (result === false) {
    beforeInput = null;
    return false;
  }
  changed();
  return result;
}

function history(redo = false) {
  const from = redo ? redoStack : undoStack;
  const to = redo ? undoStack : redoStack;
  if (busy || !editable || !from.length) {
    return;
  }
  to.push(snapshot());
  const previous = from.pop();
  editable.innerHTML = previous.html;
  lastSnapshot = previous;
  if (previous.selection) {
    const {
      start, startOffset, end, endOffset,
    } = previous.selection;
    const nodeAt = (address) => address.reduce((node, index) => node.childNodes[index], editable);
    const range = documentFrame.contentDocument.createRange();
    range.setStart(nodeAt(start), startOffset);
    range.setEnd(nodeAt(end), endOffset);
    const selection = documentFrame.contentWindow.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  documentFrame.contentWindow.focus();
  undoButton.disabled = !undoStack.length;
  if (redoButton) {
    redoButton.disabled = !redoStack.length;
  }
  selected = null;
  emit('select', null);
  changed();
  message(redo ? 'Redone locally.' : 'Undone locally.');
}

// The top-level section after which new blocks or sections are inserted.
function targetSection() {
  let node = selected;
  while (node && node.parentElement !== editable) {
    node = node.parentElement;
  }
  return node || null;
}

function trackSelection() {
  const view = documentFrame.contentWindow;
  // Structural edits from the sidebar also fire selectionchange; only follow the author's caret.
  if (!view.document.hasFocus()) {
    return;
  }
  updateFormatting();
  const anchor = view.getSelection()?.anchorNode;
  let node = anchor?.nodeType === 1 ? anchor : anchor?.parentElement;
  if (!node || !editable.contains(node) || node === editable) {
    return;
  }
  while (node.parentElement && !isBlock(node) && !isSection(node)) {
    node = node.parentElement;
  }
  if (node !== editable) {
    select(node, { scroll: false });
  }
}

async function save() {
  if (busy || !dirty || !editable) {
    return;
  }
  setBusy(true, 'Saving…');
  try {
    const copy = source.cloneNode(true);
    const content = copy.querySelector('main') || copy.body;
    content.innerHTML = cleanHtml();
    let html = copy.body.innerHTML;
    if (fullDocument) {
      html = `${source.doctype ? '<!doctype html>\n' : ''}${copy.documentElement.outerHTML}`;
    } else if (bodyWrapper) {
      // Text after </body> is parsed into the body; trim it so repeated saves stay stable.
      html = `<body>${html.trimEnd()}</body>\n`;
    }
    const saved = await mutate(`${route}/page?path=${encodeURIComponent(pagePath)}`, 'PUT', { html, revision });
    source = copy;
    revision = saved.revision;
    savedHtml = cleanHtml();
    lastSnapshot = snapshot();
    beforeInput = null;
    lastInputType = null;
    dirty = false;
    updateFormatting();
    refreshPreview();
    message('Saved locally to the Studio workspace. Nothing is published.');
    emit('saved');
  } catch (error) {
    message(error.message, true);
  } finally {
    setBusy(false);
  }
}

function onShortcut(event) {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (!dialog.open) {
      save();
    }
  }
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.isComposing && !dialog.open
    && documentFrame.contentDocument?.contains(event.target)) {
    const key = event.key.toLowerCase();
    if (key === 'b' && $('#format-bar [data-command="bold"]')?.dataset.blocked === 'true') {
      event.preventDefault();
      message('Heading weight follows the text style. Choose Paragraph for normal text.');
    }
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      history(key === 'y' || event.shiftKey);
    }
  }
}

async function load(pathname, { force = false } = {}) {
  if (busy || (!force && !(await confirmDiscard())) || busy) {
    return false;
  }
  setBusy(true, 'Opening…');
  try {
    const model = await request(`${route}/page?path=${encodeURIComponent(pathname)}`);
    const parsed = new DOMParser().parseFromString(model.html, 'text/html');
    const content = parsed.querySelector('main') || parsed.body;
    mediaSources.clear();
    mediaBase = new URL(pathname, window.location.origin).href;
    displayMedia(content);
    source = parsed;
    fullDocument = /<!doctype|<html[\s>]/i.test(model.html);
    bodyWrapper = /^\s*<body[\s>]/i.test(model.html);
    pagePath = pathname;
    revision = model.revision;
    pageInput.value = pagePath;
    dirty = false;
    editable = null;
    selected = null;
    undoStack = [];
    redoStack = [];
    const documentId = crypto.randomUUID();
    await new Promise((resolve) => {
      documentFrame.onload = () => {
        if (documentFrame.contentDocument.documentElement.dataset.studioDocument !== documentId) {
          return;
        }
        const editorDocument = documentFrame.contentDocument;
        editable = editorDocument.body;
        editable.contentEditable = 'false';
        editable.setAttribute('aria-label', 'Page content');
        editable.setAttribute('role', 'textbox');
        editable.setAttribute('aria-multiline', 'true');
        let composing = false;
        editable.addEventListener('compositionstart', () => {
          beforeInput = snapshot();
          composing = true;
        });
        editable.addEventListener('compositionend', () => {
          composing = false;
          changed();
        });
        editable.addEventListener('beforeinput', (event) => {
          if (composing || event.isComposing) {
            return;
          }
          if (event.inputType === 'formatBold'
            && $('#format-bar [data-command="bold"]')?.dataset.blocked === 'true') {
            event.preventDefault();
            return;
          }
          if (['historyUndo', 'historyRedo'].includes(event.inputType)) {
            event.preventDefault();
            history(event.inputType === 'historyRedo');
          } else {
            beforeInput = snapshot();
          }
        });
        editable.addEventListener('input', (event) => {
          if (!composing && !event.isComposing) {
            remember(event.inputType);
          }
          markDirty();
          updateFormatting();
          clearTimeout(changeTimer);
          changeTimer = setTimeout(() => emit('change'), 250);
        });
        // Paste text, not executable HTML or editor-specific markup. Image files are uploaded.
        editable.addEventListener('paste', (event) => {
          event.preventDefault();
          const images = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'));
          if (images.length) {
            emit('image-files', { files: images });
            return;
          }
          const text = event.clipboardData.getData('text/plain');
          const selection = documentFrame.contentWindow.getSelection();
          if (!selection.rangeCount) {
            return;
          }
          const range = selection.getRangeAt(0);
          range.deleteContents();
          const node = editorDocument.createTextNode(text);
          range.insertNode(node);
          range.setStartAfter(node);
          range.collapse(true);
          selection.removeAllRanges();
          selection.addRange(range);
          editable.dispatchEvent(new Event('input'));
        });
        editable.addEventListener('dragover', (event) => {
          if ([...event.dataTransfer.items].some((item) => item.kind === 'file')) {
            event.preventDefault();
          }
        });
        editable.addEventListener('drop', (event) => {
          event.preventDefault();
          const images = [...event.dataTransfer.files].filter((file) => file.type.startsWith('image/'));
          if (images.length) {
            emit('image-files', { files: images, x: event.clientX, y: event.clientY });
          }
        });
        editable.addEventListener('click', (event) => {
          if (event.target.closest('a')) {
            event.preventDefault();
          }
        });
        editorDocument.addEventListener('selectionchange', trackSelection);
        editorDocument.addEventListener('keydown', onShortcut);
        lastSnapshot = snapshot();
        savedHtml = lastSnapshot.html;
        beforeInput = null;
        lastInputType = null;
        resolve();
      };
      // WebKit needs allow-scripts for parent listeners; CSP still blocks authored scripts.
      documentFrame.srcdoc = `<!doctype html><html data-studio-document="${documentId}"><head>
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src ${authoringStyles}; img-src ${window.location.origin} https: data:; base-uri 'none'; form-action 'none'">
        <link rel="stylesheet" href="${authoringStyles}"></head>
        <body class="authoring">${content.innerHTML}</body></html>`;
    });
    updateFormatting();
    refreshPreview();
    const url = new URL(window.location);
    url.searchParams.set('path', pagePath);
    window.history.replaceState(null, '', url);
    emit('page', pagePath);
    return true;
  } catch (error) {
    if (pagePath) {
      pageInput.value = pagePath;
    }
    message(error.message, true);
    return false;
  } finally {
    setBusy(false);
  }
}

function clear({ welcome = true } = {}) {
  pagePath = null;
  revision = null;
  source = null;
  editable = null;
  selected = null;
  dirty = false;
  undoStack = [];
  redoStack = [];
  lastSnapshot = null;
  beforeInput = null;
  savedHtml = '';
  lastInputType = null;
  clearTimeout(changeTimer);
  documentFrame.onload = null;
  if (welcome) {
    documentFrame.srcdoc = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <link rel="stylesheet" href="${authoringStyles}"></head><body class="authoring welcome">
    <h1>Your next page starts here.</h1><p>Open Workspace to create a local page or choose an existing one.</p>
    <p>Edits stay in your project. Nothing is published automatically.</p></body></html>`;
  }
  previewFrame.removeAttribute('src');
  pageInput.value = '/';
  const open = $('#open-preview');
  if (open) {
    open.removeAttribute('href');
  }
  setBusy(false);
  emit('page', null);
}

const AGENT_KEY = 'aem-studio-ai-open';
let lastTab = 'outline';

function showTab(name) {
  const previous = document.querySelector('[role="tab"][id^="tab-"][aria-selected="true"]')?.id.slice(4);
  for (const tab of document.querySelectorAll('[role="tab"][id^="tab-"]')) {
    const active = tab.id === `tab-${name}`;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    $(`#${tab.getAttribute('aria-controls')}`).hidden = !active;
  }
  if (name !== 'ai') {
    lastTab = name;
  }
  try {
    window.localStorage.setItem(AGENT_KEY, String(name === 'ai'));
  } catch {
    // Private browsing may disable persistent storage.
  }
  emit('tab', name);
  if (name === 'ai' && previous !== 'ai') {
    emit('agent-open');
    document.dispatchEvent(new CustomEvent('aem-studio:agent-open', {
      detail: { path: pagePath || null, revision: revision || null, dirty },
    }));
  }
}

function closeAgent() {
  if (!$('#panel-ai')?.hidden) {
    showTab(lastTab);
    $(`#tab-${lastTab}`)?.focus();
  }
}

function initChrome() {
  hydrateIcons();
  initTooltips();
  initLayout();
  $('#dismiss-notice')?.addEventListener('click', () => {
    $('#workspace-notice').hidden = true;
  });
  $('#refresh-preview')?.addEventListener('click', refreshPreview);
  $('#ai-close')?.addEventListener('click', closeAgent);
  const tabs = [...document.querySelectorAll('[role="tab"][id^="tab-"]')];
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => showTab(tab.id.slice(4)));
    tab.addEventListener('keydown', (event) => {
      const step = {
        ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1,
      }[event.key];
      if (step || event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        let next = tabs[(index + (step || 0) + tabs.length) % tabs.length];
        if (event.key === 'Home' || event.key === 'End') {
          next = tabs[event.key === 'Home' ? 0 : tabs.length - 1];
        }
        showTab(next.id.slice(4));
        next.focus();
      }
    });
  });
  for (const button of document.querySelectorAll('#viewport button')) {
    button.addEventListener('click', () => {
      document.querySelectorAll('#viewport button').forEach((other) => other.setAttribute('aria-pressed', String(other === button)));
      previewFrame.style.width = button.dataset.width ? `${button.dataset.width}px` : '';
    });
  }
  for (const button of document.querySelectorAll('.view-switch button')) {
    button.addEventListener('click', () => {
      document.body.dataset.view = button.dataset.view;
      document.querySelectorAll('.view-switch button').forEach((other) => {
        other.setAttribute('aria-pressed', String(other === button));
      });
    });
  }
  const run = (command, value) => {
    if (busy || !editable) {
      return;
    }
    if (command === 'bold' && $('#format-bar [data-command="bold"]')?.dataset.blocked === 'true') {
      return;
    }
    const editorDocument = documentFrame.contentDocument;
    documentFrame.contentWindow.focus();
    editorDocument.execCommand('styleWithCSS', false, false);
    editorDocument.execCommand(command, false, value);
    changed();
  };
  const formatCommand = async (event) => {
    const button = event.currentTarget;
    let value;
    if (button.dataset.command === 'createLink') {
      const editor = editable;
      const selection = documentFrame.contentWindow.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      value = await dialog.prompt({
        title: 'Add a link',
        description: 'Link to a page in this site, a website, an email address, or a phone number.',
        label: 'Link URL',
        placeholder: '/about or https://example.com',
        confirmLabel: 'Add link',
      });
      if (editor !== editable || busy) {
        return;
      }
      if (!value) {
        return;
      }
      if (range) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      try {
        if (!['http:', 'https:', 'mailto:', 'tel:'].includes(new URL(value, window.location.origin).protocol)) {
          throw new Error();
        }
      } catch {
        message('Use a page path, or an http, https, mailto or tel link.', true);
        return;
      }
    }
    run(button.dataset.command, value);
  };
  for (const button of document.querySelectorAll('#format-bar [data-command]')) {
    button.dataset.idle = '';
    button.dataset.edit = '';
    // Keep the caret inside the document while using the toolbar.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', formatCommand);
  }
  const style = $('#format-block');
  if (style) {
    style.dataset.idle = '';
    style.dataset.edit = '';
    style.addEventListener('change', () => {
      if (style.value) {
        run('formatBlock', `<${style.value}>`);
      }
      updateFormatting();
    });
  }
  undoButton?.addEventListener('click', () => history());
  redoButton?.addEventListener('click', () => history(true));
  saveButton.addEventListener('click', save);
  reloadButton.addEventListener('click', () => pagePath && load(pagePath));
  $('#page-form').addEventListener('submit', (event) => {
    event.preventDefault();
    load(pageInput.value);
  });
  window.addEventListener('keydown', onShortcut);
  window.addEventListener('beforeunload', (event) => {
    if (dirty) {
      event.preventDefault();
      // eslint-disable-next-line no-param-reassign
      event.returnValue = '';
    }
  });
}

const studio = {
  route,
  request,
  mutate,
  message,
  setBusy,
  save,
  select,
  changed,
  transaction,
  targetSection,
  showTab,
  closeAgent,
  refreshPreview,
  clear,
  confirmDiscard,
  async navigate(url) {
    if (busy || !await confirmDiscard()) {
      return false;
    }
    const wasDirty = dirty;
    try {
      dirty = false;
      window.location.assign(url);
      return true;
    } catch (error) {
      dirty = wasDirty;
      throw error;
    }
  },
  confirm: dialog.confirm,
  prompt: dialog.prompt,
  open: load,
  emit,
  on: (type, listener) => events.addEventListener(type, (event) => listener(event.detail)),
  get editor() { return editable; },
  get busy() { return busy; },
  get pagePath() { return pagePath; },
  get revision() { return revision; },
  get dirty() { return dirty; },
  get selected() { return selected; },
  get html() { return editable ? cleanHtml() : null; },
};

async function startStudio() {
  if (document.body.hasAttribute('data-studio-launcher')) {
    ({ token } = await request(`${route}/session`));
    initSites(studio);
    return;
  }
  if (document.body.dataset.developerTools === 'enabled') {
    initDeveloper(studio);
  }
  initChrome();
  initEds(studio);
  initReset(studio);
  initChanges(studio);
  initAgentWorkspace(studio);
  initBlockVariants(studio);
  initPages(studio);
  initOutline(studio);
  initImages(studio);
  initBlockPicker(studio);
  clear({ welcome: false });
  const session = await request(`${route}/session`);
  ({ token } = session);
  studio.project = session.project;
  initSites(studio);
  if ($('#project-name') && session.project?.name) {
    $('#project-name').textContent = session.project.name;
    $('#project-name').title = session.project.name;
  }
  await initProjectConnections(studio, session.project);
  let reopen = false;
  try {
    reopen = window.localStorage.getItem(AGENT_KEY) === 'true';
  } catch {
    // Storage is optional.
  }
  if (!(await load(new URL(window.location).searchParams.get('path') || '/'))) {
    clear();
    showTab('pages');
  }
  if (reopen) {
    showTab('ai');
  }
}

try {
  await startStudio();
} catch (error) {
  message(error.message, true);
}
