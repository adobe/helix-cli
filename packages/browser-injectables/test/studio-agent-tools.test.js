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
import { executeStudioAction } from '../src/studio-agent-tools.js';

describe('Studio actions requested by an assistant', () => {
  let studio;
  let calls;
  let approvals;
  let root;
  const run = (name, args = {}, extra = {}) => executeStudioAction(studio, {
    name, args, page: studio.pagePath, revision: studio.revision, ...extra,
  });
  async function fails(promise, message) {
    try {
      await promise;
      assert.fail('Expected action to fail');
    } catch (error) {
      assert.include(error.message, message);
    }
  }
  beforeEach(() => {
    calls = [];
    approvals = [];
    root = document.createElement('div');
    root.innerHTML = '<button id="undo"></button><button id="redo"></button><main></main>';
    document.body.append(root);
    studio = {
      route: '/studio',
      pagePath: '/news',
      revision: 'r1',
      html: '<p>Draft</p>',
      dirty: false,
      editor: root.querySelector('main'),
      confirm: async (options) => {
        approvals.push(options);
        return true;
      },
      mutate: async (...args) => {
        calls.push(args);
        return { html: '<p>Safe</p>', blocks: 2 };
      },
      request: async () => ({}),
      showTab: (tab) => calls.push(['tab', tab]),
      open: async (path) => {
        studio.pagePath = path;
        return true;
      },
      emit: (...args) => {
        calls.push(args);
        args[1]?.resolve?.();
      },
      transaction: (callback) => callback(),
      select: (node) => calls.push(['select', node]),
      save: async () => {
        studio.dirty = false;
      },
      refreshPreview: () => calls.push(['preview']),
    };
  });
  afterEach(() => root.remove());

  it('navigates panels and pages, refreshes previews and rejects cancelled navigation', async () => {
    assert.deepEqual(await run('show_panel', { panel: 'workspace' }), { panel: 'workspace' });
    assert.deepEqual(calls.shift(), ['tab', 'pages']);
    await run('show_panel', { panel: 'blocks' });
    assert.deepEqual(await run('open_page', { path: '/other' }), { page: '/other' });
    assert.deepEqual(await run('refresh_preview'), { refreshed: true });
    studio.open = async () => false;
    await fails(run('open_page'), 'cancelled navigation');
    await fails(run('unknown'), 'Unsupported');
  });

  it('rejects stale, inactive, busy and missing-page actions without side effects', async () => {
    await fails(executeStudioAction(studio, { name: 'save_page', page: '/news' }, () => false), 'no longer active');
    await fails(run('save_page', {}, { page: '/other' }), 'editor changed');
    await fails(run('save_page', {}, { revision: 'old' }), 'editor changed');
    studio.busy = true;
    await fails(run('save_page'), 'Wait for');
    studio.busy = false;
    studio.pagePath = null;
    await fails(run('save_page'), 'Open an idle page');
    assert.isEmpty(calls);
    assert.isEmpty(approvals);
  });

  it('requires explicit consent before sharing PDF text or creating local files', async () => {
    await run('read_local_pdf', { path: '/docs/design.pdf' });
    assert.include(approvals[0].description, 'original PDF stays on this machine');
    assert.deepEqual(calls[0], ['/studio/agent/documents/pdf', 'POST', { path: '/docs/design.pdf', confirm: true }]);
    await run('create_page', { path: '/new' });
    await run('create_block', { name: 'cards' });
    assert.deepEqual(calls[1], ['/studio/pages', 'POST', { path: '/new' }]);
    assert.deepEqual(calls[3], ['/studio/blocks', 'POST', { name: 'cards' }]);
    studio.confirm = async () => false;
    await fails(run('create_page'), 'author cancelled');
    assert.lengthOf(calls, 5);
  });

  it('compares proposed HTML and applies the sanitized response as one editor transaction', async () => {
    const result = await run('set_page_content', { html: '<p>Proposed</p>' });
    assert.equal(approvals[0].comparison.before, '<p>Draft</p>');
    assert.equal(approvals[0].comparison.after, '<p>Proposed</p>');
    assert.equal(studio.editor.innerHTML, '<p>Safe</p>');
    assert.deepEqual(result, { page: '/news', dirty: false, blocks: 2 });
    assert.deepEqual(calls.slice(1), [['select', null], ['tab', 'outline']]);
    studio.confirm = async () => {
      studio.html = 'changed';
      return true;
    };
    await fails(run('set_page_content'), 'editor changed');
  });

  it('rechecks editor context after asynchronous normalization', async () => {
    studio.mutate = async () => {
      studio.revision = 'r2';
      return { html: 'new' };
    };
    await fails(run('set_page_content', { html: 'new' }), 'editor changed');
    assert.equal(studio.editor.innerHTML, '');
  });

  it('inserts a block through the editor event and reports save failures', async () => {
    assert.deepEqual(await run('insert_block', { name: 'hero' }), { page: '/news', dirty: false });
    assert.equal(calls[0][0], 'insert-block');
    assert.equal(calls[0][1].name, 'hero');
    await fails(run('insert_block', { name: 'hero' }, { revision: undefined }), 'changed while confirming insertion');
    assert.deepEqual(await run('save_page'), { page: '/news', revision: 'r1', saved: true });
    studio.save = async () => {
      studio.dirty = true;
    };
    await fails(run('save_page'), 'could not save');
  });

  ['undo', 'redo'].forEach((name) => {
    it(`confirms ${name} and checks that its editor control remains available`, async () => {
      const control = root.querySelector(`#${name}`);
      let clicked = false;
      control.onclick = () => {
        clicked = true;
      };
      await run(name);
      assert.isTrue(clicked);
      control.disabled = true;
      await fails(run(name), `Nothing to ${name}`);
      control.disabled = false;
      studio.confirm = async () => {
        control.disabled = true;
        return true;
      };
      await fails(run(name), 'changed while confirming');
      control.remove();
      await fails(run(name), `Nothing to ${name}`);
    });
  });

  it('keeps unsaved content out of DA and EDS and scopes delivery to the saved revision', async () => {
    studio.dirty = true;
    await fails(run('push_to_da'), 'Save the current');
    await fails(run('eds_preview'), 'Save the current');
    studio.dirty = false;
    await run('eds_preview');
    await run('publish_page');
    assert.deepEqual(calls.filter(([url]) => url.startsWith('/studio/eds')), [
      ['/studio/eds/preview', 'POST', { path: '/news', revision: 'r1' }],
      ['/studio/eds/publish', 'POST', { path: '/news', revision: 'r1', confirm: true }],
    ]);
    assert.isTrue(approvals[0].danger);
    studio.confirm = async () => {
      studio.dirty = true;
      return true;
    };
    await fails(run('publish_page'), 'Save the current');
  });

  function publishing({ synced = false, mode = 'http', destination = 'org/site' } = {}) {
    const content = {
      mode, destination, revision: 'changes1', files: [{ path: 'news.html' }],
    };
    studio.request = async (url) => {
      if (url.includes('/eds?')) {
        return { synced, revision: 'r1', file: 'news.html' };
      }
      if (url.includes('/diff?')) {
        return { before: 'DA', after: 'Local' };
      }
      return { content };
    };
    studio.mutate = async (...args) => {
      calls.push(args);
      if (args[0].endsWith('/connect')) {
        content.mode = 'http';
      }
      return { pushed: true };
    };
    return content;
  }

  it('does not upload a page already synced at the current revision', async () => {
    publishing({ synced: true });
    assert.deepEqual(await run('push_to_da'), { synced: true, page: '/news' });
    assert.isEmpty(calls);
  });

  it('reviews only this page and explicitly confirms its diff before uploading to DA', async () => {
    publishing({ mode: 'git' });
    assert.deepEqual(await run('push_to_da'), { pushed: true });
    assert.deepEqual(calls.filter(([url]) => url.startsWith('/studio')), [
      ['/studio/changes/content/connect', 'POST', { org: 'org', site: 'site' }],
      ['/studio/changes/content/review', 'POST', { paths: ['news.html'], revision: 'changes1' }],
      ['/studio/changes/publish/content', 'POST', { paths: ['news.html'], revision: 'changes1' }],
    ]);
    assert.deepEqual(approvals[1].comparison, { file: 'news.html', before: 'DA', after: 'Local' });
    assert.equal(calls.at(-1)[0], 'project-changed');
  });

  it('rejects unavailable destinations and failed API migration without uploading', async () => {
    const content = publishing({ destination: '' });
    content.reason = 'Configure DA first';
    await fails(run('push_to_da'), 'Configure DA first');
    publishing({ mode: 'git', destination: 'invalid' });
    await fails(run('push_to_da'), 'API-only');
    publishing({ mode: 'git' });
    studio.mutate = async () => ({});
    await fails(run('push_to_da'), 'did not switch');
  });

  it('never retries a conflicted upload blindly after a 409', async () => {
    publishing();
    let uploads = 0;
    studio.mutate = async (url) => {
      if (url.endsWith('/publish/content')) {
        uploads += 1;
        throw Object.assign(Error('Changed on DA'), { status: 409 });
      }
      return {};
    };
    await fails(run('push_to_da'), 'Changed on DA');
    assert.equal(uploads, 1);
  });

  it('opens only validated delivery URLs after confirmation', async () => {
    const original = window.open;
    const opened = [];
    window.open = (...args) => opened.push(args);
    try {
      studio.request = async () => ({ previewOrigin: 'https://preview.example', liveOrigin: 'https://live.example' });
      await run('open_url', { target: 'local' });
      await run('open_url', { target: 'preview' });
      await run('open_url', { target: 'live' });
      assert.equal(opened[0][0], `${window.location.origin}/news`);
      assert.deepEqual(opened[2], ['https://live.example/news', '_blank', 'noopener,noreferrer']);
      studio.request = async () => ({});
      await fails(run('open_url', { target: 'preview' }), 'no configured');
      studio.request = async () => ({ liveOrigin: 'https://user:password@example.com' });
      await fails(run('open_url', { target: 'live' }), 'Invalid project');
      assert.lengthOf(opened, 3);
    } finally {
      window.open = original;
    }
  });
});
