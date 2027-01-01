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
import { initPages } from '../src/studio-pages.js';
import { initReset } from '../src/studio-reset.js';

const tick = () => new Promise((resolve) => {
  setTimeout(resolve, 10);
});
async function waitFor(condition) {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('Studio page workflow did not settle.');
    }
    // eslint-disable-next-line no-await-in-loop
    await tick();
  }
}

describe('Studio page and reset workflows', () => {
  let host;
  let studio;
  let pages;
  let calls;
  let listeners;
  const find = (selector) => document.querySelector(selector);
  const notify = (name) => listeners.get(name)?.();
  const submit = () => find('#new-page-form').dispatchEvent(new Event('submit', { cancelable: true }));
  const key = (node, value, options = {}) => node.dispatchEvent(new window.KeyboardEvent('keydown', {
    bubbles: true, cancelable: true, key: value, ...options,
  }));
  const tree = (path) => find(`[data-tree-key="${path}"]`);
  const refresh = async () => {
    notify('saved');
    await waitFor(() => find('#page-list').getAttribute('aria-busy') === 'false');
  };
  beforeEach(() => {
    host = document.createElement('div');
    host.innerHTML = '<button id="new-page-toggle"></button><form id="new-page-form" hidden><input id="new-page-path"><input type="checkbox" id="new-page-copy"><button>Create</button></form><input id="page-search"><span id="page-summary"></span><span id="page-count"></span><button id="page-refresh"></button><ul id="page-list"></ul><button id="reset-remote"></button>';
    document.body.append(host);
    pages = [
      { path: '/', title: 'Home' },
      { path: '/news/', title: 'News' },
      { path: '/news/story', title: 'Story' },
      { path: '/footer', title: 'Footer', fragment: true },
    ];
    listeners = new Map();
    calls = [];
    studio = {
      route: '/studio',
      pagePath: '/',
      revision: 'r1',
      busy: false,
      dirty: true,
      project: { daUrl: 'https://da.live/#/org/site' },
      on: (name, callback) => listeners.set(name, callback),
      emit: (name) => calls.push(['emit', name]),
      request: async () => ({ pages }),
      mutate: async (...args) => {
        calls.push(['mutate', ...args]);
      },
      open: async (...args) => {
        calls.push(['open', ...args]);
        return true;
      },
      confirmDiscard: async () => true,
      confirm: async (options) => {
        calls.push(['confirm', options]);
        return true;
      },
      setBusy: (busy) => { studio.busy = busy; },
      showTab: (tab) => calls.push(['tab', tab]),
      clear: () => calls.push(['clear']),
      refreshPreview: () => calls.push(['preview']),
      message: (...args) => calls.push(['message', ...args]),
    };
  });
  afterEach(() => {
    document.querySelectorAll('.reset-dialog').forEach((dialog) => {
      dialog.close('cancel');
      dialog.remove();
    });
    host.remove();
  });

  it('navigates nested pages with a roving keyboard focus and contextual DA links', async () => {
    initPages(studio);
    await waitFor(() => find('#page-count').textContent === '4');
    assert.equal(find('#page-list').getAttribute('role'), 'tree');
    assert.include(find('#page-summary').textContent, '4 local pages');
    const folder = tree('folder:/news');
    folder.focus();
    key(folder, 'ArrowRight');
    assert.equal(tree('folder:/news').getAttribute('aria-expanded'), 'true');
    key(tree('folder:/news'), 'ArrowRight');
    assert.equal(document.activeElement.dataset.pagePath, '/news/');
    key(document.activeElement, 'ArrowDown');
    assert.equal(document.activeElement.dataset.pagePath, '/news/story');
    key(document.activeElement, 'ArrowLeft');
    assert.equal(document.activeElement.dataset.folderPath, '/news');
    key(document.activeElement, 'ArrowLeft');
    assert.equal(tree('folder:/news').getAttribute('aria-expanded'), 'false');
    key(document.activeElement, 'End');
    assert.equal(document.activeElement.dataset.pagePath, '/');
    key(document.activeElement, 'Home');
    assert.equal(document.activeElement.dataset.folderPath, '/news');
    key(document.activeElement, 'f');
    assert.equal(document.activeElement.dataset.pagePath, '/footer');
    key(document.activeElement, 'o');
    key(document.activeElement, 'x');
    key(document.activeElement, 'ArrowUp');
    key(document.activeElement, 'Enter');
    key(tree('page:/footer'), ' ', { ctrlKey: true });
    key(tree('page:/footer'), ' ');
    await tick();
    assert.deepInclude(calls, ['open', '/footer']);
    const link = tree('page:/footer').querySelector('.page-da-link');
    assert.include(link.href, '/org/site/footer');
    link.addEventListener('click', (event) => event.preventDefault());
    const before = calls.length;
    link.click();
    assert.equal(calls.length, before, 'DA links do not also open the local page');
    studio.pagePath = '/news/story';
    notify('page');
    assert.equal(tree('folder:/news').getAttribute('aria-expanded'), 'true');
    assert.equal(tree('page:/news/story').getAttribute('aria-selected'), 'true');
  });

  it('filters folders, clears searches and offers page creation on an empty site', async () => {
    initPages(studio);
    await refresh();
    const search = find('#page-search');
    search.value = 'news';
    search.dispatchEvent(new Event('input'));
    assert.equal(find('#page-summary').textContent, '2 of 4 pages');
    tree('folder:/news').firstElementChild.click();
    assert.equal(tree('folder:/news').getAttribute('aria-expanded'), 'false');
    search.value = 'not-found';
    search.dispatchEvent(new Event('input'));
    assert.include(find('#page-list').textContent, 'No matching pages');
    find('#page-list button').click();
    assert.equal(search.value, '');
    assert.strictEqual(document.activeElement, search);
    pages = [];
    await refresh();
    assert.include(find('#page-list').textContent, 'No local pages yet');
    find('#page-list button').click();
    assert.isFalse(find('#new-page-form').hidden);
    assert.strictEqual(document.activeElement, find('#new-page-path'));
    find('#new-page-toggle').click();
    assert.isTrue(find('#new-page-form').hidden);
    pages = [{ path: '/', title: 'Home' }];
    studio.project = null;
    studio.pagePath = null;
    notify('page');
    await refresh();
    assert.include(find('#page-summary').textContent, '1 local page in');
    assert.isNull(find('.page-da-link'));
  });

  it('ignores stale refreshes and exposes recoverable refresh failures', async () => {
    initPages(studio);
    await refresh();
    const pending = [];
    studio.request = () => new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
    });
    notify('saved');
    notify('project-changed');
    pending[1].resolve({ pages: [{ path: '/new', title: 'Latest' }] });
    await tick();
    pending[0].resolve({ pages: [{ path: '/stale', title: 'Stale' }] });
    await tick();
    assert.exists(tree('page:/new'));
    assert.isNull(tree('page:/stale'));
    find('#page-refresh').click();
    pending[2].reject(new Error('Offline'));
    await tick();
    assert.include(find('#page-summary').textContent, 'Pages unavailable');
    assert.deepInclude(calls, ['message', 'Offline', true]);
    notify('saved');
    notify('project-changed');
    const count = calls.length;
    pending[3].reject(new Error('Stale failure'));
    pending[4].resolve({ pages });
    await tick();
    assert.equal(calls.length, count);
    assert.isFalse(find('#page-refresh').disabled);
  });

  it('creates normalized pages and copies only after unsaved changes are confirmed', async () => {
    initPages(studio);
    await refresh();
    studio.busy = true;
    submit();
    studio.busy = false;
    studio.confirmDiscard = async () => false;
    submit();
    await tick();
    assert.isEmpty(calls);
    studio.confirmDiscard = async () => true;
    find('#new-page-path').value = ' /Product News.HTML ';
    find('#new-page-copy').checked = true;
    submit();
    await waitFor(() => calls.some(([name]) => name === 'tab'));
    assert.deepInclude(calls, ['mutate', '/studio/pages', 'POST', { path: '/product-news', from: '/' }]);
    assert.deepInclude(calls, ['open', '/product-news', { force: true }]);
    assert.deepInclude(calls, ['tab', 'outline']);
    assert.isTrue(find('#new-page-form').hidden);
    assert.equal(find('#new-page-path').value, '');
    assert.isFalse(find('#new-page-copy').checked);
    studio.mutate = async () => {
      throw new Error('Create failed');
    };
    submit();
    await waitFor(() => calls.some((call) => call[1] === 'Create failed'));
    assert.deepInclude(calls, ['message', 'Create failed', true]);
    assert.isFalse(studio.busy);
  });

  it('deletes only the confirmed page and keeps editing when deletion fails', async () => {
    initPages(studio);
    await refresh();
    const remove = () => key(tree('page:/'), 'Delete');
    studio.confirm = async () => false;
    remove();
    await tick();
    assert.isEmpty(calls);
    studio.confirm = async () => {
      studio.pagePath = '/footer';
      return true;
    };
    remove();
    await tick();
    assert.isEmpty(calls, 'a page switch during confirmation cannot delete a different page');
    studio.pagePath = '/';
    studio.confirm = async () => true;
    studio.mutate = async () => {
      throw new Error('Delete failed');
    };
    remove();
    await tick();
    assert.deepInclude(calls, ['message', 'Delete failed', true]);
    assert.notDeepInclude(calls, ['clear']);
    studio.mutate = async (...args) => {
      calls.push(['mutate', ...args]);
      pages = [{ path: '/footer', title: 'Footer', fragment: true }, { path: '/next', title: 'Next' }];
    };
    remove();
    await waitFor(() => calls.some(([name]) => name === 'clear'));
    assert.deepInclude(calls, ['mutate', '/studio/page?path=%2F', 'DELETE', { revision: 'r1' }]);
    assert.deepInclude(calls, ['open', '/next', { force: true }]);
    assert.deepInclude(calls, ['message', 'Deleted /.']);
    studio.pagePath = '/next';
    notify('page');
    pages = [];
    studio.mutate = async () => {};
    key(tree('page:/next'), 'Delete');
    await waitFor(() => calls.some((call) => call[1]?.includes?.('Create a page')));
    assert.deepInclude(calls, ['message', 'Deleted /next. Create a page to continue editing.']);
  });

  const chooseReset = async (target) => {
    find('#reset-remote').click();
    const closed = new Promise((resolve) => {
      find('.reset-dialog').addEventListener('close', resolve, { once: true });
    });
    find(`.reset-dialog [value="${target}"]`).click();
    await closed;
    await tick();
  };
  it('resets content only after confirmation and reopens or clears the current page', async () => {
    studio.mutate = async (...args) => {
      calls.push(['mutate', ...args]);
      return { message: 'Reset complete' };
    };
    initReset(studio);
    await chooseReset('content');
    assert.deepInclude(calls, ['mutate', '/studio/reset/content', 'POST', { confirm: true }]);
    assert.include(calls.find(([name]) => name === 'confirm')[1].description, 'Unsaved edits');
    assert.deepInclude(calls, ['open', '/', { force: true }]);
    assert.deepInclude(calls, ['emit', 'project-changed']);
    assert.deepInclude(calls, ['message', 'Reset complete']);
    studio.open = async () => false;
    await chooseReset('both');
    assert.deepInclude(calls, ['clear']);
    assert.deepInclude(calls, ['tab', 'pages']);
    studio.pagePath = null;
    await chooseReset('both');
    assert.isFalse(studio.busy);
  });

  it('preserves unsaved content on a code-only reset and reports mutation errors', async () => {
    studio.mutate = async () => ({ message: 'Code reset' });
    initReset(studio);
    await chooseReset('code');
    assert.deepInclude(calls, ['preview']);
    assert.notInclude(calls.find(([name]) => name === 'confirm')[1].description, 'Unsaved edits');
    studio.confirm = async () => false;
    const before = calls.length;
    await chooseReset('both');
    assert.equal(calls.length, before);
    studio.confirm = async () => true;
    studio.mutate = async () => {
      throw new Error('Remote unavailable');
    };
    await chooseReset('both');
    assert.deepInclude(calls, ['message', 'Remote unavailable', true]);
    assert.isFalse(studio.busy);
    await chooseReset('cancel');
    assert.strictEqual(document.activeElement, find('#reset-remote'));
    studio.busy = true;
    find('#reset-remote').click();
    assert.isFalse(find('.reset-dialog').open);
  });
});
