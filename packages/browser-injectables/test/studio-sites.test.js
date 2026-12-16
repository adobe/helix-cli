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
import {
  initSites, initProjectConnections, renderProjectLinks, daPageUrl,
} from '../src/studio-sites.js';

describe('Studio local sites dashboard', () => {
  let trigger;
  let dashboard;
  let studio;
  let mutations;
  let navigations;
  let state;
  const $ = (selector) => dashboard.querySelector(selector);

  async function waitFor(condition, timeout = 3000) {
    const deadline = Date.now() + timeout;
    while (!condition()) {
      if (Date.now() > deadline) {
        throw Error('Sites dashboard did not update.');
      }
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
    }
  }

  async function open() {
    trigger.click();
    await waitFor(() => $('.site-entry') && dashboard.getAttribute('aria-busy') === 'false');
  }

  beforeEach(() => {
    sessionStorage.removeItem('aem-studio-github-site');
    trigger = document.createElement('button');
    trigger.id = 'workspace-switcher';
    document.body.append(trigger);
    state = {
      registry: '/home/.aem/aem-studio',
      defaultDirectory: '/home/.aem/aem-studio/projects',
      sites: [
        {
          id: 'first', name: 'Current project', directory: '/sites/first', current: true, available: true, running: true,
        },
        {
          id: 'second', name: 'Second <site>', directory: '/sites/second', source: 'https://example.com/', available: true, running: false,
        },
        {
          id: 'missing', name: 'Missing', directory: '/missing', available: false,
        },
      ],
    };
    mutations = [];
    navigations = [];
    studio = {
      route: '/studio',
      async request() { return state; },
      async mutate(...args) {
        mutations.push(args);
        return { url: 'http://127.0.0.1:32100/.aem/cli/studio' };
      },
      async navigate(url) {
        navigations.push(url);
        return false;
      },
    };
    initSites(studio);
    dashboard = document.querySelector('#sites-dashboard');
  });

  afterEach(() => {
    dashboard.close();
    dashboard.remove();
    trigger.remove();
  });

  it('opens from the workspace name, safely renders local sites and filters folders', async () => {
    await open();
    assert.isTrue(dashboard.open);
    assert.isNull($('site'));
    assert.include($('.sites-list').textContent, 'Second <site>');
    assert.isTrue($('[aria-label="Open site Missing"]').disabled);
    const search = $('#sites-search');
    search.value = '/sites/second';
    search.dispatchEvent(new Event('input'));
    assert.equal(dashboard.querySelectorAll('.site-entry').length, 1);
    assert.include($('.sites-list').textContent, 'Second <site>');
    assert.equal(mutations.length, 0);
    $('[aria-label="Close local sites"]').click();
    await waitFor(() => !dashboard.open && document.activeElement === trigger);
    assert.equal(document.activeElement, trigger);
  });

  it('opens a site through the protected API and preserves a cancelled unsaved-draft navigation', async () => {
    await open();
    $('[aria-label="Open site Second <site>"]').click();
    await waitFor(() => navigations.length && dashboard.getAttribute('aria-busy') === 'false');
    assert.deepEqual(mutations, [['/studio/sites/open', 'POST', { id: 'second' }]]);
    assert.isTrue(dashboard.open);
    assert.include($('#sites-status').textContent, 'draft is preserved');
  });

  it('renders icon-only external connections on cards without opening or switching the site', async () => {
    Object.assign(state.sites[0], {
      githubUrl: 'https://github.com/octo/site',
      daUrl: 'https://da.live/#/content-org/content-site',
    });
    await open();
    const links = $('.site-entry .project-links');
    assert.equal(links.textContent, '');
    assert.equal(links.querySelectorAll('svg').length, 2);
    assert.equal(links.querySelector('[aria-label="Open GitHub repository"]').href, 'https://github.com/octo/site');
    const da = links.querySelector('[aria-label="Open DA content"]');
    assert.equal(da.href, 'https://da.live/#/content-org/content-site');
    assert.equal(da.target, '_blank');
    assert.include(da.rel, 'noopener');
    da.addEventListener('click', (event) => event.preventDefault());
    da.click();
    assert.equal(mutations.length, 0);
    assert.equal(navigations.length, 0);
    assert.equal($('.site-entry:nth-child(2) .project-link').getAttribute('aria-disabled'), 'true');
    // eslint-disable-next-line no-script-url
    renderProjectLinks(links, { githubUrl: 'javascript:alert(1)', daUrl: 'https://da.live.evil.example/#/org/site' });
    assert.equal(links.querySelectorAll('a').length, 0);
  });

  it('maps actual DA page documents including home and directory indexes without accepting unrelated hosts', () => {
    const site = 'https://da.live/#/content-org/content-site';
    assert.equal(daPageUrl(site, '/'), 'https://da.live/edit#/content-org/content-site/index');
    assert.equal(daPageUrl(site, '/products/'), 'https://da.live/edit#/content-org/content-site/products/index');
    assert.equal(daPageUrl(site, '/products/item.html'), 'https://da.live/edit#/content-org/content-site/products/item');
    assert.equal(daPageUrl(site, '/news/a#b'), 'https://da.live/edit#/content-org/content-site/news/a%23b');
    assert.isNull(daPageUrl('https://da.live.evil.example/#/org/site', '/'));
    assert.isNull(daPageUrl('https://user@da.live/#/org/site', '/'));
    assert.isNull(daPageUrl(null, '/'));
    assert.isNull(daPageUrl(site, null));
    assert.isNull(daPageUrl(site, '/../private'));
  });

  it('prompts for missing DA on project startup, retries invalid input and renders saved header links', async () => {
    const links = document.createElement('nav');
    links.id = 'project-links';
    document.body.append(links);
    const inputs = ['invalid', 'https://da.live/#/org/site'];
    const prompts = [];
    studio.prompt = async (options) => {
      prompts.push(options);
      return inputs.shift();
    };
    studio.mutate = async (...args) => {
      mutations.push(args);
      if (mutations.length === 1) {
        throw Error('Enter a DA destination as organization/site.');
      }
      return { githubUrl: 'https://github.com/octo/site', daUrl: 'https://da.live/#/org/site' };
    };
    try {
      const project = { githubUrl: 'https://github.com/octo/site', daUrl: null };
      await initProjectConnections(studio, project);
      assert.equal(prompts.length, 2);
      assert.include(prompts[1].description, 'organization/site');
      assert.deepEqual(mutations[1], ['/studio/project/da', 'POST', { destination: 'https://da.live/#/org/site' }]);
      assert.equal(links.textContent, '');
      assert.equal(links.querySelector('[aria-label="Open DA content"]').href, project.daUrl);
      await initProjectConnections(studio, project);
      assert.equal(prompts.length, 2);
    } finally {
      links.remove();
    }
  });

  it('lets a cancelled DA setup be reopened from its header icon', async () => {
    const links = document.createElement('nav');
    links.id = 'project-links';
    document.body.append(links);
    let prompts = 0;
    studio.prompt = async () => {
      prompts += 1;
      return null;
    };
    try {
      await initProjectConnections(studio, {});
      links.querySelector('[aria-label="Configure DA content"]').click();
      await waitFor(() => prompts === 2);
      assert.equal(mutations.length, 0);
      assert.equal(links.textContent, '');
    } finally {
      links.remove();
    }
  });

  it('submits create or existing-folder choices and keeps startup failures visible', async () => {
    await open();
    $('#sites-add').click();
    assert.isFalse($('#sites-form').hidden);
    const mode = $('#sites-mode');
    mode.value = 'existing';
    mode.dispatchEvent(new Event('change'));
    assert.equal($('#sites-submit').textContent, 'Open project');
    $('#sites-directory').value = '/sites/existing';
    $('#sites-source').value = 'https://main--demo--org.aem.page/';
    studio.mutate = async (...args) => {
      mutations.push(args);
      throw Error('Folder already exists; choose an existing project.');
    };
    $('#sites-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => !$('#sites-error').hidden);
    assert.equal(mutations[0][2].mode, 'existing');
    assert.equal(mutations[0][2].source, 'https://main--demo--org.aem.page/');
    assert.equal($('#sites-directory').value, '/sites/existing');
    assert.isFalse($('#sites-submit').disabled);
    assert.equal(navigations.length, 0);
    assert.include($('#sites-error').textContent, 'Folder already exists');
  });

  it('locks duplicate submissions and Escape during startup, then offers the new site without discarding a draft', async () => {
    await open();
    let finish;
    studio.mutate = async (...args) => {
      mutations.push(args);
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    $('#sites-add').click();
    const mode = $('#sites-mode');
    mode.value = 'existing';
    mode.dispatchEvent(new Event('change'));
    $('#sites-directory').value = '/sites/new';
    $('#sites-form').dispatchEvent(new Event('submit', { cancelable: true }));
    $('#sites-form').dispatchEvent(new Event('submit', { cancelable: true }));
    assert.equal(mutations.length, 1);
    assert.equal(mutations[0][2].mode, 'existing');
    assert.isTrue($('#sites-submit').disabled);
    const cancel = new Event('cancel', { cancelable: true });
    dashboard.dispatchEvent(cancel);
    assert.isTrue(cancel.defaultPrevented);
    finish({ url: 'http://127.0.0.1:32100/.aem/cli/studio' });
    await waitFor(() => navigations.length && dashboard.getAttribute('aria-busy') === 'false');
    assert.include($('#sites-status').textContent, 'current draft is preserved');
  });

  it('guides GitHub sign-in, repository creation, Code Sync and Adobe content before opening the new site', async () => {
    let account = { state: 'signed-out', message: '' };
    let repository = null;
    let content = {
      cloned: false, destination: 'octo/my-site', authentication: { state: 'idle', authenticated: false }, pulled: null,
    };
    let releaseCreate;
    const site = {
      owner: 'octo', repo: 'my-site', htmlUrl: 'https://github.com/octo/my-site', codeSyncUrl: 'https://github.com/apps/aem-code-sync/installations/new', ready: true, codeSync: false, content: false,
    };
    const popup = {
      document: { body: {} },
      location: {
        replace(url) {
          popup.url = url;
        },
      },
      close() {
        popup.closed = true;
      },
    };
    const originalOpen = window.open;
    window.open = () => popup;
    studio.request = async (url) => {
      if (url === '/studio/github') {
        return account;
      }
      if (url === '/studio/github/repos/octo/my-site') {
        return repository;
      }
      if (url === '/studio/github/repos/octo/my-site/content') {
        return content;
      }
      return state;
    };
    studio.mutate = async (...args) => {
      mutations.push(args);
      if (args[0] === '/studio/github/login') {
        account = { state: 'pending', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device' };
        return account;
      }
      if (args[0] === '/studio/github/repos') {
        await new Promise((resolve) => {
          releaseCreate = resolve;
        });
        repository = { ...site };
        return repository;
      }
      if (args[0].endsWith('/content/auth')) {
        content = { ...content, cloned: true, authentication: { state: 'waiting', authenticated: false, loginUrl: 'https://ims.example/authorize' } };
        return content;
      }
      if (args[0].endsWith('/content/pull')) {
        content = { ...content, pulled: { files: 4, starter: false } };
        return content;
      }
      return { url: 'http://127.0.0.1:32100/.aem/cli/studio' };
    };
    try {
      await open();
      $('#sites-add').click();
      assert.equal($('#sites-mode').value, 'github');
      assert.isTrue($('#sites-local').hidden);
      await waitFor(() => $('#github-login'));
      assert.isTrue($('#sites-submit').disabled);
      $('#github-login').click();
      await waitFor(() => $('#github-code'));
      assert.equal($('#github-code').textContent, 'ABCD-1234');
      account = { state: 'signed-in', user: { login: 'octo', avatarUrl: null } };
      await waitFor(() => $('#github-name'), 5000);
      assert.equal($('#github-owner').value, 'octo');
      $('#github-name').value = 'Bad Name';
      $('#github-create').click();
      await waitFor(() => $('#github-error'));
      $('#github-name').value = 'my-site';
      $('#github-create').click();
      await waitFor(() => $('#github-create .spinner'));
      assert.equal($('#github-create').getAttribute('aria-busy'), 'true');
      releaseCreate();
      await waitFor(() => $('#github-code-sync'));
      assert.deepEqual(mutations.at(-1), ['/studio/github/repos', 'POST', { owner: 'octo', name: 'my-site', private: false }]);
      assert.include($('[data-step="sync"]').textContent, 'opens a new page');
      assert.isNull($('.setup-checks'));
      assert.equal($('[data-step="content"]').dataset.state, 'todo');
      assert.isTrue($('#sites-submit').disabled);

      $('#github-check').click();
      await waitFor(() => $('.setup-check[data-state="checking"]'));
      assert.include($('[data-step="sync"]').textContent, 'Checking AEM Code Sync');
      assert.equal($('[data-step="content"]').dataset.state, 'todo');
      repository = { ...site, codeSync: true };
      await waitFor(() => $('[data-step="sync"]').dataset.state === 'done', 5000);
      assert.include($('[data-step="sync"]').textContent, 'All steps are complete');
      assert.equal($('[data-step="content"]').dataset.state, 'current');
      assert.isTrue($('#sites-submit').disabled);

      await waitFor(() => $('#adobe-login'));
      $('#adobe-login').click();
      await waitFor(() => popup.url);
      assert.equal(popup.url, 'https://ims.example/authorize');
      assert.include($('[data-step="content"]').textContent, 'Complete Adobe sign-in');
      content = { ...content, authentication: { state: 'signed-in', authenticated: true } };
      await waitFor(() => $('#github-pull'), 5000);
      assert.isTrue(popup.closed);
      assert.isTrue($('#sites-submit').disabled);
      $('#github-pull').click();
      await waitFor(() => $('[data-step="content"]').dataset.state === 'done');
      assert.include($('[data-step="content"]').textContent, 'Pulled 4 files');
      assert.isFalse($('#sites-submit').disabled);

      $('#sites-form').dispatchEvent(new Event('submit', { cancelable: true }));
      assert.ok($('#sites-submit .spinner'));
      await waitFor(() => navigations.length);
      assert.deepEqual(mutations.at(-1), ['/studio/sites/open', 'POST', { mode: 'github', owner: 'octo', repo: 'my-site' }]);
      assert.isNull(sessionStorage.getItem('aem-studio-github-site'));
      await waitFor(() => !$('#sites-submit .spinner'));
    } finally {
      window.open = originalOpen;
    }
  });
});
