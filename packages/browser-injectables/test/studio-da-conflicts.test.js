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
import { reviewDaContent } from '../src/studio-da-conflicts.js';

describe('DA concurrent author conflict review', () => {
  let studio;
  let calls;
  let diff;
  const dialog = () => document.querySelector('.da-conflict');
  const wait = async () => {
    const end = Date.now() + 3000;
    while (!dialog()?.open) {
      if (Date.now() > end) {
        throw Error('Conflict comparison did not open.');
      }
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
    return dialog();
  };
  beforeEach(() => {
    calls = [];
    diff = {
      path: 'example.html',
      before: '<main><p>Remote edit</p><script>parent.conflictUnsafe = true;</script></main>',
      after: '<main><p>Local edit</p></main>',
      afterRevision: 'local-hash',
      resolution: {
        remoteHash: 'remote-hash',
        regions: [
          { text: '<main>' },
          { local: '<p>Local edit</p>', remote: '<p>Remote edit</p>' },
          { text: '</main>' },
        ],
      },
    };
    studio = {
      route: '/studio',
      pagePath: '/example',
      async mutate(url, method, body) {
        calls.push({ url, body });
        return url.endsWith('/review') ? { conflicts: ['example.html'] } : { message: 'Resolved locally' };
      },
      async request() { return diff; },
      async confirm() { return false; },
      emit() {},
      async open(page) { calls.push({ page }); },
    };
  });
  afterEach(() => {
    dialog()?.close();
    dialog()?.remove();
  });

  it('shows inert comparisons and cancels without authorizing any write', async () => {
    const reviewed = reviewDaContent(studio, ['example.html'], 'revision');
    const modal = await wait();
    assert.include(modal.querySelector('iframe').srcdoc, 'Remote');
    assert.notInclude(modal.querySelector('iframe').srcdoc, 'conflictUnsafe');
    assert.equal(modal.querySelector('iframe').getAttribute('sandbox'), 'allow-same-origin');
    modal.querySelector('[data-action="cancel"]').click();
    assert.isTrue((await reviewed).cancelled);
    assert.equal(calls.length, 1);
  });

  it('requires a separate destructive approval to overwrite the exact reviewed DA source', async () => {
    const reviewed = reviewDaContent(studio, ['example.html'], 'revision');
    (await wait()).querySelector('[data-action="overwrite"]').click();
    assert.isTrue((await reviewed).cancelled);
    assert.equal(calls.length, 1);
    studio.confirm = async (options) => {
      assert.isTrue(options.danger);
      assert.equal(options.comparison.before, diff.before);
      return true;
    };
    const approved = reviewDaContent(studio, ['example.html'], 'revision');
    (await wait()).querySelector('[data-action="overwrite"]').click();
    assert.isTrue((await approved).resolved);
    assert.deepEqual(calls.at(-1), {
      url: '/studio/changes/content/resolve',
      body: {
        path: 'example.html',
        revision: 'revision',
        remoteHash: 'remote-hash',
        action: 'overwrite',
        confirm: true,
      },
    });
    assert.isFalse(calls.some((call) => call.url?.includes('/publish/')));
  });

  it('takes DA changes per region, saves the merged local page and stops before pushing', async () => {
    const reviewed = reviewDaContent(studio, ['example.html'], 'revision');
    const modal = await wait();
    modal.querySelector('[value="merge"]').click();
    assert.equal(calls.length, 1, 'Unchosen conflicts cannot be marked resolved');
    const select = modal.querySelector('select');
    select.value = 'remote';
    select.dispatchEvent(new Event('change'));
    modal.querySelector('[value="merge"]').click();
    const result = await reviewed;
    assert.isTrue(result.resolved);
    assert.isTrue(result.merged);
    assert.equal(calls[1].body.html, '<main><p>Remote edit</p></main>');
    assert.equal(calls[1].body.action, 'merge');
    assert.equal(calls[2].page, '/example');
    assert.isFalse(calls.some((call) => call.url?.includes('/publish/')));
  });

  it('keeps both changes or accepts manually edited HTML without executing it', async () => {
    const reviewed = reviewDaContent(studio, ['example.html'], 'revision');
    const modal = await wait();
    const select = modal.querySelector('select');
    select.value = 'both';
    select.dispatchEvent(new Event('change'));
    assert.include(modal.querySelector('textarea').value, 'Local edit</p><p>Remote edit');
    select.value = 'edit';
    select.dispatchEvent(new Event('change'));
    const source = modal.querySelector('textarea');
    assert.isFalse(source.hidden);
    source.value = '<p>Combined author edits</p>';
    modal.querySelector('[value="merge"]').click();
    await reviewed;
    assert.equal(calls[1].body.html, '<main><p>Combined author edits</p></main>');
  });

  it('rejects a stale assistant action after the comparison and never resolves or publishes it', async () => {
    let active = true;
    const reviewed = reviewDaContent(studio, ['example.html'], 'revision', () => {
      if (!active) {
        throw Error('Action expired');
      }
    }).then(() => null, (error) => error);
    const modal = await wait();
    active = false;
    modal.querySelector('[data-action="overwrite"]').click();
    assert.equal((await reviewed).message, 'Action expired');
    assert.equal(calls.length, 1);
  });
});
