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
/* global MouseEvent */
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';

async function waitFor(condition) {
  const end = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > end) {
      throw new Error('Developer operation did not finish.');
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

describe('Studio developer workflows', () => {
  let frame;
  let doc;
  let editor;
  let responses;
  let calls;
  let originalFetch;
  let initialModel;
  const $ = (selector) => doc.querySelector(selector);
  const tool = (name) => $(`#panel-developer [data-tool="${name}"]`).click();
  const click = (id) => $(`#dev-${id}`).click();
  const status = (name, text) => waitFor(() => $(`#dev-${name}-status`).textContent.includes(text));
  const sample = {
    page: '/article',
    index: 0,
    variants: ['compact'],
    html: '<div class="hero compact"><div><div><p>Saved sample</p></div></div></div>',
  };
  async function answerDialog(accept) {
    await waitFor(() => $('dialog[open]'));
    const dialog = $('dialog[open]');
    const closed = new Promise((resolve) => {
      dialog.addEventListener('close', resolve, { once: true });
    });
    dialog.querySelector(accept ? '[value="confirm"]' : '[type="button"]').click();
    await closed;
  }
  before(async () => {
    window.localStorage.removeItem('aem-studio-ai-open');
    frame = document.createElement('iframe');
    const path = new URL('./studio-preview.html', import.meta.url).pathname;
    frame.src = `${new URL('./studio-fixture.html', import.meta.url)}?path=${encodeURIComponent(path)}&developer`;
    document.body.append(frame);
    await waitFor(() => frame.contentWindow.ready
      && frame.contentDocument.querySelector('#document').contentDocument?.body?.isContentEditable);
    doc = frame.contentDocument;
    editor = $('#document').contentDocument.body;
    originalFetch = frame.contentWindow.fetch;
    initialModel = structuredClone(frame.contentWindow.model);
  });
  beforeEach(async () => {
    frame.contentWindow.fetch = originalFetch;
    frame.contentWindow.model = structuredClone(initialModel);
    $('#tab-pages').click();
    const previous = editor;
    const dirty = !$('#save').disabled;
    $('#reload').click();
    if (dirty) {
      await answerDialog(true);
    }
    await waitFor(() => $('#document').contentDocument?.body !== previous
      && $('#document').contentDocument?.body?.isContentEditable);
    editor = $('#document').contentDocument.body;
    calls = [];
    responses = {
      library: { blocks: [{ name: 'hero', title: 'Hero', samples: [sample] }], truncated: true },
      configuration: {
        project: 'Demo project',
        source: 'https://example.aem.page',
        configurationMode: { kind: 'remote', remoteValidated: true },
        connections: {
          code: { kind: 'git' },
          content: {
            kind: 'da', org: 'team', site: 'docs', backend: 'https://content.da.live',
          },
          site: { org: 'team', site: 'docs' },
        },
        checks: [{ title: 'Configuration connected' }],
        links: [
          { url: 'https://tools.aem.live/config', title: 'Configuration' },
          { url: 'https://www.aem.live/docs', label: 'Docs' },
          { url: 'https://example.com/unsafe', label: 'Untrusted' },
        ],
      },
      index: {
        rows: [{ title: '<script>literal</script>', details: { author: 'Ada' }, empty: null }],
        offset: 0,
        limit: 1,
        matchedInWindow: 100,
      },
      screenshots: {
        id: 'capture-one',
        name: 'hero',
        page: '/article',
        variant: 'compact',
        width: 390,
        height: 844,
        currentUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
      },
    };
    frame.contentWindow.fetch = async (address, options) => {
      const url = new URL(address, window.location.origin);
      if (!url.pathname.includes('/developer/')) {
        return originalFetch(address, options);
      }
      const key = url.pathname.endsWith('/baseline') ? 'baseline' : url.pathname.split('/').pop();
      calls.push({ key, url, body: options?.body && JSON.parse(options.body) });
      const value = typeof responses[key] === 'function' ? await responses[key](url) : responses[key];
      if (value instanceof Error) {
        throw value;
      }
      return {
        ok: true,
        async json() { return value; },
      };
    };
    const { library } = responses;
    responses.library = { blocks: [] };
    click('library-refresh');
    await status('library', '0 saved samples');
    responses.library = library;
    calls.length = 0;
    tool('inspector');
    $('#tab-developer').click();
  });
  after(() => frame.remove());

  async function loadLibrary() {
    tool('library');
    await status('library', 'saved samples');
  }
  it('inspects selected authored blocks and intercepts rendered clicks only while picking', async () => {
    await waitFor(() => $('#preview').contentDocument?.querySelector('main'));
    const preview = $('#preview').contentDocument;
    const hero = preview.createElement('div');
    hero.className = 'hero block';
    hero.textContent = 'Decorated hero';
    preview.querySelector('main').append(hero);
    $('#preview').dispatchEvent(new Event('load'));
    click('pick');
    assert.equal($('#dev-pick').textContent, 'Stop inspecting');
    preview.querySelector('main').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    preview.querySelector('.hero').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await status('inspector', 'Inspecting hero');
    assert.include($('#dev-decorated').textContent, 'hero');
    assert.equal($('#dev-pick').textContent, 'Inspect rendered page');
    const unknown = preview.createElement('div');
    unknown.className = 'missing block';
    preview.querySelector('main').append(unknown);
    click('pick');
    unknown.click();
    await status('inspector', 'no matching block');
    click('pick');
    await status('inspector', 'Inspection stopped');
    $('#dev-block').value = '0';
    $('#dev-block').dispatchEvent(new Event('change'));
    assert.isTrue(editor.querySelector('table').hasAttribute('data-studio-selected'));
    editor.querySelector('table').remove();
    editor.dispatchEvent(new Event('input'));
    click('inspector-refresh');
    assert.include($('#dev-authored').textContent, 'Select an authored block');
    assert.equal($('#dev-block-facts').children.length, 0);
  });

  it('runs rendered page checks and explains unavailable previews', async () => {
    await waitFor(() => $('#preview').contentDocument?.querySelector('main'));
    tool('checks');
    click('run-checks');
    assert.isAbove($('#dev-check-metrics').children.length, 0);
    assert.include($('#dev-check-note').textContent.toLowerCase(), 'saved');
    $('#preview').removeAttribute('src');
    await waitFor(() => !$('#preview').contentDocument?.querySelector('main'));
    click('run-checks');
    await status('checks', 'wait for its rendered preview');
    assert.equal($('#dev-checks-status').getAttribute('role'), 'alert');
  });

  it('renders connection diagnostics and only permits official documentation links', async () => {
    tool('configuration');
    click('config-load');
    await status('configuration', 'inspected');
    const facts = $('#dev-configuration-facts').textContent;
    assert.include(facts, 'Demo project');
    assert.include(facts, 'Validated');
    assert.include(facts, 'da · team/docs · https://content.da.live');
    assert.lengthOf($('#dev-config-links').children, 2);
    assert.isNull($('#dev-config-links a[href*="example.com"]'));
    responses.configuration = { connections: { site: { origin: 'https://site.aem.live' } } };
    click('config-load');
    await waitFor(() => $('#dev-configuration-facts').textContent.includes('Local project'));
    assert.include($('#dev-configuration-facts').textContent, 'https://site.aem.live');
    assert.include($('#dev-configuration-facts').textContent, 'Unavailable');
  });

  it('loads project samples once, refreshes them on demand, and presents missing samples safely', async () => {
    await loadLibrary();
    assert.include($('#dev-library-status').textContent, 'Scan limit reached');
    assert.include($('#dev-library-html').textContent, 'Saved sample');
    tool('playground');
    tool('library');
    assert.equal(calls.filter(({ key }) => key === 'library').length, 1);
    responses.library = { blocks: [{ name: 'empty' }] };
    click('library-refresh');
    await status('library', '0 saved samples');
    assert.include($('#dev-library-html').textContent, 'No saved authored samples');
    assert.isTrue($('#dev-library-insert').disabled);
    assert.isTrue($('#dev-capture').disabled);
    $('#dev-playground-load').dispatchEvent(new MouseEvent('click'));
    await status('playground', 'Choose a saved project sample first');
  });

  it('recovers from library failures without leaving the tools locked', async () => {
    responses.library = new Error('Library unavailable');
    tool('library');
    await status('library', 'Cannot reach the local server');
    assert.equal($('#dev-playground-status').getAttribute('role'), 'alert');
    responses.library = { blocks: [{ name: 'hero', samples: [sample] }] };
    click('library-refresh');
    await status('library', '1 saved samples');
    assert.isFalse($('#dev-library-insert').disabled);
  });

  it('loads an isolated sample with variant and width controls and validates its message source', async () => {
    await loadLibrary();
    $('#dev-sample-width').value = '390';
    $('#dev-sample-width').dispatchEvent(new Event('change'));
    click('library-preview');
    const isolated = $('#dev-sample-stage iframe');
    assert.exists(isolated);
    assert.equal(isolated.style.width, '390px');
    assert.equal(isolated.getAttribute('sandbox'), 'allow-scripts allow-same-origin');
    const url = new URL(isolated.src);
    assert.equal(url.searchParams.get('variant'), 'compact');
    assert.equal(url.searchParams.get('page'), '/article');
    const send = (overrides = {}) => frame.contentWindow.dispatchEvent(new MessageEvent('message', {
      origin: window.location.origin,
      source: isolated.contentWindow,
      data: { type: 'aem-studio-playground', requestId: url.searchParams.get('requestId'), status: 'ready' },
      ...overrides,
    }));
    send({ origin: 'https://example.com' });
    send({ source: window });
    send({ data: { type: 'other' } });
    assert.include($('#dev-playground-status').textContent, 'Loading');
    send();
    await status('playground', 'Project block ready');
    send({
      data: {
        type: 'aem-studio-playground', requestId: url.searchParams.get('requestId'), status: 'error', message: 'Decoration failed',
      },
    });
    await status('playground', 'Decoration failed');
    assert.equal($('#dev-playground-status').getAttribute('role'), 'alert');
    $('#dev-sample-width').value = '';
    $('#dev-sample-width').dispatchEvent(new Event('change'));
    assert.equal(isolated.style.width, '100%');
    $('#dev-playground-sample').dispatchEvent(new Event('change'));
    assert.equal($('#dev-variants').value, 'compact');
    $('#tab-pages').click();
    assert.isFalse(isolated.isConnected);
  });

  it('captures mobile samples and preserves or replaces baselines only after confirmation', async () => {
    await loadLibrary();
    tool('playground');
    $('#dev-capture-width').value = '390';
    click('capture');
    await status('screenshot', 'Capture complete');
    assert.deepEqual(calls.find(({ key }) => key === 'screenshots').body, {
      name: 'hero', page: '/article', index: 0, variant: 'compact', width: 390, height: 844,
    });
    click('baseline');
    await answerDialog(false);
    await status('screenshot', 'Baseline unchanged');
    assert.isFalse(calls.some(({ key }) => key === 'baseline'));
    responses.baseline = { ...responses.screenshots, baselineUrl: '/not-a-studio-screenshot', bytesEqual: false };
    click('baseline');
    await answerDialog(true);
    await status('screenshot', 'PNG files differ');
    assert.deepEqual(calls.find(({ key }) => key === 'baseline').body, { id: 'capture-one' });
    assert.equal($('#dev-screenshots').children.length, 0);
    responses.screenshots = { ...responses.baseline, bytesEqual: true };
    click('capture');
    await status('screenshot', 'PNG files match');
  });

  it('renders screenshot URLs only from the local screenshot endpoint', async () => {
    await loadLibrary();
    const route = '/.aem/cli/studio/developer/screenshots/';
    responses.screenshots = {
      ...responses.screenshots, currentUrl: `${route}current.png`, baselineUrl: `${route}baseline.png`, bytesEqual: true,
    };
    click('capture');
    await status('screenshot', 'PNG files match');
    assert.lengthOf($('#dev-screenshots').children, 2);
    assert.include($('#dev-screenshots img').alt, 'hero from /article');
    assert.include($('#dev-screenshots figcaption').textContent, '390 × 844 · compact');
  });

  it('inserts a saved sample as an unsaved authored block and supports Undo', async () => {
    await loadLibrary();
    $('#dev-library-sample').dispatchEvent(new Event('change'));
    click('library-insert');
    assert.equal(editor.children.length, 2);
    assert.include(editor.lastElementChild.textContent, 'Saved sample');
    assert.exists(editor.lastElementChild.querySelector('table'));
    assert.isFalse($('#save').disabled);
    assert.equal($('#tab-outline').getAttribute('aria-selected'), 'true');
    $('#undo').click();
    assert.equal(editor.children.length, 1);
  });

  it('paginates index windows with literal object values and unknown totals', async () => {
    tool('index');
    click('index-load');
    await status('index', 'matches in the scanned window');
    assert.include($('#dev-index-results').textContent, '{"author":"Ada"}');
    assert.isNull($('#dev-index-results script'));
    assert.isFalse($('#dev-index-next').disabled);
    responses.index = (url) => ({
      rows: [{ title: 'Next page' }], offset: Number(url.searchParams.get('offset')), limit: 1,
    });
    click('index-next');
    await status('index', '51–51 records; site-wide total unknown');
    assert.isFalse($('#dev-index-prev').disabled);
    click('index-prev');
    await status('index', '1–1 records; site-wide total unknown');
    responses.index = { rows: [], offset: 0 };
    click('index-load');
    await status('index', 'No matches');
    assert.isTrue($('#dev-index-next').disabled);
    assert.equal($('#dev-index-results tbody').children.length, 0);
  });
});
