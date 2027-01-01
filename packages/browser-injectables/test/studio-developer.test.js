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
/* global DOMParser, InputEvent */
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';
import pageChecks from '../src/studio-developer-checks.js';

async function waitFor(condition) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('Developer workspace did not update.');
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

describe('Studio developer workspace', () => {
  let frame;
  let doc;
  let editor;
  let calls;
  let failure;
  const sample = {
    id: 'hero-home-0',
    page: '/',
    index: 0,
    variants: ['compact'],
    html: '<div class="hero compact"><div><div><p>Reusable project sample</p></div></div></div>',
  };
  beforeEach(async () => {
    window.localStorage.removeItem('aem-studio-ai-open');
    frame = document.createElement('iframe');
    document.body.append(frame);
    const path = new URL('./studio-preview.html', import.meta.url).pathname;
    frame.src = `${new URL('./studio-fixture.html', import.meta.url).href}?path=${encodeURIComponent(path)}&developer`;
    await waitFor(() => frame.contentWindow.ready
      && frame.contentDocument.querySelector('#document').contentDocument?.body?.isContentEditable);
    doc = frame.contentDocument;
    editor = doc.querySelector('#document').contentDocument.body;
    calls = [];
    failure = false;
    const original = frame.contentWindow.fetch;
    frame.contentWindow.fetch = async (address, options) => {
      const url = new URL(address, window.location.origin);
      if (!url.pathname.includes('/developer/')) {
        return original(address, options);
      }
      calls.push({ url, options });
      let body;
      if (url.pathname.endsWith('/library')) {
        body = { blocks: [{ name: 'hero', title: 'Hero', samples: [sample] }] };
      } else if (url.pathname.endsWith('/configuration')) {
        body = {
          project: { name: 'Test site' },
          source: { url: 'https://example.aem.page/' },
          configurationMode: { kind: 'undetermined', remoteValidated: false },
          connections: { code: { kind: 'git', repository: 'team/code' } },
          checks: [{
            severity: 'info', title: 'Remote configuration', detail: 'Not queried',
          }],
        };
      } else if (url.pathname.endsWith('/index')) {
        body = {
          rows: [{ title: '<script>Not HTML</script>', path: '/test' }],
          columns: ['title', 'path'],
          offset: Number(url.searchParams.get('offset')),
          total: 60,
          sourceUrl: 'https://example.aem.page/query-index.json',
          note: 'Published/live partition',
        };
      }
      return {
        ok: !failure,
        status: failure ? 502 : 200,
        async json() { return failure ? { message: 'Source unavailable. Try again.' } : body; },
      };
    };
  });
  afterEach(() => frame.remove());
  const tool = (name) => doc.querySelector(`#panel-developer [data-tool="${name}"]`).click();

  it('inspects authored block HTML and preserves the mounted unsaved document across navigation', async () => {
    editor.querySelector('p').textContent = 'Unsaved developer draft';
    editor.dispatchEvent(new Event('input'));
    doc.querySelector('#tab-developer').click();
    assert.isFalse(doc.querySelector('#developer-workspace').hidden);
    assert.include(doc.querySelector('#dev-authored').textContent, '<table');
    assert.include(doc.querySelector('#dev-block-facts').textContent, 'hero');
    assert.equal(doc.querySelector('#dev-block-links a').getAttribute('href'), '/blocks/hero/hero.js');
    doc.querySelector('#tab-pages').click();
    assert.isTrue(doc.querySelector('#developer-workspace').hidden);
    assert.equal(doc.querySelector('#document').contentDocument.body, editor);
    assert.include(editor.textContent, 'Unsaved developer draft');
    assert.isFalse(doc.querySelector('#save').disabled);
    assert.equal(calls.length, 0);
  });

  it('shows configuration results and recovers from an index failure without interpreting record markup', async () => {
    doc.querySelector('#tab-developer').click();
    tool('configuration');
    doc.querySelector('#dev-config-load').click();
    await waitFor(() => doc.querySelector('#dev-configuration-facts').textContent.includes('Test site'));
    assert.include(doc.querySelector('#dev-config-checks').textContent, 'Not queried');
    assert.include(doc.querySelector('#dev-configuration-facts').textContent, 'team/code');
    assert.include(doc.querySelector('#dev-configuration-facts').textContent, 'Not established from local files');
    tool('index');
    failure = true;
    doc.querySelector('#dev-index-load').click();
    await waitFor(() => doc.querySelector('#dev-index-status').getAttribute('role') === 'alert');
    failure = false;
    doc.querySelector('#dev-index-sheet').value = 'articles';
    doc.querySelector('#dev-index-query').value = 'Test & more';
    doc.querySelector('#dev-index-load').click();
    await waitFor(() => doc.querySelector('#dev-index-results td'));
    assert.include(doc.querySelector('#dev-index-results').textContent, '<script>Not HTML</script>');
    assert.isNull(doc.querySelector('#dev-index-results script'));
    assert.equal(calls.at(-1).url.searchParams.get('query'), 'Test & more');
    assert.equal(calls.at(-1).url.searchParams.get('sheet'), 'articles');
    failure = true;
    doc.querySelector('#dev-index-next').click();
    await waitFor(() => doc.querySelector('#dev-index-status').getAttribute('role') === 'alert');
    failure = false;
    doc.querySelector('#dev-index-next').click();
    await waitFor(() => doc.querySelector('#dev-index-status').textContent.startsWith('51'));
    assert.equal(calls.at(-1).url.searchParams.get('offset'), '50');
  });

  it('keeps Undo and Redo working when the editor selection is hidden by Developer tools', () => {
    const original = editor.innerHTML;
    const range = editor.ownerDocument.createRange();
    range.selectNodeContents(editor.querySelector('p'));
    const selection = editor.ownerDocument.defaultView.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText' }));
    editor.querySelector('p').textContent = 'Draft before inspection';
    editor.dispatchEvent(new InputEvent('input', { inputType: 'insertText' }));
    doc.querySelector('#tab-developer').click();
    doc.querySelector('#undo').click();
    assert.equal(editor.innerHTML, original);
    doc.querySelector('#redo').click();
    assert.include(editor.textContent, 'Draft before inspection');
    assert.isFalse(doc.querySelector('#developer-workspace').hidden);
  });

  it('discovers project variants without loading frames and inserts a sample only on explicit action', async () => {
    const original = editor.textContent;
    doc.querySelector('#tab-developer').click();
    tool('library');
    await waitFor(() => !doc.querySelector('#dev-library-insert').disabled);
    assert.include(doc.querySelector('#dev-library-facts').textContent, 'compact');
    assert.isNull(doc.querySelector('#dev-sample-stage iframe'));
    assert.equal(editor.textContent, original);
    const errors = [];
    frame.contentWindow.addEventListener('error', (event) => errors.push(event.message));
    doc.querySelector('#dev-library-insert').click();
    assert.include(editor.textContent, 'Reusable project sample', errors.join('\n'));
    assert.isFalse(doc.querySelector('#save').disabled);
    assert.isUndefined(frame.contentWindow.savedToken);
    doc.querySelector('#undo').click();
    assert.equal(editor.textContent, original);
  });
});

describe('Read-only developer page checks', () => {
  it('reports real heading, image, control and fragment problems with measurement caveats', () => {
    const doc = new DOMParser().parseFromString('<main><h1>Title</h1><h3>Skipped</h3><img><button></button><a href="#missing">Link</a></main>', 'text/html');
    const report = pageChecks(doc);
    assert.include(report.findings.map((item) => item.title), 'Skipped heading level');
    assert.include(report.findings.map((item) => item.title), 'Image needs an alt decision');
    assert.include(report.findings.map((item) => item.title), 'Control needs an accessible name');
    assert.include(report.findings.map((item) => item.title), 'Missing anchor target');
    assert.include(report.note, 'not a Lighthouse audit');
  });

  it('does not flag correctly labeled controls or deliberately decorative images', () => {
    const doc = new DOMParser().parseFromString('<main><h1>Title</h1><img alt=""><label>Name<input></label><button aria-label="Close"></button></main>', 'text/html');
    assert.deepEqual(pageChecks(doc).findings, []);
  });
});
