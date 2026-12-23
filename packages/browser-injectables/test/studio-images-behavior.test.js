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
/* global DataTransfer, MouseEvent, KeyboardEvent */
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';

async function waitFor(condition) {
  const end = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > end) {
      throw new Error('Image operation did not finish.');
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

describe('Studio image editing', () => {
  let frame;
  let view;
  let doc;
  let studio;
  let editor;
  let content;
  let fileReader;
  const placeNodes = (...args) => view.images.placeNodes(...args);
  const file = (name = 'photo.png', type = 'image/png') => new File(['image'], name, { type });
  const emit = (type, detail) => view.listeners[type]?.forEach((fn) => fn(detail));
  const clickImage = () => editor.querySelector('img').click();
  const control = (kind) => editor.ownerDocument.querySelector(`[data-image-action="${kind}"]`);
  const upload = (files, details = {}) => emit('image-files', { files, ...details });
  const selectFiles = (files) => {
    const data = new DataTransfer();
    files.forEach((entry) => data.items.add(entry));
    const picker = doc.querySelector('input[type="file"]');
    picker.files = data.files;
    picker.dispatchEvent(new Event('change'));
  };
  before(async () => {
    frame = document.createElement('iframe');
    frame.srcdoc = `<script type="module">
      window.images = await import(${JSON.stringify(new URL('../src/studio-images.js', import.meta.url).href)});
    </script>`;
    document.body.append(frame);
    await waitFor(() => frame.contentWindow.images);
    view = frame.contentWindow;
    doc = frame.contentDocument;
    fileReader = view.FileReader;
  });
  beforeEach(async () => {
    doc.body.innerHTML = '<button id="insert-image">Image</button>';
    content = doc.createElement('iframe');
    const loaded = new Promise((resolve) => {
      content.onload = resolve;
    });
    content.srcdoc = '<!doctype html><body><div><p>Before</p><p><picture><source srcset="data:image/png;base64,aW1hZ2U="><img src="data:image/png;base64,aW1hZ2U=" alt="Old" width="40" height="20" srcset="data:image/png;base64,aW1hZ2U= 1x"></picture></p><p>After</p></div>';
    doc.body.append(content);
    await loaded;
    editor = content.contentDocument.body;
    view.listeners = {};
    view.messages = [];
    view.calls = [];
    studio = {
      editor,
      route: '/studio',
      pagePath: '/article',
      busy: false,
      answer: 'Accessible description',
      on(type, fn) { (view.listeners[type] ||= []).push(fn); },
      setBusy(value) { this.busy = value; },
      message(...args) { view.messages.push(args); },
      targetSection() { return this.editor?.firstElementChild; },
      transaction(fn) { return this.cancelTransaction ? false : fn(); },
      async mutate(...args) {
        view.calls.push(args);
        if (this.fail) {
          throw new Error('Upload refused');
        }
        if (this.uploadWait) {
          await this.uploadWait;
        }
        return { src: 'data:image/png;base64,aW1hZ2U=' };
      },
      async prompt(options) {
        this.promptOptions = options;
        return this.answer;
      },
    };
    view.images.initImages(studio);
    emit('page');
  });
  afterEach(() => {
    content.remove();
    view.FileReader = fileReader;
  });
  after(() => frame.remove());

  it('places images after the caret item, inside cells, after blocks, and in fallback sections', () => {
    const node = () => doc.createElement('p');
    const range = doc.createRange();
    range.setStart(editor.querySelector('p').firstChild, 2);
    let inserted = node();
    placeNodes(editor, range, [inserted]);
    assert.equal(inserted.previousElementSibling.textContent, 'Before');
    const block = doc.createElement('div');
    block.className = 'hero';
    block.innerHTML = '<div><div><p>Cell</p></div></div>';
    editor.firstElementChild.append(block);
    range.setStart(block.querySelector('p').firstChild, 0);
    inserted = node();
    placeNodes(editor, range, [inserted]);
    assert.equal(inserted.parentElement, block.firstElementChild.firstElementChild);
    range.setStart(block, 0);
    inserted = node();
    placeNodes(editor, range, [inserted]);
    assert.equal(inserted.previousElementSibling, block);
    const table = doc.createElement('table');
    table.innerHTML = '<tr><td>Cell</td></tr>';
    editor.firstElementChild.append(table);
    range.setStart(table.querySelector('td'), 0);
    inserted = node();
    placeNodes(editor, range, [inserted]);
    assert.equal(inserted.parentElement.tagName, 'TD');
    range.setStart(doc.body, 0);
    inserted = node();
    placeNodes(editor, range, [inserted], editor.firstElementChild);
    assert.equal(inserted.parentElement, editor.firstElementChild);
    editor.replaceChildren();
    inserted = node();
    placeNodes(editor, null, [inserted]);
    assert.equal(inserted.parentElement.parentElement, editor);
  });

  it('uploads multiple files as one insertion and sends base64 with the page path', async () => {
    upload([file(), file('second.webp', 'image/webp')]);
    await waitFor(() => view.messages.length);
    assert.equal(editor.querySelectorAll('img').length, 3);
    assert.deepEqual(Array.from(view.calls[0]), ['/studio/media', 'POST', { page: '/article', data: 'aW1hZ2U=' }]);
    assert.include(view.messages[0][0], '2 images added');
    assert.isFalse(studio.busy);
    assert.isFalse(editor.ownerDocument.querySelector('.studio-image-bar').hidden);
  });

  it('inserts using the picker and preserves the caret saved before choosing a file', async () => {
    const range = doc.createRange();
    range.setStart(editor.querySelector('p').firstChild, 1);
    editor.ownerDocument.defaultView.getSelection().removeAllRanges();
    editor.ownerDocument.defaultView.getSelection().addRange(range);
    const button = doc.querySelector('#insert-image');
    const down = new MouseEvent('mousedown', { cancelable: true });
    button.dispatchEvent(down);
    assert.isTrue(down.defaultPrevented);
    button.click();
    assert.isTrue(doc.querySelector('input').multiple);
    selectFiles([file()]);
    await waitFor(() => view.messages.length);
    assert.exists(editor.firstElementChild.children[1].querySelector('img'));
    assert.include(view.messages[0][0], 'Image added');
  });

  [
    ['unsupported files', [file('notes.txt', 'text/plain')], 'not a supported image'],
    ['oversized files', [{ name: 'large.jpg', type: 'image/jpeg', size: 10485761 }], 'larger than 10 MB'],
    ['server failures', [file()], 'Upload refused'],
  ].forEach(([description, files, text]) => {
    it(`rejects ${description} without modifying the document and releases busy state`, async () => {
      studio.fail = description === 'server failures';
      const before = editor.innerHTML;
      upload(files);
      await waitFor(() => view.messages.length);
      assert.equal(editor.innerHTML, before);
      assert.include(view.messages[0][0], text);
      assert.isTrue(view.messages[0][1]);
      assert.isFalse(studio.busy);
    });
  });

  it('reports file-read errors before making a media request', async () => {
    view.FileReader = class {
      readAsDataURL() { this.onerror(); }
    };
    upload([file()]);
    await waitFor(() => view.messages.length);
    assert.equal(view.messages[0][0], 'Could not read photo.png.');
    assert.lengthOf(view.calls, 0);
  });

  it('discards an upload when the editor changes during the request', async () => {
    let finish;
    studio.uploadWait = new Promise((resolve) => {
      finish = resolve;
    });
    upload([file()]);
    await waitFor(() => view.calls.length);
    studio.editor = doc.createElement('main');
    finish();
    await waitFor(() => !studio.busy);
    assert.equal(editor.querySelectorAll('img').length, 1);
    assert.lengthOf(view.messages, 0);
  });

  it('replaces an image and removes obsolete responsive attributes', async () => {
    clickImage();
    control('replace').click();
    assert.isFalse(doc.querySelector('input').multiple);
    selectFiles([file()]);
    await waitFor(() => view.messages.length);
    const img = editor.querySelector('img');
    assert.equal(img.getAttribute('src'), 'data:image/png;base64,aW1hZ2U=');
    assert.isNull(editor.querySelector('source'));
    for (const name of ['srcset', 'width', 'height']) {
      assert.isFalse(img.hasAttribute(name));
    }
    assert.include(view.messages[0][0], 'Image replaced');
  });

  it('does not replace an image removed while its upload is pending', async () => {
    let finish;
    studio.uploadWait = new Promise((resolve) => {
      finish = resolve;
    });
    clickImage();
    control('replace').click();
    selectFiles([file()]);
    await waitFor(() => view.calls.length);
    editor.querySelector('img').remove();
    finish();
    await waitFor(() => !studio.busy);
    assert.lengthOf(view.messages, 0);
  });

  it('edits alt text, preserves cancelled edits, and ignores unchanged values', async () => {
    clickImage();
    control('alt').click();
    await waitFor(() => view.messages.length);
    assert.equal(studio.promptOptions.value, 'Old');
    assert.equal(editor.querySelector('img').alt, 'Accessible description');
    view.messages.length = 0;
    control('alt').click();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    assert.lengthOf(view.messages, 0);
    studio.answer = null;
    control('alt').click();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    assert.equal(editor.querySelector('img').alt, 'Accessible description');
  });

  it('removes standalone picture paragraphs but keeps surrounding text for inline images', () => {
    clickImage();
    control('remove').click();
    assert.equal(editor.firstElementChild.children.length, 2);
    assert.include(view.messages[0][0], 'Image removed');
    editor.querySelector('p').innerHTML = 'Keep <img src="data:image/png;base64,aW1hZ2U="> text';
    clickImage();
    control('remove').click();
    assert.equal(editor.querySelector('p').textContent, 'Keep  text');
  });

  it('hides the toolbar on outside clicks, Escape, busy changes and detached images', () => {
    clickImage();
    const bar = editor.ownerDocument.querySelector('.studio-image-bar');
    assert.isFalse(bar.hidden);
    control('alt').dispatchEvent(new MouseEvent('mousedown', { cancelable: true }));
    editor.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    assert.isTrue(bar.hidden);
    clickImage();
    editor.querySelector('p').click();
    assert.isTrue(bar.hidden);
    clickImage();
    studio.busy = true;
    control('remove').click();
    assert.exists(editor.querySelector('img'));
    emit('change');
    assert.isTrue(bar.hidden);
    studio.busy = false;
    clickImage();
    editor.querySelector('img').remove();
    editor.ownerDocument.defaultView.dispatchEvent(new Event('resize'));
    assert.isTrue(bar.hidden);
  });

  it('ignores empty, busy, and missing-editor insertions and cancelled picker actions', async () => {
    selectFiles([file()]);
    doc.querySelector('#insert-image').click();
    selectFiles([]);
    upload([]);
    studio.busy = true;
    upload([file()]);
    doc.querySelector('#insert-image').click();
    studio.editor = null;
    emit('page');
    upload([file()]);
    emit('change');
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    assert.lengthOf(view.calls, 0);
  });

  it('uses drop coordinates through both caret APIs and falls back when no position exists', async () => {
    const range = doc.createRange();
    range.setStart(editor.querySelector('p').firstChild, 0);
    const editorDoc = editor.ownerDocument;
    Object.defineProperty(editorDoc, 'caretRangeFromPoint', { configurable: true, value: () => range });
    upload([file()], { x: 1, y: 1 });
    await waitFor(() => view.messages.length === 1);
    Object.defineProperty(editorDoc, 'caretRangeFromPoint', { configurable: true, value: undefined });
    Object.defineProperty(editorDoc, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: editor.querySelector('p').firstChild, offset: 1 }),
    });
    upload([file()], { x: 1, y: 1 });
    await waitFor(() => view.messages.length === 2);
    Object.defineProperty(editorDoc, 'caretPositionFromPoint', { configurable: true, value: () => null });
    upload([file()], { x: 1, y: 1 });
    await waitFor(() => view.messages.length === 3);
    assert.equal(editor.querySelectorAll('img').length, 4);
  });
});
