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

describe('Studio EDS delivery controls', () => {
  let frame;
  let doc;
  let popup;
  async function waitFor(condition) {
    const deadline = Date.now() + 5000;
    while (!condition()) {
      if (Date.now() > deadline) {
        throw new Error('EDS controls did not reach the expected state.');
      }
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
  }
  const control = (action) => doc.querySelector(`[data-eds-action="${action}"]`);
  async function confirm(accepted) {
    await waitFor(() => doc.querySelector('dialog').open);
    const closed = new Promise((resolve) => {
      doc.querySelector('dialog').addEventListener('close', resolve, { once: true });
    });
    doc.querySelector(`dialog ${accepted ? '[value="confirm"]' : '[type="button"]'}`).click();
    await closed;
  }
  beforeEach(async () => {
    window.localStorage.removeItem('aem-studio-ai-open');
    frame = document.createElement('iframe');
    document.body.append(frame);
    const page = new URL('./studio-preview.html', import.meta.url).pathname;
    frame.src = `${new URL('./studio-fixture.html', import.meta.url).href}?path=${encodeURIComponent(page)}`;
    await waitFor(() => frame.contentWindow.ready
      && !frame.contentDocument.querySelector('[data-eds-action="preview"]')?.disabled);
    doc = frame.contentDocument;
    popup = {
      closed: false,
      document: { title: '', body: { textContent: '' } },
      location: { replace(address) { popup.url = address; } },
      close() { this.closed = true; },
    };
    frame.contentWindow.open = () => popup;
  });
  afterEach(() => frame.remove());

  it('opens the current local page with an icon while retaining a fresh local embedded preview', async () => {
    assert.isNotNull(control('preview').closest('#page-delivery'));
    assert.isNull(doc.querySelector('.preview-context [data-eds-action]'));
    const live = doc.querySelector('#open-preview');
    assert.isFalse(live.hidden);
    assert.equal(new URL(live.href).origin, window.location.origin);
    assert.equal(new URL(live.href).pathname, new URL(doc.querySelector('#preview').src).pathname);
    assert.equal(new URL(doc.querySelector('#preview').src).origin, window.location.origin);
    const before = live.href;
    doc.querySelector('#refresh-preview').click();
    assert.notEqual(live.href, before);
    assert.equal(new URL(live.href).origin, window.location.origin);
    live.addEventListener('click', (event) => event.preventDefault());
    const refreshed = live.href;
    live.click();
    assert.notEqual(live.href, refreshed);
    assert.equal(live.textContent, '');
    assert.equal(live.getAttribute('aria-label'), 'Open local preview');
  });

  it('keeps an icon-only DA page link beside Push to DA and updates it when opening another page', async () => {
    const da = doc.querySelector('#page-delivery [data-da-page]');
    assert.isFalse(da.hidden);
    assert.equal(da.textContent, '');
    assert.exists(da.querySelector('svg'));
    assert.equal(da.previousElementSibling.dataset.edsPush, '');
    assert.equal(da.getAttribute('aria-label'), 'Open this page in DA');
    assert.equal(da.target, '_blank');
    assert.include(da.rel, 'noopener');
    assert.include(da.href, 'https://da.live/edit#/content-org/content-site/');
    assert.isUndefined(frame.contentWindow.edsCalls);
    doc.querySelector('#page-path').value = '/products/';
    doc.querySelector('#page-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => da.href === 'https://da.live/edit#/content-org/content-site/products/index');
    const editor = doc.querySelector('#document').contentDocument.body;
    editor.querySelector('p').textContent = 'Unsaved DA draft';
    editor.dispatchEvent(new Event('input'));
    assert.isFalse(da.hidden);
    assert.include(da.title, 'not unsaved local edits');
    assert.isUndefined(frame.contentWindow.edsCalls);
  });

  it('updates EDS preview and loads a fresh remote and local page on every successful action', async () => {
    control('preview').click();
    await waitFor(() => popup.url && !control('preview').disabled);
    const first = popup.url;
    const local = doc.querySelector('#preview').src;
    assert.equal(new URL(first).origin, 'https://main--site--org.aem.page');
    assert.isNull(popup.opener);
    assert.equal(frame.contentWindow.edsCalls[0].body.revision, 'original');
    assert.equal(frame.contentWindow.edsCalls[0].action, 'preview');
    control('preview').click();
    await waitFor(() => popup.url !== first && !control('preview').disabled);
    assert.notEqual(doc.querySelector('#preview').src, local);
    const link = doc.querySelector('[data-eds-open]');
    assert.equal(link.href, popup.url);
    assert.equal(link.textContent, '');
    assert.isNotNull(link.querySelector('svg'));
    assert.equal(link.getAttribute('aria-label'), 'Open EDS preview');
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    assert.notEqual(link.href, popup.url);
  });

  it('requires a separate live confirmation and does nothing when it is cancelled', async () => {
    control('publish').click();
    await confirm(false);
    assert.isUndefined(frame.contentWindow.edsCalls);
    assert.isUndefined(popup.url);
    control('publish').click();
    await confirm(true);
    await waitFor(() => popup.url);
    assert.equal(frame.contentWindow.edsCalls[0].action, 'publish');
    assert.isTrue(frame.contentWindow.edsCalls[0].body.confirm);
    assert.equal(new URL(popup.url).origin, 'https://main--site--org.aem.live');
    assert.equal(doc.querySelector('[data-eds-open]').getAttribute('aria-label'), 'Open live page');
  });

  it('blocks unsaved drafts and preserves edits made while an EDS request is running', async () => {
    const editor = doc.querySelector('#document').contentDocument.body;
    editor.querySelector('p').textContent = 'Unsaved first';
    editor.dispatchEvent(new Event('input'));
    assert.isTrue(control('preview').disabled);
    assert.isTrue(control('publish').disabled);
    doc.querySelector('#undo').click();
    await waitFor(() => !control('preview').disabled);
    frame.contentWindow.edsGate = new Promise((resolve) => {
      frame.contentWindow.releaseEds = resolve;
    });
    control('preview').click();
    await waitFor(() => frame.contentWindow.edsCalls?.length);
    editor.querySelector('p').textContent = 'Draft during preview';
    editor.dispatchEvent(new Event('input'));
    frame.contentWindow.releaseEds();
    await waitFor(() => popup.url);
    assert.equal(doc.querySelector('#document').contentDocument.body, editor);
    assert.include(editor.textContent, 'Draft during preview');
    assert.isTrue(control('preview').disabled);
    assert.isFalse(doc.querySelector('#save').disabled);
  });

  it('provides a fresh-page link if the browser blocks the reserved tab', async () => {
    frame.contentWindow.open = () => null;
    control('preview').click();
    await waitFor(() => !doc.querySelector('[data-eds-open]').hidden);
    assert.equal(new URL(doc.querySelector('[data-eds-open]').href).origin, 'https://main--site--org.aem.page');
  });

  it('does not navigate on permission errors or unexpected response origins', async () => {
    frame.contentWindow.edsFailure = true;
    control('preview').click();
    await waitFor(() => !control('preview').disabled);
    assert.isTrue(popup.closed);
    assert.isUndefined(popup.url);
    assert.include(doc.querySelector('#notice-message').textContent, 'permission denied');
    popup.closed = false;
    frame.contentWindow.edsFailure = false;
    frame.contentWindow.edsResultUrl = 'https://unrelated.example/';
    control('preview').click();
    await waitFor(() => !control('preview').disabled);
    assert.isTrue(popup.closed);
    assert.isTrue(doc.querySelector('[data-eds-open]').hidden);
  });
});
