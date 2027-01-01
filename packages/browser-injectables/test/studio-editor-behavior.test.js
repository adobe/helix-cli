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
/* global InputEvent, KeyboardEvent, MouseEvent, DataTransfer */
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';

async function waitFor(condition) {
  const end = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > end) {
      throw new Error('Editor operation did not finish.');
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

describe('Studio editor recovery and document formats', () => {
  let frame;
  let doc;
  let editor;
  let view;
  let originalFetch;
  let initialModel;
  const $ = (selector) => doc.querySelector(selector);
  const previewPath = new URL('./studio-preview.html', import.meta.url).pathname;
  before(async () => {
    window.localStorage.removeItem('aem-studio-ai-open');
    frame = document.createElement('iframe');
    const loaded = new Promise((resolve) => {
      frame.onload = resolve;
    });
    frame.src = `${new URL('./studio-preview.html', import.meta.url)}?path=${encodeURIComponent(previewPath)}`;
    document.body.append(frame);
    await loaded;
    const fixture = await (await fetch(new URL('./studio-fixture.html', import.meta.url))).text();
    frame.contentDocument.open();
    frame.contentDocument.write(fixture.replace('<script type="module">', `
      <div id="viewport"><button data-width="390">Mobile</button><button data-width="">Full width</button></div>
      <div class="view-switch"><button data-view="edit">Edit</button><button data-view="preview">Preview</button></div>
      <script type="module">`));
    frame.contentDocument.close();
    await waitFor(() => frame.contentWindow.ready
      && frame.contentDocument.querySelector('#document').contentDocument?.body?.isContentEditable);
    view = frame.contentWindow;
    doc = frame.contentDocument;
    editor = $('#document').contentDocument.body;
    const previous = editor;
    $('#page-path').value = previewPath;
    $('#page-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => $('#document').contentDocument?.body !== previous
      && $('#document').contentDocument?.body?.isContentEditable);
    editor = $('#document').contentDocument.body;
    originalFetch = view.fetch;
    initialModel = structuredClone(view.model);
  });
  beforeEach(async () => {
    view.fetch = originalFetch;
    view.model = structuredClone(initialModel);
    $('#tab-pages').click();
    const previous = editor;
    $('#reload').click();
    await waitFor(() => $('dialog[open]') || ($('#document').contentDocument?.body !== previous
      && $('#document').contentDocument?.body?.isContentEditable));
    if ($('dialog[open]')) {
      $('dialog[open] [value="confirm"]').click();
    }
    await waitFor(() => $('#document').contentDocument?.body !== previous
      && $('#document').contentDocument?.body?.isContentEditable);
    editor = $('#document').contentDocument.body;
  });
  after(() => frame.remove());
  async function load(html) {
    view.model = { html, revision: 'format-test' };
    const previous = editor;
    $('#reload').click();
    await waitFor(() => $('#document').contentDocument?.body !== previous
      && $('#document').contentDocument?.body?.isContentEditable);
    editor = $('#document').contentDocument.body;
  }
  function waitForSaved() {
    return waitFor(() => editor.isContentEditable && $('#save').disabled);
  }
  function edit(text, inputType = 'insertReplacementText') {
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true }));
    editor.querySelector('p').textContent = text;
    editor.dispatchEvent(new InputEvent('input', { inputType, bubbles: true }));
  }
  function selectText(node = editor.querySelector('p').firstChild, start = 0, end = node.length) {
    const range = editor.ownerDocument.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const selection = editor.ownerDocument.defaultView.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return selection;
  }
  async function answer(value) {
    await waitFor(() => $('dialog[open]'));
    const dialog = $('dialog[open]');
    const closed = new Promise((resolve) => {
      dialog.addEventListener('close', resolve, { once: true });
    });
    if (value !== null) {
      dialog.querySelector('input').value = value;
    }
    dialog.querySelector(value === null ? '[type="button"]' : '[value="confirm"]').click();
    await closed;
  }

  [
    ['body-wrapped fragment', '<body><div><p>Original</p></div></body>\n', (html) => {
      assert.match(html, /^<body>[\s\S]*<\/body>\n$/);
      assert.notInclude(html, '<html');
    }],
    ['unwrapped fragment', '<div><p>Original</p></div>', (html) => {
      assert.match(html, /^<div>[\s\S]*<\/div>$/);
      assert.notInclude(html, '<body');
    }],
    ['HTML without a doctype', '<html><head><title>Preserved title</title></head><body><main><div><p>Original</p></div></main></body></html>', (html) => {
      assert.match(html, /^<html>/);
      assert.include(html, '<title>Preserved title</title>');
      assert.notInclude(html, '<!doctype');
    }],
  ].forEach(([name, source, check]) => {
    it(`preserves the ${name} format across repeated saves`, async () => {
      await load(source);
      for (const text of ['First save', 'Second save']) {
        edit(text);
        $('#save').click();
        // eslint-disable-next-line no-await-in-loop
        await waitForSaved();
        check(view.model.html);
        assert.include(view.model.html, text);
      }
    });
  });

  it('restores relative media and each responsive descriptor without rewriting absolute or malformed URLs', async () => {
    await load('<main><div><p>Original</p><picture><source srcset="./a.png 1x, ../b.png 2x"><img src="./a.png" srcset="/root.png 1x, https://example.com/image.png 2x"></picture><img src="http://[invalid"></div></main>');
    const source = editor.querySelector('source');
    assert.notInclude(source.getAttribute('srcset'), './a.png');
    assert.equal(editor.querySelector('img[src="http://[invalid"]').getAttribute('src'), 'http://[invalid');
    edit('Media saved');
    $('#save').click();
    await waitFor(() => editor.isContentEditable && $('#save').disabled);
    assert.include(view.model.html, 'srcset="./a.png 1x, ../b.png 2x"');
    assert.include(view.model.html, 'srcset="/root.png 1x, https://example.com/image.png 2x"');
  });

  it('uses native history input events and redo shortcuts while preserving a selected text range', () => {
    selectText(undefined, 1, 4);
    edit('First change');
    const undo = new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true });
    editor.dispatchEvent(undo);
    assert.isTrue(undo.defaultPrevented);
    assert.equal(editor.querySelector('p').textContent, 'Original');
    const selection = editor.ownerDocument.defaultView.getSelection();
    assert.equal(selection.toString(), 'rig');
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyRedo', bubbles: true, cancelable: true }));
    assert.equal(editor.querySelector('p').textContent, 'First change');
    editor.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'z', ctrlKey: true, bubbles: true, cancelable: true,
    }));
    assert.equal(editor.querySelector('p').textContent, 'Original');
    editor.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'y', ctrlKey: true, bubbles: true, cancelable: true,
    }));
    assert.equal(editor.querySelector('p').textContent, 'First change');
  });

  it('coalesces adjacent text input but separates changed selections into distinct undo steps', () => {
    const caret = (offset) => selectText(editor.querySelector('p').firstChild, offset, offset);
    caret(0);
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText' }));
    editor.querySelector('p').firstChild.insertData(0, 'A');
    caret(1);
    editor.dispatchEvent(new InputEvent('input', { inputType: 'insertText' }));
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText' }));
    editor.querySelector('p').firstChild.insertData(1, 'B');
    caret(2);
    editor.dispatchEvent(new InputEvent('input', { inputType: 'insertText' }));
    caret(0);
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText' }));
    editor.querySelector('p').firstChild.insertData(0, 'C');
    caret(1);
    editor.dispatchEvent(new InputEvent('input', { inputType: 'insertText' }));
    $('#undo').click();
    assert.equal(editor.querySelector('p').textContent, 'ABOriginal');
    $('#undo').click();
    assert.equal(editor.querySelector('p').textContent, 'Original');
  });

  it('limits undo history to the latest fifty edits', () => {
    for (let index = 0; index < 52; index += 1) {
      edit(`Version ${index}`);
    }
    for (let index = 0; index < 50; index += 1) {
      $('#undo').click();
    }
    assert.equal(editor.querySelector('p').textContent, 'Version 1');
    assert.isTrue($('#undo').disabled);
    $('#redo').click();
    assert.equal(editor.querySelector('p').textContent, 'Version 2');
  });

  it('uploads pasted and dropped image files while ignoring non-image files', async () => {
    const uploads = [];
    const original = view.fetch;
    view.fetch = async (url, options) => {
      if (!new URL(url, location.origin).pathname.endsWith('/media')) {
        return original(url, options);
      }
      uploads.push(JSON.parse(options.body));
      return {
        ok: true,
        async json() { return { src: 'data:image/png;base64,aW1hZ2U=' }; },
      };
    };
    const image = new File(['image'], 'photo.png', { type: 'image/png' });
    const text = new File(['text'], 'notes.txt', { type: 'text/plain' });
    const transfer = new DataTransfer();
    transfer.items.add(image);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: transfer });
    editor.dispatchEvent(paste);
    await waitFor(() => editor.querySelectorAll('img').length === 1 && editor.isContentEditable);
    assert.isTrue(paste.defaultPrevented);
    const drop = (files) => {
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { files } });
      Object.defineProperty(event, 'clientX', { value: 1 });
      Object.defineProperty(event, 'clientY', { value: 1 });
      editor.dispatchEvent(event);
    };
    drop([text]);
    drop([image, text]);
    await waitFor(() => editor.querySelectorAll('img').length === 2 && editor.isContentEditable);
    assert.lengthOf(uploads, 2);
    assert.equal(uploads[0].page, previewPath);
    const drag = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperty(drag, 'dataTransfer', { value: transfer });
    editor.dispatchEvent(drag);
    assert.isTrue(drag.defaultPrevented);
  });

  it('does not paste text without a selection or follow authored links', async () => {
    await load('<main><div><p><a href="/elsewhere">Link</a></p></div></main>');
    editor.ownerDocument.defaultView.getSelection().removeAllRanges();
    const before = editor.innerHTML;
    const event = new Event('paste', { cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { files: [], getData: () => 'Not inserted' } });
    editor.dispatchEvent(event);
    assert.equal(editor.innerHTML, before);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    editor.querySelector('a').dispatchEvent(click);
    assert.isTrue(click.defaultPrevented);
  });

  it('does not save while a formatting dialog is open and leaves cancelled links unchanged', async () => {
    selectText();
    edit('Unsaved text');
    selectText();
    const before = editor.querySelector('p').innerHTML;
    $('[data-command="createLink"]').click();
    await waitFor(() => $('dialog[open]'));
    view.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }));
    assert.equal(view.model.revision, 'original');
    await answer(null);
    assert.equal(editor.querySelector('p').innerHTML, before);
    assert.isFalse($('#save').disabled);
  });

  it('recovers unsaved content after network and JSON failures and renews an expired token', async () => {
    edit('Keep across server restarts');
    view.offline = true;
    $('#save').click();
    await waitFor(() => $('#notice-message').textContent.includes('Cannot reach'));
    assert.include(editor.textContent, 'Keep across server restarts');
    view.offline = false;
    view.unreadableResponse = true;
    $('#save').click();
    await waitFor(() => $('#notice-message').textContent.includes('unreadable response'));
    view.unreadableResponse = false;
    view.requireToken = 'studio-token';
    view.sessionToken = 'studio-token';
    $('#save').click();
    await waitForSaved();
    assert.equal(view.savedToken, 'studio-token');
    assert.include(view.model.html, 'Keep across server restarts');
    delete view.requireToken;
  });

  it('keeps composition intact and makes its completed text one undo step', () => {
    editor.dispatchEvent(new Event('compositionstart'));
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertCompositionText', isComposing: true }));
    editor.querySelector('p').textContent = 'Composing';
    editor.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', isComposing: true }));
    editor.querySelector('p').textContent = 'Completed composition';
    editor.dispatchEvent(new Event('compositionend'));
    $('#undo').click();
    assert.equal(editor.querySelector('p').textContent, 'Original');
    $('#redo').click();
    assert.equal(editor.querySelector('p').textContent, 'Completed composition');
  });

  it('pastes only plain text into the selected range and places the caret after the pasted content', () => {
    selectText(undefined, 1, 4);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', {
      value: { files: [], getData: () => '<img onerror=alert(1)>' },
    });
    editor.dispatchEvent(paste);
    assert.equal(editor.querySelector('p').textContent, 'O<img onerror=alert(1)>inal');
    assert.isNull(editor.querySelector('img'));
    assert.isTrue(editor.ownerDocument.defaultView.getSelection().isCollapsed);
    $('#undo').click();
    assert.equal(editor.querySelector('p').textContent, 'Original');
  });

  it('uses the formatting toolbar, restores the selected range for links, and rejects unsafe protocols', async () => {
    selectText();
    const bold = $('[data-command="bold"]');
    const down = new MouseEvent('mousedown', { cancelable: true });
    bold.dispatchEvent(down);
    assert.isTrue(down.defaultPrevented);
    bold.click();
    assert.exists(editor.querySelector('b, strong'));
    $('[data-command="removeFormat"]').click();
    assert.isNull(editor.querySelector('b, strong'));
    selectText(editor.querySelector('p').firstChild);
    $('[data-command="createLink"]').click();
    // eslint-disable-next-line no-script-url
    await answer('javascript:alert(1)');
    await waitFor(() => $('#notice-message').textContent.includes('http, https'));
    assert.isNull(editor.querySelector('a'));
    $('[data-command="createLink"]').click();
    await answer('/about');
    await waitFor(() => editor.querySelector('a'));
    assert.equal(editor.querySelector('a').getAttribute('href'), '/about');
  });

  it('enforces heading weight for keyboard and beforeinput formatting without blocking paragraph styles', async () => {
    await load('<main><div><h2>Heading</h2><p>Paragraph</p></div></main>');
    const heading = editor.querySelector('h2');
    editor.ownerDocument.defaultView.focus();
    selectText(heading.firstChild);
    editor.ownerDocument.dispatchEvent(new Event('selectionchange'));
    const bold = $('[data-command="bold"]');
    assert.isTrue(bold.disabled);
    const shortcut = new KeyboardEvent('keydown', {
      key: 'b', ctrlKey: true, bubbles: true, cancelable: true,
    });
    heading.dispatchEvent(shortcut);
    assert.isTrue(shortcut.defaultPrevented);
    const input = new InputEvent('beforeinput', { inputType: 'formatBold', cancelable: true });
    editor.dispatchEvent(input);
    assert.isTrue(input.defaultPrevented);
    assert.isNull(heading.querySelector('b, strong'));
    selectText(editor.querySelector('p').firstChild);
    editor.ownerDocument.dispatchEvent(new Event('selectionchange'));
    $('#format-block').value = 'h2';
    $('#format-block').dispatchEvent(new Event('change'));
    assert.equal(editor.querySelectorAll('h2').length, 2);
    $('#format-block').value = '';
    $('#format-block').dispatchEvent(new Event('change'));
  });

  it('navigates tabs with Home, End and arrow keys, closes AI back to the last panel, and resizes only preview', () => {
    $('#tab-outline').click();
    $('#tab-outline').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', cancelable: true }));
    assert.equal($('#tab-ai').getAttribute('aria-selected'), 'true');
    $('#ai-close').click();
    assert.equal($('#tab-outline').getAttribute('aria-selected'), 'true');
    $('#tab-outline').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', cancelable: true }));
    assert.equal($('#tab-pages').getAttribute('aria-selected'), 'true');
    $('#tab-pages').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true }));
    assert.equal($('#tab-ai').getAttribute('aria-selected'), 'true');
    $('#tab-ai').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }));
    assert.equal($('#tab-pages').getAttribute('aria-selected'), 'true');
    $('#viewport [data-width="390"]').click();
    assert.equal($('#preview').style.width, '390px');
    $('#viewport [data-width=""]').click();
    assert.equal($('#preview').style.width, '');
    $('.view-switch [data-view="preview"]').click();
    assert.equal(doc.body.dataset.view, 'preview');
    $('.view-switch [data-view="edit"]').click();
    assert.equal(doc.body.dataset.view, 'edit');
    $('#refresh-preview').click();
    assert.exists(new URL($('#preview').src).searchParams.get('_studio'));
  });

  it('cancels unsaved navigation and restores the current path after failed loading', async () => {
    edit('Uncommitted changes');
    $('#page-path').value = '/missing';
    $('#page-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => $('dialog[open]'));
    await answer(null);
    assert.include(editor.textContent, 'Uncommitted changes');
    $('#page-path').value = '/missing';
    $('#page-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => $('dialog[open]'));
    $('dialog[open] [value="confirm"]').click();
    await waitFor(() => $('#notice-message').textContent.includes('not found'));
    assert.equal($('#page-path').value, previewPath);
    assert.include(editor.textContent, 'Uncommitted changes');
  });

  it('does not apply a link to a different document opened while the link dialog is pending', async () => {
    selectText();
    $('[data-command="createLink"]').click();
    await waitFor(() => $('dialog[open]'));
    const previous = editor;
    $('#reload').click();
    await waitFor(() => $('#document').contentDocument?.body !== previous
      && $('#document').contentDocument?.body?.isContentEditable);
    editor = $('#document').contentDocument.body;
    await answer('/about');
    assert.isNull(editor.querySelector('a'));
    assert.isTrue($('#save').disabled);
  });

  it('keeps a boundary outline move out of history and warns before leaving only while unsaved', async () => {
    $('#tab-outline').click();
    $('#outline .block > .select').click();
    $('#outline [aria-label="Move Hero up"]').click();
    assert.isTrue($('#undo').disabled);
    const clean = new Event('beforeunload', { cancelable: true });
    view.dispatchEvent(clean);
    assert.isFalse(clean.defaultPrevented);
    edit('Must save before leaving');
    const dirty = new Event('beforeunload', { cancelable: true });
    view.dispatchEvent(dirty);
    assert.isTrue(dirty.defaultPrevented);
    $('#save').click();
    await waitForSaved();
    const saved = new Event('beforeunload', { cancelable: true });
    view.dispatchEvent(saved);
    assert.isFalse(saved.defaultPrevented);
  });

  it('ignores history commands without edits and saves with the document keyboard shortcut', async () => {
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyUndo', cancelable: true }));
    assert.isTrue($('#undo').disabled);
    editor.ownerDocument.defaultView.focus();
    editor.ownerDocument.defaultView.getSelection().removeAllRanges();
    editor.ownerDocument.dispatchEvent(new Event('selectionchange'));
    edit('Keyboard save');
    editor.dispatchEvent(new KeyboardEvent('keydown', {
      key: 's', ctrlKey: true, bubbles: true, cancelable: true,
    }));
    await waitForSaved();
    assert.include(view.model.html, 'Keyboard save');
    editor.dispatchEvent(new KeyboardEvent('keydown', {
      key: 's', ctrlKey: true, bubbles: true, cancelable: true,
    }));
    assert.isTrue($('#save').disabled);
  });

  it('retains the document and recovery controls after a server error without a message', async () => {
    edit('Keep after generic failure');
    const original = view.fetch;
    view.fetch = async (url, options) => {
      if (options?.method === 'PUT') {
        return {
          ok: false,
          status: 503,
          async json() { return {}; },
        };
      }
      return original(url, options);
    };
    $('#save').click();
    await waitFor(() => $('#notice-message').textContent.includes('(503)'));
    assert.include(editor.textContent, 'Keep after generic failure');
    assert.isTrue(editor.isContentEditable);
    assert.isFalse($('#save').disabled);
    $('#dismiss-notice').click();
    assert.isTrue($('#workspace-notice').hidden);
  });

  it('clears the last deleted page and prevents stale saves or history changes in the welcome document', async () => {
    view.pages = [{ path: previewPath, title: 'Only page' }];
    $('#page-refresh').click();
    await waitFor(() => $('#page-count').textContent === '1' && $('#page-list .row-action'));
    $('#page-list .row-action').click();
    await waitFor(() => $('dialog[open]'));
    $('dialog[open] [value="confirm"]').click();
    await waitFor(() => $('#state').textContent === 'No page');
    await waitFor(() => $('#document').contentDocument?.body?.textContent.includes('Your next page'));
    assert.isTrue($('#save').disabled);
    assert.isTrue($('#reload').disabled);
    assert.isFalse($('#open-preview').hasAttribute('href'));
    view.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }));
    assert.equal($('#state').textContent, 'No page');
  });
});
