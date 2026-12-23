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
/* global KeyboardEvent */
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';
import { initLayout } from '../src/studio-layout.js';

describe('Studio resizable workspace', () => {
  let workspace;
  let dispose;
  let matchMedia;
  let previous;
  const key = 'aem-studio-layout';

  beforeEach(() => {
    previous = window.localStorage.getItem(key);
    window.localStorage.removeItem(key);
    matchMedia = window.matchMedia;
    window.matchMedia = () => ({ matches: true });
    workspace = document.createElement('div');
    workspace.style.width = '1252px';
    workspace.innerHTML = `<div class="rail" style="width:52px"></div>
      <div data-resize="sidebar"></div><div data-resize="editor"></div>`;
    document.body.append(workspace);
    dispose = initLayout(workspace);
  });

  afterEach(() => {
    dispose();
    workspace.remove();
    window.matchMedia = matchMedia;
    if (previous === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, previous);
    }
  });

  const press = (handle, keyName, shiftKey = false) => handle.dispatchEvent(new KeyboardEvent('keydown', {
    key: keyName, shiftKey, cancelable: true,
  }));

  it('resizes either divider by keyboard and preserves readable minimum widths', () => {
    const side = workspace.querySelector('[data-resize="sidebar"]');
    const editor = workspace.querySelector('[data-resize="editor"]');
    press(side, 'ArrowRight');
    assert.equal(side.getAttribute('aria-valuenow'), '316');
    press(side, 'Home');
    assert.equal(side.getAttribute('aria-valuenow'), '200');
    press(side, 'End');
    assert.equal(side.getAttribute('aria-valuenow'), '760');
    press(editor, 'Home');
    assert.equal(editor.getAttribute('aria-valuenow'), '220');
    press(side, 'Home');
    press(editor, 'End');
    assert.equal(editor.getAttribute('aria-valuenow'), '780');
    press(editor, 'ArrowLeft', true);
    assert.equal(editor.getAttribute('aria-valuenow'), '716');
  });

  it('restores persisted desktop proportions and resets both dividers on double-click', () => {
    const side = workspace.querySelector('[data-resize="sidebar"]');
    press(side, 'ArrowRight');
    dispose();
    dispose = initLayout(workspace);
    assert.equal(side.getAttribute('aria-valuenow'), '316');
    side.dispatchEvent(new Event('dblclick'));
    assert.equal(side.getAttribute('aria-valuenow'), '300');
    assert.equal(workspace.querySelector('[data-resize="editor"]').getAttribute('aria-valuenow'), '450');
  });

  it('ignores malformed stored layout values', () => {
    dispose();
    window.localStorage.setItem(key, '{"sidebar":"wide","ratio":null}');
    dispose = initLayout(workspace);
    assert.equal(workspace.querySelector('[data-resize="sidebar"]').getAttribute('aria-valuenow'), '300');
  });

  it('drags dividers only for the active pointer and persists the final size', () => {
    const side = workspace.querySelector('[data-resize="sidebar"]');
    const editor = workspace.querySelector('[data-resize="editor"]');
    Object.defineProperty(side, 'setPointerCapture', { value: () => {} });
    const pointer = (type, options = {}) => side.dispatchEvent(new window.PointerEvent(type, {
      pointerId: 1, button: 0, clientX: 300, ...options,
    }));
    pointer('pointerdown', { button: 2 });
    assert.isFalse(document.body.classList.contains('resizing'));
    pointer('pointerdown');
    assert.isTrue(document.body.classList.contains('resizing'));
    pointer('pointermove', { pointerId: 2, clientX: 364 });
    assert.equal(side.getAttribute('aria-valuenow'), '300');
    pointer('pointermove', { clientX: 364 });
    assert.equal(side.getAttribute('aria-valuenow'), '364');
    pointer('pointerup');
    assert.isFalse(document.body.classList.contains('resizing'));
    assert.equal(JSON.parse(window.localStorage.getItem(key)).sidebar, 364);
    Object.defineProperty(editor, 'setPointerCapture', { value: () => {} });
    editor.dispatchEvent(new window.PointerEvent('pointerdown', { pointerId: 3, button: 0, clientX: 600 }));
    editor.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 3, clientX: 620 }));
    assert.equal(editor.getAttribute('aria-valuenow'), '438');
    editor.dispatchEvent(new window.PointerEvent('pointercancel'));
    assert.isFalse(document.body.classList.contains('resizing'));
    window.matchMedia = () => ({ matches: false });
    pointer('pointerdown');
    assert.isFalse(document.body.classList.contains('resizing'));
    press(side, 'Tab');
    dispose();
    window.localStorage.setItem(key, '{');
    dispose = initLayout(workspace);
    assert.equal(side.getAttribute('aria-valuenow'), '364', 'narrow layouts do not override desktop sizes');
  });

  it('reserves workspace gutters and padding when clamping resizable panes', () => {
    dispose();
    workspace.style.boxSizing = 'border-box';
    workspace.style.paddingInline = '12px';
    workspace.style.columnGap = '8px';
    dispose = initLayout(workspace);
    const side = workspace.querySelector('[data-resize="sidebar"]');
    const editor = workspace.querySelector('[data-resize="editor"]');
    press(side, 'End');
    assert.equal(side.getAttribute('aria-valuenow'), '712');
    assert.equal(editor.getAttribute('aria-valuenow'), '220');
    press(side, 'Home');
    press(editor, 'End');
    assert.equal(editor.getAttribute('aria-valuenow'), '732');
  });

  it('gives the AI assistant panel its own wider, persisted width', async () => {
    dispose();
    const panel = document.createElement('section');
    panel.id = 'panel-ai';
    panel.hidden = true;
    workspace.append(panel);
    dispose = initLayout(workspace);
    const side = workspace.querySelector('[data-resize="sidebar"]');
    const settle = () => new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    panel.hidden = false;
    await settle();
    assert.equal(side.getAttribute('aria-valuenow'), '420');
    press(side, 'Home');
    assert.equal(side.getAttribute('aria-valuenow'), '320');
    press(side, 'ArrowRight');
    panel.hidden = true;
    await settle();
    assert.equal(side.getAttribute('aria-valuenow'), '300');
    assert.equal(workspace.style.getPropertyValue('--studio-sidebar'), '300px');
    panel.hidden = false;
    await settle();
    assert.equal(side.getAttribute('aria-valuenow'), '336');
    side.dispatchEvent(new Event('dblclick'));
    assert.equal(side.getAttribute('aria-valuenow'), '420');
    assert.equal(JSON.parse(window.localStorage.getItem(key)).sidebar, 300);
  });

  it('keeps block actions and preview controls inside narrow panels', async () => {
    const frame = document.createElement('iframe');
    const loaded = new Promise((resolve) => {
      frame.onload = resolve;
    });
    frame.srcdoc = `<link rel="stylesheet" href="${new URL('../src/studio.css', import.meta.url)}">
      <body class="studio"><header class="topbar"></header><main class="workspace-shell">
      <div class="workspace" style="--studio-sidebar:200px;--studio-editor:796px">
      <nav class="rail"></nav><aside class="sidebar"><section role="tabpanel">
      <div class="segmented" id="block-filter"><button>All</button><button>Project</button>
      <button>Collection</button><button>Blocks UI</button></div>
      <ul class="cards"><li class="card"><div class="card-head"><strong>A very long reusable block name</strong>
      <span class="badge project">Project</span></div><div class="card-foot"><span class="meta">12 pages</span>
      <div class="card-tools"><button class="icon-button">A</button><button class="icon-button">B</button>
      <button class="with-text primary small">Insert</button></div></div></li></ul></section></aside>
      <section class="pane"></section><section class="pane"><div class="pane-heading"><h2>Preview</h2>
      <div class="segmented icons"><button>D</button><button>T</button><button>M</button></div>
      <button class="icon-button">R</button><a class="icon-button">O</a></div></section>
      </div></main></body>`;
    document.body.append(frame);
    try {
      await loaded;
      for (const width of [320, 1280]) {
        frame.style.width = `${width}px`;
        // eslint-disable-next-line no-await-in-loop -- Each viewport needs a layout pass.
        await new Promise((resolve) => {
          frame.contentWindow.requestAnimationFrame(resolve);
        });
        const doc = frame.contentDocument;
        assert.isAtMost(doc.documentElement.scrollWidth, frame.contentWindow.innerWidth + 1);
        for (const element of doc.querySelectorAll('[role="tabpanel"], .card, .pane-heading')) {
          assert.isAtMost(element.scrollWidth, element.clientWidth + 1, `${width}: ${element.className}`);
        }
      }
    } finally {
      frame.remove();
    }
  });

  it('keeps every approval choice visible in a narrow assistant panel', async () => {
    const frame = document.createElement('iframe');
    const loaded = new Promise((resolve) => {
      frame.onload = resolve;
    });
    frame.srcdoc = `<link rel="stylesheet" href="${new URL('../src/studio.css', import.meta.url)}">
      <aside class="sidebar" style="width:calc(100% - 80px)">
      <div class="agent-permissions"><div class="approval-card"><strong>Allow this file edit?</strong>
      <div class="approval-actions"><button class="primary">Allow</button>
      <button>Allow all</button><button>Deny</button></div></div></div></aside>`;
    document.body.append(frame);
    try {
      await loaded;
      for (const width of [320, 375, 414, 768]) {
        frame.style.width = `${width}px`;
        // eslint-disable-next-line no-await-in-loop -- Check each rendered panel width.
        await new Promise((resolve) => {
          frame.contentWindow.requestAnimationFrame(resolve);
        });
        const doc = frame.contentDocument;
        const card = doc.querySelector('.approval-card').getBoundingClientRect();
        for (const button of doc.querySelectorAll('.approval-actions button')) {
          const bounds = button.getBoundingClientRect();
          assert.isAtLeast(bounds.left, card.left);
          assert.isAtMost(bounds.right, card.right);
          assert.isAtMost(button.scrollWidth, button.clientWidth + 1);
        }
      }
    } finally {
      frame.remove();
    }
  });
});
