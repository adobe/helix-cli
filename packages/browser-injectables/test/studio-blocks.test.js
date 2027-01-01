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
import { initBlockPicker } from '../src/studio-blocks.js';

describe('Studio block catalog', () => {
  let fixture;
  let editorFrame;
  let studio;
  let handlers;
  let blocks;
  let calls;
  let messages;
  let library;
  let sample;
  const $ = (selector) => document.querySelector(selector);
  const card = (name) => $(`#block-list [data-name="${name}"]`);
  const button = (label) => $(`[aria-label="${label}"]`);
  const waitFor = async (condition) => {
    const deadline = Date.now() + 5000;
    while (!condition()) {
      if (Date.now() > deadline) {
        throw Error('Block catalog did not update.');
      }
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
  };
  const catalogReady = () => waitFor(() => $('#block-feedback').textContent.includes('not installed'));
  const search = (value) => {
    $('#block-search').value = value;
    $('#block-search').dispatchEvent(new Event('input'));
  };
  const stylesReady = (status = 'ready', extra = {}) => {
    const frame = $('.block-variants iframe');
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
  const submitStyle = (value) => {
    $('.block-variants input').value = value;
    $('.block-variants form').dispatchEvent(new Event('submit', { cancelable: true }));
  };
  const closeStyle = async () => {
    button('Close style preview').click();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  };
  beforeEach(async () => {
    fixture = document.createElement('div');
    fixture.innerHTML = `<input id="block-search"><button id="block-refresh">Refresh</button>
      <p id="block-feedback"></p><ul id="block-list"></ul>
      <div id="insert-target"><span></span></div>
      <div id="block-filter"><button data-filter="all"></button>
      <button data-filter="project"></button><button data-filter="collection"></button></div>
      <button id="new-block-toggle"></button><form id="new-block-form" hidden>
      <input id="new-block-name"><button>Create</button></form>`;
    editorFrame = document.createElement('iframe');
    document.body.append(fixture, editorFrame);
    const editor = editorFrame.contentDocument.body;
    editor.innerHTML = '<div><div class="cards compact" id="original"><div><div><p id="text" data-studio-selected>Authored cards</p></div></div></div></div>';
    blocks = [
      {
        name: 'cards',
        title: 'Cards',
        description: 'Project cards',
        inProject: true,
        inCollection: true,
        usage: ['/news', '/'],
        editorUrl: 'vscode://file/project/blocks/cards/cards.js',
        livePreview: true,
      },
      {
        name: 'hero',
        title: 'Hero',
        description: 'Editorial image',
        inProject: false,
        inCollection: true,
        usage: [],
        sourceUrl: 'https://github.com/adobe/blocks/hero',
        exampleUrl: 'https://example.com/hero',
      },
      {
        name: 'columns',
        title: 'Columns',
        description: 'Installed layout',
        origin: 'collection',
        inProject: true,
        inCollection: false,
        inBlocksUI: true,
        usage: ['/'],
        exampleUrl: `${window.location.origin}/example`,
      },
      {
        name: 'custom',
        title: 'Custom',
        description: 'Unused custom block',
        inProject: true,
        inCollection: false,
        usage: [],
        livePreview: true,
      },
      ...['header', 'footer'].map((name) => ({
        name, title: name, description: 'Site fragment', inProject: true, system: true, usage: ['/'],
      })),
      {
        name: 'conflict',
        title: 'Conflict',
        description: 'Already exists',
        inProject: false,
        inCollection: true,
        usage: [],
        conflict: 'A folder with this name exists',
      },
    ];
    library = {
      blocks: [{
        name: 'cards',
        samples: [{
          page: '/news',
          index: 2,
          variants: ['compact'],
          html: '<div class="cards compact"><div><div>Saved sample</div></div></div>',
        }, {
          page: '/wide',
          index: 0,
          variants: ['wide'],
          html: '<div class="cards wide"><div><div>Wide saved sample</div></div></div>',
        }],
      }],
    };
    sample = {
      html: '<div class="hero" id="sample"><div><div><p id="nested" data-studio-selected>Sample hero</p></div></div></div>',
      starter: true,
    };
    calls = [];
    messages = [];
    handlers = {};
    studio = {
      route: '/test-studio',
      editor,
      pagePath: '/news',
      busy: false,
      targetSection: () => editor.firstElementChild,
      setBusy(value) {
        this.busy = value;
        fixture.querySelectorAll('[data-idle]').forEach((control) => {
          const node = control;
          node.disabled = value || control.dataset.blocked === 'true'
            || ('edit' in control.dataset && !this.editor);
        });
      },
      on(name, handler) { handlers[name] = handler; },
      async request(url) {
        calls.push(['request', url]);
        if (url.endsWith('/developer/library')) {
          return library;
        }
        return { blocks, collectionError: 'Offline examples may be unavailable' };
      },
      async mutate(url, method, body) {
        calls.push(['mutate', url, method, body]);
        if (url.endsWith('/install')) {
          return { inProject: true, origin: 'collection' };
        }
        if (url.endsWith('/sample')) {
          return sample;
        }
        if (method === 'DELETE') {
          blocks = blocks.filter(({ name }) => !url.endsWith(`/${name}`));
        }
        return {};
      },
      transaction(change) { return change(); },
      select(node) { this.selected = node; },
      message(...args) { messages.push(args); },
      refreshPreview() { calls.push(['refresh']); },
      async confirm(options) {
        calls.push(['confirm', options]);
        return true;
      },
      open(path) { calls.push(['open', path]); },
    };
    initBlockPicker(studio);
    await catalogReady();
  });
  afterEach(async () => {
    document.querySelectorAll('dialog.block-preview, dialog.block-variants').forEach((dialog) => {
      if (dialog.open) {
        dialog.close();
      }
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    document.querySelectorAll('dialog.block-preview, dialog.block-variants').forEach((dialog) => dialog.remove());
    fixture.remove();
    editorFrame.remove();
  });

  it('merges project and collection cards, filters by source and description, and preserves live thumbnails', () => {
    assert.include($('#block-feedback').textContent, '5 in project');
    assert.include($('#block-feedback').textContent, 'Offline examples');
    assert.equal(card('cards').querySelector('.meta').textContent, '2 pages');
    assert.equal(card('custom').querySelector('.meta').textContent, 'Unused');
    assert.equal(card('columns').querySelector('.badge').textContent, 'Installed');
    assert.equal(button('Open code in VS Code').target, '');
    assert.equal(button('View source on GitHub').rel, 'noopener noreferrer');
    const thumbnail = card('custom').querySelector('iframe');
    search('EDITORIAL');
    assert.isFalse(card('hero').hidden);
    assert.isTrue(card('cards').hidden);
    search('nothing matches');
    assert.equal($('#block-list .empty').textContent, 'No blocks match.');
    search('');
    $('#block-filter [data-filter="project"]').click();
    assert.isTrue(card('hero').hidden);
    $('#block-filter [data-filter="collection"]').click();
    assert.isTrue(card('custom').hidden);
    $('#block-filter [data-filter="all"]').click();
    assert.equal(card('custom').querySelector('iframe'), thumbnail);
    assert.isTrue(button('Remove Cards from project').disabled);
    assert.isTrue(button('Insert Conflict').disabled);
    const info = card('cards').querySelector('details');
    info.open = true;
    info.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.isFalse(info.open);
    assert.equal(document.activeElement, info.querySelector('summary'));
    card('header').querySelector('.card-tools button').click();
    card('footer').querySelector('.card-tools button').click();
    assert.deepEqual(calls.filter(([kind]) => kind === 'open'), [['open', '/nav'], ['open', '/footer']]);
    handlers.select();
    assert.equal($('#insert-target').textContent, 'Inserts after section 1');
    studio.targetSection = () => null;
    handlers.change();
    assert.equal($('#insert-target').textContent, 'Inserts at the end of the page');
  });

  it('copies existing authored content into a new section without duplicate editor identities', async () => {
    button('Insert Cards').click();
    await waitFor(() => studio.selected);
    assert.equal(studio.editor.children.length, 2);
    assert.equal(studio.selected.parentElement, studio.editor.children[1]);
    assert.include(studio.selected.textContent, 'Authored cards');
    assert.isNull(studio.selected.querySelector('[id], [data-studio-selected]'));
    assert.isFalse(studio.selected.hasAttribute('id'));
    assert.equal(studio.editor.querySelectorAll('#original').length, 1);
    assert.include(messages.at(-1)[0], 'Copied from this page');
    assert.isFalse(calls.some(([kind]) => kind === 'mutate'));
  });

  it('installs before inserting collection samples and supports install-only without touching the document', async () => {
    button('Insert Hero').click();
    await waitFor(() => studio.selected);
    assert.include(studio.selected.textContent, 'Sample hero');
    assert.deepEqual(calls.filter(([kind]) => kind === 'mutate'), [
      ['mutate', '/test-studio/blocks/hero/install', 'POST', { source: 'collection' }],
      ['mutate', '/test-studio/blocks/hero/sample', 'POST', { source: 'collection', page: '/news' }],
    ]);
    assert.include(messages.at(-1)[0], 'Starter content');
    blocks[1].inProject = false;
    await handlers.saved();
    card('hero').querySelector('[aria-label="Install without inserting"]').click();
    await waitFor(() => messages.at(-1)[0] === 'Installed blocks/hero/.');
    assert.equal(studio.editor.children.length, 2);
    assert.equal(card('hero').querySelector('.badge').textContent, 'Installed');
  });

  it('chooses project samples for used blocks and accurately explains sample provenance', async () => {
    studio.targetSection = () => null;
    sample = { html: '<div class="columns"><div><div>Columns sample</div></div></div>', from: '/landing' };
    button('Insert Columns').click();
    await waitFor(() => !studio.busy);
    assert.equal(calls.filter(([kind]) => kind === 'mutate').at(-1)[3].source, 'project');
    assert.include(messages.at(-1)[0], '/landing');
    studio.editor.replaceChildren();
    sample = { ...sample, from: null, source: 'blocks-ui' };
    button('Insert Columns').click();
    await waitFor(() => !studio.busy);
    assert.include(messages.at(-1)[0], 'this project');
    studio.editor.replaceChildren();
    sample.source = 'collection';
    button('Insert Columns').click();
    await waitFor(() => !studio.busy);
    assert.include(messages.at(-1)[0], 'Adobe block collection');
    assert.equal(studio.editor.children.length, 1);
  });

  it('reports absent pages, empty samples, failed placement and API errors without leaving Studio busy', async () => {
    studio.editor = null;
    button('Insert Cards').click();
    await waitFor(() => messages.length);
    assert.include(messages.at(-1)[0], 'Open a page');
    studio.editor = editorFrame.contentDocument.body;
    studio.setBusy(false);
    sample = { html: '' };
    button('Insert Custom').click();
    await waitFor(() => messages.at(-1)[0] === 'The block sample is empty.');
    sample.html = '<div class="custom"><div><div>Content</div></div></div>';
    studio.transaction = () => null;
    button('Insert Custom').click();
    await waitFor(() => messages.at(-1)[0].includes('Open a page'));
    studio.mutate = async () => {
      throw Error('Cannot read sample');
    };
    button('Insert Custom').click();
    await waitFor(() => messages.at(-1)[0] === 'Cannot read sample');
    assert.isFalse(studio.busy);
    assert.isTrue(messages.at(-1)[1]);
  });

  it('validates assistant insertion against the current catalog and rejects busy insertion', async () => {
    const insert = (name) => new Promise((resolve, reject) => {
      handlers['insert-block']({ name, resolve, reject });
    });
    await insert('cards');
    assert.equal(studio.editor.children.length, 2);
    for (const name of ['missing', 'header', 'footer', 'conflict']) {
      // eslint-disable-next-line no-await-in-loop
      await insert(name).then(() => assert.fail('Unexpected insertion'), (error) => {
        assert.include(error.message, 'installed, insertable');
      });
    }
    studio.busy = true;
    await insert('cards').then(() => assert.fail('Unexpected busy insertion'), (error) => {
      assert.include(error.message, 'could not insert');
    });
  });

  it('creates a normalized block, deletes only after confirmation and refreshes stale cards', async () => {
    $('#new-block-toggle').click();
    assert.isFalse($('#new-block-form').hidden);
    $('#new-block-name').value = ' New-Card ';
    $('#new-block-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => messages.some(([message]) => message.startsWith('Created')));
    assert.deepEqual(
      calls.find(([kind, url]) => kind === 'mutate' && url === '/test-studio/blocks'),
      ['mutate', '/test-studio/blocks', 'POST', { name: 'new-card' }],
    );
    assert.equal($('#block-search').value, 'new-card');
    assert.isTrue($('#new-block-form').hidden);
    search('');
    studio.confirm = async () => false;
    button('Remove Custom from project').click();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    assert.isNotNull(card('custom'));
    studio.confirm = async () => true;
    button('Remove Custom from project').click();
    await waitFor(() => !card('custom'));
    assert.include(messages.at(-1)[0], 'Removed blocks/custom/');
    blocks = [];
    await handlers['project-changed']();
    assert.equal($('#block-list .empty').textContent, 'No blocks yet.');
    studio.request = async () => {
      throw Error('Catalog offline');
    };
    $('#block-refresh').click();
    await waitFor(() => $('#block-feedback').textContent.includes('Catalog offline'));
    assert.isFalse($('#block-refresh').disabled);
  });

  it('previews external, same-origin and local project examples with safe sandboxing and retry controls', async () => {
    button('Preview Hero').click();
    let frame = $('.block-preview iframe');
    assert.equal(frame.getAttribute('sandbox'), 'allow-scripts allow-same-origin');
    frame.dispatchEvent(new Event('load'));
    assert.include($('.block-preview [role="status"]').textContent, 'Adobe collection example');
    button('Mobile block preview').click();
    assert.equal($('.block-preview-stage').dataset.width, 'mobile');
    button('Desktop block preview').click();
    button('Reload block preview').click();
    frame = $('.block-preview iframe');
    frame.dispatchEvent(new Event('error'));
    assert.include($('.block-preview [role="status"]').textContent, 'Could not load');
    button('Close block preview').click();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    assert.equal(document.activeElement, button('Preview Hero'));
    button('Preview Columns').click();
    frame = $('.block-preview iframe');
    assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
    frame.dispatchEvent(new Event('load'));
    assert.include($('.block-preview [role="status"]').textContent, 'Project block example');
    button('Close block preview').click();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    button('Preview Custom').click();
    frame = $('.block-preview iframe');
    assert.equal(frame.getAttribute('sandbox'), 'allow-scripts allow-same-origin');
    assert.equal(new URL(frame.src).pathname, '/test-studio/developer/playground');
    frame.dispatchEvent(new Event('load'));
    assert.include($('.block-preview [role="status"]').textContent, 'rendered with your code');
  });

  it('rejects unsafe preview URLs rather than opening a scripted or credentialed example', async () => {
    // eslint-disable-next-line no-script-url
    blocks[1].exampleUrl = 'javascript:alert(1)';
    await handlers.saved();
    button('Preview Hero').click();
    assert.isFalse($('.block-preview').open);
    blocks[1].exampleUrl = 'https://user:pass@example.com/hero';
    await handlers.saved();
    button('Preview Hero').click();
    assert.isFalse($('.block-preview').open);
  });

  it('applies reviewed saved styles to the selected block without replacing authored content', async () => {
    studio.selected = studio.editor.querySelector('.cards');
    button('Try styles for Cards').click();
    await waitFor(() => $('.block-variants iframe'));
    assert.equal($('.variant-use').textContent, 'Apply this version');
    const select = $('.block-variants select');
    select.value = 'wide';
    select.dispatchEvent(new Event('change'));
    const url = new URL($('.block-variants iframe').src);
    assert.equal(url.searchParams.get('page'), '/wide');
    assert.equal(url.searchParams.get('variantMode'), 'replace');
    assert.equal(url.searchParams.get('variant'), 'wide');
    stylesReady('ready', { requestId: 'stale' });
    assert.isTrue($('.variant-use').disabled);
    stylesReady('error', { message: 'Styles failed' });
    assert.equal($('.variant-status').textContent, 'Styles failed');
    stylesReady('error');
    assert.include($('.variant-status').textContent, 'could not be rendered');
    stylesReady();
    $('.variant-use').click();
    assert.isFalse($('.block-variants').open);
    assert.equal(studio.selected.className, 'cards wide');
    assert.include(studio.selected.textContent, 'Authored cards');
    assert.include(messages.at(-1)[0], 'style applied');
    assert.isFalse(calls.some(([kind]) => kind === 'mutate'));
  });

  it('validates and deduplicates custom style classes and invalidates a preview when its input changes', async () => {
    button('Try styles for Cards').click();
    await waitFor(() => $('.block-variants iframe'));
    submitStyle('Uppercase');
    assert.include($('.variant-status').textContent, 'lowercase CSS class names');
    submitStyle(Array.from({ length: 13 }, (_, index) => `class-${index}`).join(' '));
    assert.isTrue($('.variant-use').disabled);
    submitStyle('wide wide compact');
    assert.equal(new URL($('.block-variants iframe').src).searchParams.get('variant'), 'wide compact');
    stylesReady();
    $('.block-variants input').dispatchEvent(new Event('input'));
    assert.isTrue($('.variant-use').disabled);
    assert.include($('.variant-status').textContent, 'Choose Preview');
    stylesReady();
    assert.isTrue($('.variant-use').disabled);
    await closeStyle();
    assert.equal(document.activeElement, button('Try styles for Cards'));
  });

  it('inserts the reviewed saved sample, converting it to the document table format', async () => {
    studio.editor.innerHTML = '<div><table><tr><th>Columns</th></tr><tr><td>Existing content</td></tr></table></div>';
    button('Try styles for Cards').click();
    await waitFor(() => $('.block-variants iframe'));
    stylesReady();
    $('.variant-use').click();
    await waitFor(() => !$('.block-variants').open);
    assert.equal(studio.selected.tagName, 'TABLE');
    assert.include(studio.selected.textContent, 'Saved sample');
    assert.isFalse(calls.some(([kind]) => kind === 'mutate'));
  });

  it('provides starter content for blocks without samples and preserves the dialog when insertion fails', async () => {
    library = { blocks: [] };
    button('Try styles for Custom').click();
    await waitFor(() => $('.block-variants iframe'));
    assert.equal(new URL($('.block-variants iframe').src).searchParams.get('page'), '');
    stylesReady();
    studio.busy = true;
    $('.variant-use').click();
    assert.isTrue($('.block-variants').open);
    studio.busy = false;
    studio.transaction = () => null;
    $('.variant-use').click();
    await waitFor(() => messages.length);
    assert.isTrue($('.block-variants').open);
    studio.transaction = (change) => change();
    $('.variant-use').click();
    await waitFor(() => !$('.block-variants').open);
    assert.include(studio.selected.textContent, 'Edit custom content here.');
  });

  it('rejects applying styles to a replaced document or detached selection', async () => {
    studio.selected = studio.editor.querySelector('.cards');
    button('Try styles for Cards').click();
    await waitFor(() => $('.block-variants iframe'));
    stylesReady();
    studio.selected.remove();
    $('.variant-use').click();
    assert.include($('.variant-status').textContent, 'document changed');
    assert.isTrue($('.variant-use').disabled);
    await closeStyle();
    button('Try styles for Cards').click();
    await waitFor(() => $('.block-variants iframe'));
    stylesReady();
    studio.editor = null;
    $('.variant-use').click();
    assert.include($('.variant-status').textContent, 'document changed');
  });

  it('reports missing style libraries and ignores library responses after closing', async () => {
    studio.request = async () => {
      throw Error('Library unavailable');
    };
    button('Try styles for Cards').click();
    await waitFor(() => $('.variant-status').textContent === 'Library unavailable');
    await closeStyle();
    let complete;
    studio.request = () => new Promise((resolve) => {
      complete = resolve;
    });
    button('Try styles for Cards').click();
    await closeStyle();
    complete(library);
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    assert.isNull($('.block-variants iframe'));
  });

  it('ignores stale project and collection catalogs when a newer refresh has completed', async () => {
    const pending = [];
    studio.request = (url) => new Promise((resolve) => {
      pending.push({ url, resolve });
    });
    const old = handlers.saved();
    const newer = handlers.saved();
    pending[1].resolve({ blocks: [blocks[0]] });
    await waitFor(() => pending.length === 3);
    pending[2].resolve({ blocks: [blocks[0]], collectionError: null });
    await newer;
    pending[0].resolve({ blocks });
    await old;
    assert.equal($('#block-list').querySelectorAll('.card').length, 1);
    const first = handlers.saved();
    pending[3].resolve({ blocks });
    await waitFor(() => pending.length === 5);
    studio.request = async () => ({ blocks: [], collectionError: null });
    await handlers.saved();
    pending[4].resolve({ blocks });
    await first;
    assert.equal($('#block-list .empty').textContent, 'No blocks yet.');
  });
});
