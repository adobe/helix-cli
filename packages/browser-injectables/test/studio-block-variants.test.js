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
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';
import { initBlockVariants } from '../src/studio-block-variants.js';

describe('Studio block variant comparison', () => {
  let editorFrame;
  let studio;
  let handlers;
  let dialog;
  let records;
  let currentRevision;
  let calls;
  let messages;
  let opener;
  const $ = (selector) => dialog.querySelector(selector);
  const waitFor = async (condition) => {
    const deadline = Date.now() + 5000;
    while (!condition()) {
      if (Date.now() > deadline) {
        throw Error('Variant comparison did not update.');
      }
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
  };
  const open = async (detail = { node: studio.editor.querySelector('.cards') }) => {
    await handlers['block-variants'](detail);
  };
  const submit = (value) => {
    $('textarea').value = value;
    $('form').dispatchEvent(new Event('submit', { cancelable: true }));
  };
  const notify = (frame, status = 'ready', extra = {}) => {
    window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      origin: window.location.origin,
      data: {
        type: 'aem-studio-playground',
        requestId: new URL(frame.src).searchParams.get('requestId'),
        status,
        ...extra,
      },
    }));
  };
  const previewsReady = () => dialog.querySelectorAll('iframe').forEach((frame) => notify(frame));
  beforeEach(() => {
    editorFrame = document.createElement('iframe');
    opener = document.createElement('button');
    document.body.append(editorFrame, opener);
    opener.focus();
    const editor = editorFrame.contentDocument.body;
    editor.innerHTML = '<div><div class="cards"><div><div>First</div></div></div><div class="cards compact"><div><div>Second</div></div></div></div>';
    records = [{
      id: 'one',
      name: 'cards',
      page: '/news',
      index: 1,
      title: 'Variant 1',
      prompt: 'Editorial',
      status: 'ready',
      revision: 'alternative',
      baseRevision: 'original',
    }];
    currentRevision = 'original';
    calls = [];
    messages = [];
    handlers = {};
    studio = {
      route: '/test-studio',
      editor,
      pagePath: '/news',
      on(name, handler) { handlers[name] = handler; },
      async request(url) {
        calls.push(['request', url]);
        return url.includes('?') ? { variants: records, currentRevision } : records[0];
      },
      async mutate(url, method, body) {
        calls.push(['mutate', url, method, body]);
        if (url.endsWith('/agent/state')) {
          return { state: 'ready', permissions: [] };
        }
        currentRevision = body.revision;
        records[0].status = 'applied';
        return {};
      },
      emit(name, detail) {
        calls.push(['emit', name, detail]);
        if (name === 'variant-generate') {
          detail.resolve({ ...records[0], title: 'Variant 2' });
        }
      },
      async confirm(options) {
        calls.push(['confirm', options]);
        return true;
      },
      async save() {
        this.dirty = false;
        calls.push(['save']);
      },
      message(...args) { messages.push(args); },
      showTab(tab) { calls.push(['tab', tab]); },
      refreshPreview() { calls.push(['refresh']); },
    };
    initBlockVariants(studio);
    dialog = document.querySelector('.block-experiments');
    dialog.style.width = '900px';
    dialog.querySelectorAll('.experiment-stage').forEach((stage) => {
      Object.assign(stage.style, { width: '350px', height: '200px' });
    });
  });
  afterEach(async () => {
    if (dialog.open) {
      dialog.close();
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    }
    dialog.remove();
    editorFrame.remove();
    opener.remove();
  });

  it('compares the selected occurrence with isolated code and gates finalizing on authenticated preview messages', async () => {
    await open({ node: studio.editor.querySelector('.compact') });
    assert.equal($('h2').textContent, 'Cards variants');
    const frames = [...dialog.querySelectorAll('iframe')];
    const current = new URL(frames[0].src);
    const selected = new URL(frames[1].src);
    assert.equal(current.searchParams.get('index'), '1');
    assert.equal(current.searchParams.get('current'), 'true');
    assert.equal(selected.searchParams.get('source'), 'files');
    assert.equal(frames[1].getAttribute('sandbox'), 'allow-scripts allow-same-origin');
    assert.isTrue($('.experiment-footer button').disabled);
    notify(frames[0]);
    notify(frames[1], 'ready', { requestId: 'stale' });
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://other.example',
      source: frames[1].contentWindow,
      data: { type: 'aem-studio-playground', status: 'ready' },
    }));
    assert.isTrue($('.experiment-footer button').disabled);
    notify(frames[1], 'error');
    assert.include(dialog.textContent, 'This version could not be rendered');
    notify(frames[1], 'error', { message: 'Import failed' });
    assert.include(dialog.textContent, 'Import failed');
    notify(frames[1]);
    assert.isFalse($('.experiment-footer button').disabled);
    $('[aria-label="Mobile variant previews"]').click();
    assert.equal(frames[0].style.width, '390px');
    assert.equal($('[aria-label="Mobile variant previews"]').getAttribute('aria-pressed'), 'true');
    $('[aria-label="Desktop variant previews"]').click();
    assert.equal(frames[0].style.width, '1280px');
    $('[aria-label="Close block variants"]').click();
    await waitFor(() => dialog.querySelectorAll('iframe').length === 0);
    assert.equal(document.activeElement, opener);
    notify(frames[1]);
  });

  it('finalizes the reviewed revision then restores its original without deleting saved alternatives', async () => {
    await open();
    previewsReady();
    $('.experiment-footer button').click();
    await waitFor(() => $('.experiment-status').textContent.includes('now the shared'));
    assert.deepEqual(calls.find(([kind]) => kind === 'mutate'), [
      'mutate', '/test-studio/variants/one/finalize', 'POST',
      {
        source: 'files', revision: 'alternative', currentRevision: 'original', confirm: true,
      },
    ]);
    assert.isTrue(calls.some(([kind, name]) => kind === 'emit' && name === 'project-changed'));
    assert.include($('.experiment-footer button').textContent, 'Active locally');
    $('.experiment-choice').click();
    previewsReady();
    assert.include($('.experiment-footer button').textContent, 'Restore original');
    $('.experiment-footer button').click();
    await waitFor(() => $('.experiment-status').textContent.includes('Original restored'));
    assert.equal(calls.filter(([kind]) => kind === 'confirm').at(-1)[1].confirmLabel, 'Restore original');
    assert.equal($('.experiment-choices').children.length, 2);
  });

  it('preserves the reviewed selection when confirmation is cancelled and recovers from finalize failures', async () => {
    await open();
    previewsReady();
    studio.confirm = async () => false;
    $('.experiment-footer button').click();
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    assert.isFalse(calls.some(([kind]) => kind === 'mutate'));
    studio.confirm = async () => true;
    studio.mutate = async () => {
      throw Error('Code changed outside Studio');
    };
    $('.experiment-footer button').click();
    await waitFor(() => $('.experiment-status').dataset.error === 'true');
    assert.include($('.experiment-status').textContent, 'Code changed outside Studio');
    assert.isFalse($('.experiment-footer button').disabled);
    assert.isFalse($('form button[type="submit"]').disabled);
  });

  it('creates a contextual alternative through the assistant and leaves canonical code untouched', async () => {
    await open();
    submit('   ');
    assert.isFalse(calls.some(([kind]) => kind === 'mutate'));
    submit('  Rounded editorial cards  ');
    await waitFor(() => messages.length);
    const generation = calls.find(([kind, name]) => kind === 'emit' && name === 'variant-generate');
    assert.deepEqual(generation[2].body, {
      name: 'cards', page: '/news', index: 0, prompt: 'Rounded editorial cards',
    });
    assert.include(messages[0][0], 'Variant 2 is being built');
    assert.isFalse(dialog.open);
    assert.equal($('textarea').value, '');
    assert.deepEqual(calls.filter(([kind]) => kind === 'tab'), [['tab', 'ai']]);
    assert.equal(calls.filter(([kind]) => kind === 'mutate').length, 1);
  });

  it('blocks generation for unsaved content, disconnected assistants, pending permissions and agent errors', async () => {
    await open();
    studio.dirty = true;
    submit('New look');
    await waitFor(() => $('.experiment-status').textContent.includes('Save your current'));
    studio.dirty = false;
    studio.mutate = async () => ({ state: 'working', permissions: [] });
    submit('New look');
    await waitFor(() => $('.experiment-status').textContent.includes('Connect an idle'));
    studio.mutate = async () => ({ state: 'ready', permissions: ['write'] });
    submit('New look');
    await waitFor(() => !$('form button[type="submit"]').disabled);
    studio.mutate = async () => ({ state: 'ready', permissions: [] });
    studio.emit = (name, detail) => detail.reject(Error('Assistant disconnected'));
    submit('New look');
    await waitFor(() => $('.experiment-status').textContent === 'Assistant disconnected');
    assert.isTrue(dialog.open);
    assert.isFalse($('form button[type="submit"]').disabled);
    $('form button[type="button"]').click();
    assert.isFalse(dialog.open);
    assert.deepEqual(calls.at(-1), ['tab', 'ai']);
  });

  it('opens an empty workspace, polls generation completion and reports refresh or polling failures', async () => {
    records = [];
    await open();
    assert.include($('.experiment-choices').textContent, 'No alternatives yet');
    assert.equal(dialog.querySelectorAll('iframe').length, 1);
    assert.include($('.experiment-empty').textContent, 'Your alternative will appear here');
    assert.isTrue($('.experiment-footer button').disabled);
    records = [{
      id: 'new',
      name: 'cards',
      title: 'Variant 1',
      prompt: 'Grid',
      status: 'generating',
      revision: 'seed',
      baseRevision: 'original',
    }];
    $('[aria-label="Refresh variant previews"]').click();
    await waitFor(() => $('.experiment-choice:last-child')?.textContent.includes('AI is building'));
    records[0].status = 'ready';
    records[0].revision = 'generated';
    await waitFor(() => $('.experiment-choice:last-child')?.textContent.includes('Ready to compare'));
    studio.request = async () => {
      throw Error('Workspace unavailable');
    };
    $('[aria-label="Refresh variant previews"]').click();
    await waitFor(() => $('.experiment-status').textContent === 'Workspace unavailable');
    assert.equal($('.experiment-status').dataset.error, 'true');
  });

  it('reports a background polling failure without losing the comparison', async () => {
    records[0].status = 'generating';
    await open();
    studio.request = async () => {
      throw Error('Polling disconnected');
    };
    await waitFor(() => $('.experiment-status').textContent === 'Polling disconnected');
    assert.isTrue(dialog.open);
    assert.isTrue($('.experiment-footer button').disabled);
  });

  it('requires a valid selected block and saves dirty pages only with consent', async () => {
    studio.busy = true;
    await open();
    studio.busy = false;
    await open({ node: studio.editor.querySelector('.cards div') });
    const foreign = document.createElement('div');
    foreign.className = 'cards';
    await open({ node: foreign });
    assert.isFalse(dialog.open);
    studio.dirty = true;
    studio.confirm = async () => false;
    await open();
    assert.isFalse(dialog.open);
    studio.confirm = async () => true;
    studio.save = async () => {};
    await open();
    assert.isFalse(dialog.open);
    studio.save = async () => {
      studio.dirty = false;
    };
    await open();
    assert.isTrue(dialog.open);
    const requestCount = calls.length;
    await open();
    assert.equal(calls.length, requestCount);
  });

  it('opens saved assistant experiments by identity and reports errors before and after the dialog opens', async () => {
    await open({ id: 'one' });
    assert.equal(new URL($('iframe').src).searchParams.get('index'), '1');
    dialog.close();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    studio.request = async () => {
      throw Error('Experiment missing');
    };
    await open({ id: 'missing' });
    assert.deepEqual(messages.at(-1), ['Experiment missing', true]);
    await open();
    assert.include($('.experiment-status').textContent, 'Experiment missing');
    assert.isTrue(dialog.open);
  });

  it('ignores a catalog response arriving after the dialog has closed', async () => {
    let complete;
    studio.request = () => new Promise((resolve) => {
      complete = resolve;
    });
    const opening = open();
    assert.isTrue(dialog.open);
    dialog.close();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    complete({ variants: records, currentRevision });
    await opening;
    assert.equal(dialog.querySelectorAll('iframe').length, 0);
    assert.equal($('.experiment-choices').children.length, 0);
  });
});
