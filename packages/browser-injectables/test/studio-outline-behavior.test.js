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
/* global PointerEvent, MouseEvent */
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';

async function waitFor(condition) {
  const end = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > end) {
      throw new Error('Outline did not update.');
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

describe('Studio outline editing behaviors', () => {
  let frame;
  let view;
  let doc;
  let studio;
  let editor;
  let content;
  const duplicate = (...args) => view.outline.duplicate(...args);
  const hoverTargets = (...args) => view.outline.hoverTargets(...args);
  const move = (...args) => view.outline.move(...args);
  const emit = (type, detail) => view.listeners[type]?.forEach((fn) => fn(detail));
  const action = (label) => {
    const button = doc.querySelector(`[aria-label="${label}"]`);
    assert.exists(button, label);
    button.click();
  };
  const field = (name, value) => {
    const input = doc.querySelector(`#inspector-${name}`);
    input.value = value;
    input.closest('form').dispatchEvent(new Event('submit', { cancelable: true }));
  };
  const hover = (node) => node.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
  before(async () => {
    frame = document.createElement('iframe');
    frame.srcdoc = `<script type="module">
      window.outline = await import(${JSON.stringify(new URL('../src/studio-outline.js', import.meta.url).href)});
    </script>`;
    document.body.append(frame);
    await waitFor(() => frame.contentWindow.outline);
    view = frame.contentWindow;
    doc = frame.contentDocument;
  });
  beforeEach(async () => {
    doc.body.innerHTML = '<button id="add-section">Section</button><ol id="outline"></ol><div id="inspector"></div>';
    content = doc.createElement('iframe');
    const loaded = new Promise((resolve) => {
      content.onload = resolve;
    });
    content.srcdoc = '<!doctype html><body><div><p>Introduction</p><div class="hero compact"><div><div>First</div><div>A</div></div><div><div>Second</div><div>B</div></div></div><p>After</p></div><div><p>Other section</p></div>';
    doc.body.append(content);
    await loaded;
    editor = content.contentDocument.body;
    view.listeners = {};
    view.messages = [];
    view.emitted = [];
    studio = {
      editor,
      busy: false,
      selected: null,
      answer: true,
      on(type, fn) { (view.listeners[type] ||= []).push(fn); },
      emit(type, detail) { view.emitted.push({ type, detail }); },
      message(...args) { view.messages.push(args); },
      transaction(fn) { return this.cancelTransaction ? false : fn(); },
      targetSection() {
        return this.target === undefined ? this.editor.firstElementChild : this.target;
      },
      select(node) {
        this.selected = node;
        emit('select', node);
      },
      showTab(name) { this.tab = name; },
      async confirm(options) {
        this.confirmOptions = options;
        return this.answer;
      },
    };
    view.outline.initOutline(studio);
    emit('page');
  });
  afterEach(() => content.remove());
  after(() => frame.remove());

  it('moves blocks across section boundaries and removes only empty source sections', () => {
    const block = editor.querySelector('.hero');
    assert.isTrue(move(block, -1));
    assert.equal(block.nextElementSibling.textContent, 'Introduction');
    assert.isFalse(move(editor.firstElementChild, -1));
    assert.isFalse(move(block, -1));
    editor.firstElementChild.replaceChildren(block);
    const next = editor.children[1];
    assert.isTrue(move(block, 1));
    assert.equal(block.parentElement, next);
    assert.equal(editor.children.length, 1);
    const previous = doc.createElement('div');
    previous.innerHTML = '<p>Previous</p>';
    editor.prepend(previous);
    assert.isTrue(move(block, -1));
    assert.equal(block.parentElement, previous);
    assert.equal(previous.lastElementChild, block);
  });

  it('duplicates content without copying editor-only selection markers', () => {
    const block = editor.querySelector('.hero');
    block.setAttribute('data-studio-selected', '');
    block.firstElementChild.setAttribute('data-studio-selected', '');
    const copy = duplicate(block);
    assert.equal(copy.previousElementSibling, block);
    assert.equal(copy.textContent, block.textContent);
    assert.isFalse(copy.hasAttribute('data-studio-selected'));
    assert.isNull(copy.querySelector('[data-studio-selected]'));
  });

  it('finds hover items from text descendants, sections, and outside nodes', () => {
    const block = editor.querySelector('.hero');
    const text = block.firstElementChild.firstElementChild.firstChild;
    assert.equal(hoverTargets(text, editor).item, block);
    assert.equal(hoverTargets(editor.firstElementChild, editor).section, editor.firstElementChild);
    assert.isNull(hoverTargets(editor, editor).item);
    assert.isNull(hoverTargets(doc.body, editor).section);
    assert.isNull(hoverTargets(null, editor).item);
    const loose = doc.createElement('p');
    editor.append(loose);
    assert.equal(hoverTargets(loose, editor).item, loose);
    assert.isNull(hoverTargets(loose, editor).section);
  });

  it('edits block names and variants, validates empty names, and changes row/column structure', () => {
    const block = editor.querySelector('.hero');
    studio.select(block);
    field('name', '!!!');
    assert.equal(block.className, 'hero compact');
    assert.include(view.messages[0][0], 'Block names');
    field('name', 'Feature Cards');
    field('variants', 'Dark Wide, Compact');
    assert.equal(block.className, 'feature-cards dark-wide compact');
    action('Add a row');
    assert.equal(block.children.length, 3);
    action('Move row 3 up');
    assert.include(block.children[1].textContent, 'New content');
    action('Move row 2 down');
    assert.include(block.lastElementChild.textContent, 'New content');
    action('Move row 1 up');
    action('Move row 3 down');
    action('Add a column');
    assert.equal(block.firstElementChild.children.length, 3);
    action('Remove the last column');
    action('Remove the last column');
    assert.equal(block.firstElementChild.children.length, 1);
    action('Remove the last column');
    assert.equal(block.firstElementChild.children.length, 1);
    action('Delete row 3');
    action('Delete row 2');
    action('Delete row 1');
    assert.equal(block.children.length, 1);
    assert.include(view.messages.at(-1)[0], 'at least one row');
    [...doc.querySelectorAll('#inspector button')]
      .find((button) => button.textContent.includes('Create / compare variants')).click();
    assert.equal(view.emitted.at(-1).type, 'block-variants');
  });

  it('edits section styles, opens block insertion, and inserts sections after the target or at the end', () => {
    const section = editor.firstElementChild;
    studio.select(section);
    field('style', 'Dark Wide, Highlight');
    assert.include(section.textContent.toLowerCase(), 'dark-wide, highlight');
    [...doc.querySelectorAll('#inspector button')].find((button) => button.textContent.includes('Insert block')).click();
    assert.equal(studio.tab, 'blocks');
    doc.querySelector('#add-section').click();
    assert.equal(editor.children[1].textContent, 'New section');
    studio.target = null;
    doc.querySelector('#add-section').click();
    assert.equal(editor.lastElementChild.textContent, 'New section');
    assert.equal(studio.selected, editor.lastElementChild);
  });

  it('keeps collapsed groups stable, selects the section when collapsing a selected child and expands on selection', () => {
    const block = editor.querySelector('.hero');
    studio.select(block);
    action('Collapse Section 1');
    assert.equal(studio.selected, editor.firstElementChild);
    assert.isTrue(doc.querySelector('#outline-section-0').hidden);
    assert.equal(doc.activeElement.getAttribute('aria-label'), 'Expand Section 1');
    action('Expand Section 1');
    assert.isFalse(doc.querySelector('#outline-section-0').hidden);
    action('Collapse Section 1');
    emit('change');
    assert.isTrue(doc.querySelector('#outline-section-0').hidden);
    studio.select(block);
    assert.isFalse(doc.querySelector('#outline-section-0').hidden);
    assert.equal(doc.querySelector('.block [aria-current]').textContent.includes('Hero'), true);
    doc.querySelector('.section > .select').click();
    assert.equal(studio.selected, editor.firstElementChild);
  });

  it('runs outline structural actions and emits variants for the selected block', () => {
    const block = editor.querySelector('.hero');
    action('Create variant of Hero (compact)');
    assert.equal(studio.selected, block);
    assert.equal(view.emitted.at(-1).detail.node, block);
    action('Move Hero (compact) up');
    assert.equal(editor.firstElementChild.firstElementChild, block);
    action('Move Hero (compact) down');
    action('Duplicate Hero (compact)');
    assert.equal(editor.querySelectorAll('.hero').length, 2);
    action('Delete Hero (compact)');
    assert.equal(editor.querySelectorAll('.hero').length, 1);
    assert.include(view.messages.at(-1)[0], 'Deleted Hero');
    studio.cancelTransaction = true;
    action('Delete Hero (compact)');
    assert.equal(editor.querySelectorAll('.hero').length, 1);
  });

  [
    ['block', '<div class="hero"><div><div>Content</div></div></div>', 'Delete Hero?'],
    ['image', '<p><picture><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></picture></p>', 'Delete this image?'],
    ['content', '<p>Paragraph text</p>', 'Delete this content?'],
    ['section', '<p>Section text</p>', 'Delete Section 1?'],
  ].forEach(([kind, markup, expected]) => {
    it(`confirms hovered ${kind} deletion and keeps floating controls out of authored content`, async () => {
      editor.firstElementChild.innerHTML = markup;
      hover(editor.firstElementChild.firstElementChild);
      const button = editor.ownerDocument.querySelector(`.studio-delete-${kind === 'section' ? 'section' : 'item'}`);
      assert.isFalse(button.hidden);
      assert.isFalse(editor.contains(button));
      const down = new MouseEvent('mousedown', { cancelable: true });
      button.dispatchEvent(down);
      assert.isTrue(down.defaultPrevented);
      hover(button);
      button.click();
      await waitFor(() => view.messages.length);
      assert.equal(studio.confirmOptions.title, expected);
      assert.isTrue(studio.confirmOptions.danger);
      assert.include(view.messages[0][0], 'Use Undo');
      assert.isNull(studio.selected);
      assert.isTrue(button.hidden);
      assert.equal(editor.firstElementChild.textContent, kind === 'section' ? 'Other section' : '');
    });
  });

  it('preserves cancelled hover deletion and hides controls on leave, busy state, or detached targets', async () => {
    const block = editor.querySelector('.hero');
    studio.answer = false;
    hover(block);
    const button = editor.ownerDocument.querySelector('.studio-delete-item');
    button.click();
    await waitFor(() => studio.confirmOptions);
    assert.isTrue(block.isConnected);
    hover(block);
    editor.ownerDocument.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
    assert.isTrue(button.hidden);
    hover(block);
    studio.busy = true;
    button.click();
    emit('change');
    assert.isTrue(button.hidden);
    studio.busy = false;
    hover(block);
    block.remove();
    editor.ownerDocument.defaultView.dispatchEvent(new Event('resize'));
    assert.isTrue(button.hidden);
  });

  it('does not replace a focused inspector field on document changes and handles empty or missing editors', () => {
    studio.select(editor.querySelector('.hero'));
    const input = doc.querySelector('#inspector-name');
    input.focus();
    input.value = 'Draft';
    emit('change');
    assert.equal(doc.querySelector('#inspector-name'), input);
    assert.equal(input.value, 'Draft');
    studio.busy = true;
    field('name', 'Not applied');
    assert.exists(editor.querySelector('.hero'));
    doc.querySelector('#add-section').click();
    assert.equal(editor.children.length, 2);
    studio.busy = false;
    editor.replaceChildren();
    studio.selected = null;
    emit('page');
    assert.include(doc.querySelector('#outline').textContent, 'Empty page');
    studio.editor = null;
    emit('page');
    assert.equal(doc.querySelector('#outline').children.length, 0);
  });
});
