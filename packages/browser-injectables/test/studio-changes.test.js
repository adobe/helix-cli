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
import { initChanges } from '../src/studio-changes.js';

describe('Studio Changes panel', () => {
  let panel;
  let studio;
  let events;
  let requests;
  let mutations;
  let messages;
  let accepted;
  let state;
  let diffResult;
  let originalWindowOpen;
  let authPopup;

  async function waitFor(condition) {
    const end = Date.now() + 3000;
    while (!condition()) {
      if (Date.now() > end) {
        throw new Error('Changes panel did not update.');
      }
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
  }

  async function open() {
    events.get('tab')('changes');
    await waitFor(() => panel.querySelector('[data-publish="content"]'));
  }

  beforeEach(() => {
    originalWindowOpen = window.open;
    authPopup = {
      closed: false,
      document: { title: '', body: { textContent: '' } },
      location: { replace() {} },
      close() { this.closed = true; },
    };
    window.open = () => authPopup;
    panel = document.createElement('section');
    panel.id = 'panel-changes';
    panel.innerHTML = `<button id="changes-refresh">Refresh</button>
      <p id="changes-draft" hidden>Save your draft</p>
      <textarea id="changes-message" required>Update code</textarea>
      <div id="changes-list"></div>
      <dialog id="changes-diff" aria-label="Saved file comparison" hidden></dialog>
      <section class="pane" aria-label="Site preview">
        <div class="stage"><iframe id="preview" title="Site preview"></iframe></div>
      </section>`;
    document.body.append(panel);
    state = {
      code: {
        files: [{ path: 'scripts/app.js', status: 'modified' }],
        destination: 'org/site',
        branch: 'main',
        revision: 'code-review',
        canPublish: true,
      },
      content: {
        files: [{ path: 'index.html', status: 'modified' }],
        destination: 'org/site',
        revision: 'content-review',
        canPublish: true,
      },
    };
    events = new Map();
    requests = [];
    mutations = [];
    messages = [];
    accepted = false;
    diffResult = {
      path: 'index.html',
      baseline: 'Last DA sync',
      before: 'Before',
      after: '<script>Never execute</script>',
    };
    studio = {
      route: '/studio',
      dirty: false,
      busy: false,
      pagePath: '/',
      setBusy(value) { this.busy = value; },
      async open() { return true; },
      showTab(name) { events.get('tab')?.(name); },
      emit(name) { events.get(name)?.(); },
      on(name, callback) { events.set(name, callback); },
      async request(url) {
        requests.push(url);
        if (url.endsWith('/content/auth')) {
          return state.authentication;
        }
        if (url.includes('/diff?')) {
          return diffResult;
        }
        return state;
      },
      async mutate(...args) {
        mutations.push(args);
        if (args[0].endsWith('/changes/editors')) {
          return {
            path: args[2].path,
            editors: [
              { name: 'VS Code', url: 'vscode://file/project/scripts/app.js' },
              { name: 'Cursor', url: 'cursor://file/project/scripts/app.js' },
              { name: 'Zed', url: 'zed://file/project/scripts/app.js' },
            ],
          };
        }
        return { message: 'Published' };
      },
      async confirm() { return accepted; },
      message(...args) { messages.push(args); },
    };
    initChanges(studio);
  });

  afterEach(() => {
    window.open = originalWindowOpen;
    panel.remove();
  });

  it('loads lazily and keeps code and content destinations separate', async () => {
    assert.equal(requests.length, 0);
    assert.isNull(panel.querySelector('#changes-message'));
    await open();
    assert.deepEqual([...panel.querySelectorAll('h3')].map((heading) => heading.textContent), [
      'DA content', 'Git repository',
    ]);
    assert.isNotNull(panel.querySelector('button[title="scripts/app.js"]'));
    assert.include(panel.textContent, 'index.html');
    assert.equal(mutations.length, 0);
  });

  it('offers local editors only for the selected code file without launching on selection', async () => {
    await open();
    panel.querySelector('#changes-tab-code').click();
    const disabled = panel.querySelector('#changes-code .changes-editor > summary');
    assert.equal(disabled.textContent.trim(), '');
    assert.equal(disabled.querySelectorAll('svg').length, 2);
    assert.include(disabled.getAttribute('aria-label'), 'local editor');
    assert.equal(disabled.getAttribute('aria-disabled'), 'true');
    disabled.click();
    assert.isFalse(disabled.parentElement.open);
    const message = panel.querySelector('#changes-message');
    message.value = 'Keep this commit draft';
    panel.querySelector('[data-change-path="scripts/app.js"]').click();
    await waitFor(() => panel.querySelector('#changes-diff h3'));
    assert.isTrue(panel.querySelector('#changes-diff').open);
    assert.isFalse(panel.querySelector('#changes-diff').matches(':modal'));
    assert.exists(panel.querySelector('.comparison-columns #changes-diff'));
    assert.equal(panel.querySelectorAll('.code-versions > section').length, 2);
    assert.equal(mutations.length, 0);
    const dropdown = panel.querySelector('.comparison-header .changes-editor');
    assert.isNull(panel.querySelector('#changes-diff button'));
    assert.equal(panel.querySelector('.content-comparison').getAttribute('aria-label'), 'Code comparison');
    assert.equal(dropdown.querySelector('summary').getAttribute('aria-disabled'), 'false');
    dropdown.querySelector('summary').click();
    await waitFor(() => dropdown.querySelectorAll('a').length === 3);
    assert.deepEqual(mutations, [['/studio/changes/editors', 'POST', { path: 'scripts/app.js' }]]);
    assert.deepEqual([...dropdown.querySelectorAll('a')].map((link) => link.textContent), ['VS Code', 'Cursor', 'Zed']);
    assert.include(dropdown.textContent, 'Requires the editor installed on this computer');
    assert.equal(dropdown.querySelector('a').getAttribute('href'), 'vscode://file/project/scripts/app.js');
    dropdown.querySelector('a').focus();
    dropdown.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.isFalse(dropdown.open);
    assert.equal(document.activeElement, dropdown.querySelector('summary'));
    assert.isTrue(panel.querySelector('#changes-diff').open);
    assert.equal(message.value, 'Keep this commit draft');
    assert.equal(panel.querySelector('[data-change-path="scripts/app.js"]').getAttribute('aria-current'), 'true');
    assert.isFalse(panel.querySelector('[data-publish="code"]').disabled);
    dropdown.querySelector('summary').dispatchEvent(new window.KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    }));
    await waitFor(() => !panel.querySelector('#changes-diff')?.open);
  });

  it('disables local editors for deleted files and clears a disappeared selection on refresh', async () => {
    state.code.files[0].status = 'deleted';
    await open();
    panel.querySelector('#changes-tab-code').click();
    panel.querySelector('[data-change-path="scripts/app.js"]').click();
    await waitFor(() => panel.querySelector('#changes-diff h3'));
    const dropdown = panel.querySelector('.comparison-header .changes-editor');
    assert.equal(dropdown.querySelector('summary').getAttribute('aria-disabled'), 'true');
    assert.include(dropdown.querySelector('summary').title, 'Deleted');
    dropdown.querySelector('summary').click();
    assert.isFalse(dropdown.open);
    assert.equal(mutations.length, 0);
    panel.querySelector('#changes-diff').close();
    state.code.files = [];
    panel.querySelector('#changes-refresh').click();
    await waitFor(() => !panel.querySelector('[data-change-path="scripts/app.js"]'));
    assert.equal(panel.querySelector('#changes-code .changes-editor > summary').getAttribute('aria-disabled'), 'true');
  });

  it('shows local editor validation failures without changing the comparison or publishing gates', async () => {
    await open();
    panel.querySelector('#changes-tab-code').click();
    panel.querySelector('[data-change-path="scripts/app.js"]').click();
    await waitFor(() => panel.querySelector('#changes-diff h3'));
    studio.mutate = async () => {
      throw new Error('This file is not in the current code change set.');
    };
    const dropdown = panel.querySelector('.comparison-header .changes-editor');
    dropdown.querySelector('summary').click();
    await waitFor(() => dropdown.textContent.includes('not in the current code change set'));
    assert.equal(dropdown.querySelectorAll('a').length, 0);
    assert.isNotNull(panel.querySelector('#changes-diff pre'));
    assert.isFalse(panel.querySelector('[data-publish="code"]').disabled);
    assert.isFalse(panel.querySelector('[data-publish="content"]').disabled);
  });

  it('keeps added, deleted and modified code in split source panes and supports Escape', async () => {
    await open();
    panel.querySelector('#changes-tab-code').click();
    const host = panel;
    for (const [before, after] of [['', 'Added source'], ['Deleted source', ''], ['Old source', 'New source']]) {
      diffResult = {
        path: 'scripts/app.js', baseline: 'Last local commit', before, after,
      };
      panel.querySelector('[data-change-path="scripts/app.js"]').click();
      // eslint-disable-next-line no-await-in-loop
      await waitFor(() => host.querySelector('.code-versions pre')?.textContent === (before || '(File not present)'));
      const versions = panel.querySelectorAll('.code-versions pre');
      assert.equal(versions[1].textContent, after || '(File not present)');
      assert.isFalse(panel.querySelector('#changes-diff').matches(':modal'));
    }
    panel.querySelector('.code-versions pre').dispatchEvent(new window.KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    }));
    await waitFor(() => panel.querySelector('#changes-diff')?.hidden !== false);
    assert.include(panel.querySelector('.content-comparison').textContent, 'Select a code file');
  });

  it('uses a dedicated Changes workspace and restores the mounted authoring pane on exit', async () => {
    const workspace = document.createElement('main');
    workspace.className = 'workspace';
    const editor = document.createElement('iframe');
    editor.title = 'Preserved authoring draft';
    workspace.append(editor);
    panel.replaceWith(workspace);
    workspace.append(panel);
    try {
      await open();
      assert.isTrue(workspace.classList.contains('reviewing-changes'));
      assert.include(panel.querySelector('.content-comparison').textContent, 'Select a changed file');
      events.get('tab')('pages');
      assert.isFalse(workspace.classList.contains('reviewing-changes'));
      assert.isTrue(panel.querySelector('.content-comparison').hidden);
      assert.equal(workspace.firstElementChild, editor);
    } finally {
      workspace.replaceWith(panel);
    }
  });

  it('switches independent tabs with the keyboard and keeps the commit message in Code', async () => {
    await open();
    const content = panel.querySelector('#changes-tab-content');
    const code = panel.querySelector('#changes-tab-code');
    assert.equal(content.getAttribute('aria-selected'), 'true');
    assert.isFalse(panel.querySelector('#changes-content').hidden);
    assert.isTrue(panel.querySelector('#changes-code').hidden);
    assert.isNotNull(panel.querySelector('#changes-code #changes-message'));
    content.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.equal(document.activeElement, code);
    assert.equal(code.getAttribute('aria-selected'), 'true');
    assert.equal(content.tabIndex, -1);
    assert.isTrue(panel.querySelector('#changes-content').hidden);
    assert.isFalse(panel.querySelector('#changes-code').hidden);
    code.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    assert.equal(document.activeElement, content);
    assert.equal(mutations.length, 0);
  });

  it('keeps committed files visible and retryable after a failed push without committing again', async () => {
    await open();
    panel.querySelector('#changes-tab-code').click();
    accepted = true;
    let attempts = 0;
    studio.mutate = async (url, method, body) => {
      mutations.push([url, method, body]);
      attempts += 1;
      state.code.files = [];
      state.code.pendingFiles = [{ path: 'scripts/app.js', status: 'modified' }];
      state.code.ahead = 1;
      state.code.revision = 'retained-commit';
      if (attempts === 1) {
        throw Error('GitHub rejected the push. Local commit retained.');
      }
      state.code.pendingFiles = [];
      state.code.ahead = 0;
      state.code.canPublish = false;
      return { message: 'Code pushed.' };
    };
    panel.querySelector('[data-publish="code"]').click();
    await waitFor(() => panel.querySelector('[data-publish="code"]')?.textContent === 'Push code commits');
    assert.equal(panel.querySelector('#changes-tab-code .badge').textContent, '1');
    assert.include(panel.querySelector('#changes-code').textContent, 'awaiting push');
    assert.exists(panel.querySelector('[data-change-path="scripts/app.js"]'));
    assert.isFalse(panel.querySelector('[data-publish="code"]').disabled);
    panel.querySelector('[data-change-path="scripts/app.js"]').click();
    await waitFor(() => panel.querySelector('#changes-diff h3'));
    assert.include(requests.at(-1), 'target=code&path=scripts%2Fapp.js');
    panel.querySelector('#changes-diff').close();
    panel.querySelector('[data-publish="code"]').click();
    await waitFor(() => panel.querySelector('[data-publish="code"]').disabled);
    assert.equal(mutations[1][2].revision, 'retained-commit');
    await waitFor(() => panel.querySelector('#changes-tab-code .badge').textContent === '0');
    assert.isNull(panel.querySelector('[data-change-path="scripts/app.js"]'));
  });

  it('lists files only once when both committed and modified after a failed push', async () => {
    state.code.pendingFiles = [
      { path: 'scripts/app.js', status: 'added' },
      { path: 'scripts/deleted.js', status: 'deleted' },
    ];
    state.code.ahead = 1;
    await open();
    panel.querySelector('#changes-tab-code').click();
    assert.equal(panel.querySelector('#changes-tab-code .badge').textContent, '2');
    assert.equal(panel.querySelectorAll('[data-change-path="scripts/app.js"]').length, 1);
    assert.equal(panel.querySelector('[data-change-path="scripts/app.js"] .badge').textContent, 'M');
    assert.equal(panel.querySelector('[data-publish="code"]').textContent, 'Commit & push code');
  });

  it('groups files into nested folders and preserves collapsed state, tab and commit draft', async () => {
    state.code.files.push(
      { path: 'blocks/cards/cards.js', status: 'added' },
      { path: 'blocks/cards/cards.css', status: 'modified' },
      { path: 'blocks/hero/hero.js', status: 'deleted' },
    );
    await open();
    panel.querySelector('#changes-tab-code').click();
    const folder = panel.querySelector('[data-change-folder="code:blocks/cards/"]');
    assert.equal(folder.querySelector('summary > span').textContent, 'cards');
    assert.equal(folder.querySelector('summary .badge').textContent, '2');
    assert.deepEqual([...folder.querySelectorAll('.change-file-name')].map((name) => name.textContent), [
      'cards.css', 'cards.js',
    ]);
    assert.equal(panel.querySelector('#changes-tab-code .badge').textContent, '4');
    panel.querySelector('button[title="blocks/cards/cards.js"]').click();
    await waitFor(() => requests.some((url) => url.endsWith('target=code&path=blocks%2Fcards%2Fcards.js')));
    panel.querySelector('dialog').close();
    folder.open = false;
    panel.querySelector('#changes-message').value = 'Keep this commit draft';
    panel.querySelector('#changes-refresh').click();
    await waitFor(() => panel.querySelector('[data-change-folder="code:blocks/cards/"]') !== folder);
    assert.isFalse(panel.querySelector('[data-change-folder="code:blocks/cards/"]').open);
    assert.isFalse(panel.querySelector('#changes-code').hidden);
    assert.equal(panel.querySelector('#changes-message').value, 'Keep this commit draft');
    assert.exists(panel.querySelector('[data-change-path="blocks/cards/cards.js"][aria-current]'));
    assert.isNull(folder.getAttribute('role'));
  });

  it('aligns folder and file icons with compact rows and one indentation step', async () => {
    state.code.files.push({ path: 'blocks/cards.js', status: 'added' });
    Object.assign(state.content, {
      mode: 'http',
      canReview: true,
      reviewed: [],
      files: [{ path: 'blocks/index.html', status: 'modified' }],
    });
    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('../src/studio.css', import.meta.url).href;
    await new Promise((resolve) => {
      stylesheet.onload = resolve;
      panel.append(stylesheet);
    });
    panel.style.width = '280px';
    await open();
    const contentFolder = panel.querySelector('#changes-content summary');
    const contentFile = panel.querySelector('#changes-content .change-file');
    assert.equal(contentFolder.getBoundingClientRect().height, 36);
    assert.equal(contentFile.getBoundingClientRect().height, 36);
    assert.equal(contentFile.getBoundingClientRect().left
      - contentFolder.getBoundingClientRect().left, 16);
    assert.equal(contentFile.querySelector('button > svg').getBoundingClientRect().left
      - contentFolder.querySelector('svg:not(.tree-chevron)').getBoundingClientRect().left, 16);
    panel.querySelector('#changes-tab-code').click();
    const codeFolder = panel.querySelector('#changes-code .change-folder summary');
    const codeFile = panel.querySelector('[data-change-path="blocks/cards.js"]').parentElement;
    assert.equal(codeFile.getBoundingClientRect().height, 36);
    assert.equal(codeFile.querySelector('button > svg').getBoundingClientRect().left
      - codeFolder.querySelector('svg:not(.tree-chevron)').getBoundingClientRect().left, 16);
  });

  it('starts and cancels Adobe sign-in without connecting or uploading content', async () => {
    state.authentication = { state: 'idle', authenticated: false };
    studio.mutate = async (...args) => {
      mutations.push(args);
      state.authentication = {
        state: args[0].endsWith('/cancel') ? 'idle' : 'waiting',
        authenticated: false,
        message: 'No content uploaded.',
        loginUrl: 'https://ims-na1.adobelogin.com/ims/authorize/v2',
      };
      return state.authentication;
    };
    await open();
    assert.equal(mutations.length, 0);
    panel.querySelector('[data-da-auth="signin"]').click();
    await waitFor(() => panel.querySelector('[data-da-auth="cancel"]'));
    assert.isTrue(panel.querySelector('[data-publish="content"]').disabled);
    panel.querySelector('[data-da-auth="cancel"]').click();
    await waitFor(() => panel.querySelector('[data-da-auth="signin"]'));
    assert.deepEqual(mutations.map(([url]) => url), [
      '/studio/changes/content/auth', '/studio/changes/content/auth/cancel',
    ]);
    assert.deepEqual(mutations[0][2], { openBrowser: false, page: '/' });
    assert.isTrue(authPopup.closed);
  });

  it('signs out only after confirmation and then offers an explicit new Adobe login', async () => {
    state.authentication = { state: 'idle', authenticated: true, method: 'cached' };
    studio.mutate = async (...args) => {
      mutations.push(args);
      state.authentication = args[0].endsWith('/signout')
        ? { state: 'signed-out', authenticated: false, message: 'Signed out of Studio.' }
        : { state: 'waiting', authenticated: false, loginUrl: 'https://ims-na1.adobelogin.com/ims/authorize/v2?prompt=login' };
      return state.authentication;
    };
    await open();
    panel.querySelector('[data-da-auth="signout"]').click();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    assert.equal(mutations.length, 0);
    accepted = true;
    panel.querySelector('[data-da-auth="signout"]').click();
    await waitFor(() => panel.textContent.includes('Signed out of Studio.'));
    assert.deepEqual(mutations, [[
      '/studio/changes/content/auth/signout', 'POST', { confirm: true },
    ]]);
    assert.isNull(panel.querySelector('[data-da-auth="signout"]'));
    assert.isTrue(panel.querySelector('.changes-account').open);
    panel.querySelector('[data-da-auth="signin"]').click();
    await waitFor(() => panel.querySelector('[data-da-auth="cancel"]'));
    assert.equal(mutations[1][0], '/studio/changes/content/auth');
    assert.deepEqual(mutations[1][2], { openBrowser: false, page: '/' });
    panel.querySelector('[data-da-auth="cancel"]').click();
  });

  it('keeps API-token authentication noninteractive and available without browser sign-in', async () => {
    state.authentication = { state: 'idle', authenticated: true, method: 'api-token' };
    await open();
    assert.isTrue(panel.querySelector('[data-da-auth="signin"]').disabled);
    assert.isNull(panel.querySelector('[data-da-auth="signout"]'));
    assert.include(panel.textContent, 'AEM_DA_TOKEN');
    assert.isFalse(panel.querySelector('[data-publish="content"]').disabled);
    assert.equal(mutations.length, 0);
  });

  it('falls back to the server browser flow when the popup is blocked', async () => {
    window.open = () => null;
    state.authentication = { state: 'idle', authenticated: false };
    studio.mutate = async (...args) => {
      mutations.push(args);
      return state.authentication;
    };
    await open();
    panel.querySelector('[data-da-auth="signin"]').click();
    await waitFor(() => mutations.length === 1);
    assert.deepEqual(mutations[0][2], { openBrowser: true, page: '/' });
  });

  it('updates completed browser sign-in without automatically uploading or connecting', async () => {
    state.authentication = { state: 'waiting', authenticated: false };
    await open();
    assert.isTrue(panel.querySelector('[data-publish="content"]').disabled);
    state.authentication = { state: 'signed-in', authenticated: true, message: 'Signed in with Adobe.' };
    await waitFor(() => panel.querySelector('.changes-auth').textContent.includes('Signed in with Adobe.'));
    assert.isNotNull(panel.querySelector('[data-da-auth="signin"]'));
    assert.equal(mutations.length, 0);
    assert.isFalse(panel.querySelector('[data-publish="content"]').disabled);
  });

  it('keeps failed sign-in recoverable without changing content or the selected tab', async () => {
    studio.mutate = async () => {
      throw Error('Callback port 9898 is unavailable');
    };
    await open();
    panel.querySelector('[data-da-auth="signin"]').click();
    await waitFor(() => messages.length > 0 && !panel.querySelector('[data-da-auth="signin"]').disabled);
    assert.deepEqual(messages[0], ['Callback port 9898 is unavailable', true]);
    assert.equal(panel.querySelector('#changes-tab-content').getAttribute('aria-selected'), 'true');
    assert.equal(mutations.length, 0);
  });

  it('keeps code comparisons as inert text and allows closing failed comparisons', async () => {
    await open();
    panel.querySelectorAll('.change-files button')[1].click();
    const dialog = panel.querySelector('dialog');
    await waitFor(() => dialog.querySelectorAll('pre').length === 2);
    assert.isTrue(dialog.open);
    assert.include(dialog.textContent, '<script>Never execute</script>');
    assert.isNull(dialog.querySelector('script'));
    dialog.dispatchEvent(new window.KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    }));
    await waitFor(() => dialog.hidden);
    studio.request = async () => {
      throw Error('Comparison unavailable');
    };
    panel.querySelector('#changes-code .change-files button').click();
    await waitFor(() => dialog.textContent.includes('Comparison unavailable'));
    dialog.dispatchEvent(new window.KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    }));
    await waitFor(() => dialog.hidden);
  });

  it('renders read-only authoring versions in the right pane without changing the site preview', async () => {
    diffResult.before = '<main><div><h1>Original heading</h1><p>Original copy</p></div></main>';
    diffResult.after = `<main><div><h1>Updated heading</h1>
      <div class="columns"><div><div>Column content</div></div></div>
      <picture><source srcset="javascript:bad"><img src="./media.jpg" onerror="parent.compromised=true"></picture>
      <script>parent.compromised=true</script><iframe src="/danger"></iframe>
      <a href="javascript:bad">Read more</a><p contenteditable="true">Read-only copy</p>
      </div></main>`;
    await open();
    const preview = panel.querySelector('#preview');
    const button = panel.querySelector('#changes-content .change-files button');
    button.focus();
    button.click();
    const comparison = panel.querySelector('.content-comparison');
    await waitFor(() => comparison.querySelectorAll('iframe').length === 2
      && comparison.querySelectorAll('iframe')[1].contentDocument?.querySelector('h1'));
    assert.isFalse(panel.querySelector('dialog').open);
    assert.isTrue(preview.closest('.pane').classList.contains('comparing'));
    const frames = comparison.querySelectorAll('iframe');
    assert.equal(frames[0].contentDocument.querySelector('h1').textContent, 'Original heading');
    assert.equal(frames[1].contentDocument.querySelector('h1').textContent, 'Updated heading');
    const after = frames[1].contentDocument;
    await waitFor(() => after.styleSheets.length > 0);
    assert.equal(after.styleSheets[0].href, new URL('../src/studio.css', import.meta.url).href);
    assert.isFalse(after.body.isContentEditable);
    assert.isNotNull(after.querySelector('.authoring .columns'));
    assert.isNull(after.querySelector('script, iframe, source, [onerror], [contenteditable], a[href]'));
    assert.equal(after.querySelector('img').src, `${window.location.origin}/media.jpg`);
    assert.equal(frames[1].getAttribute('sandbox'), 'allow-same-origin');
    assert.isUndefined(window.compromised);
    comparison.querySelector('button').click();
    assert.isTrue(comparison.hidden);
    assert.isFalse(preview.closest('.pane').classList.contains('comparing'));
    assert.strictEqual(panel.querySelector('#preview'), preview);
    assert.strictEqual(document.activeElement, button);
    assert.equal(mutations.length, 0);
  });

  it('explains an unreviewed DA version instead of treating it as a deleted page', async () => {
    diffResult.before = '';
    diffResult.beforeState = 'unreviewed';
    diffResult.after = '<main><h1>Saved local content</h1></main>';
    diffResult.afterState = 'present';
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    await waitFor(() => panel.querySelector('.comparison-version'));
    assert.include(panel.querySelector('.comparison-empty').textContent, 'has not been loaded');
    assert.notInclude(panel.querySelector('.comparison-empty').textContent, 'does not exist');
    assert.equal(panel.querySelectorAll('.content-comparison iframe').length, 1);
    assert.include(panel.querySelector('.comparison-summary').textContent, 'Load a DA baseline');
    assert.isTrue(panel.querySelector('.comparison-toolbar button').hidden);
    assert.equal(mutations.length, 0);
  });

  it('highlights authored edits, additions and removals without marking unchanged content', async () => {
    diffResult.before = '<main><div><h1>Old title</h1><p>Anchor one</p><p>Removed paragraph</p><p>Anchor two</p></div></main>';
    diffResult.after = '<main><div><h1>New title</h1><p>Anchor one</p><p>Anchor two</p><p>Added paragraph</p></div></main>';
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    const comparison = panel.querySelector('.content-comparison');
    await waitFor(() => comparison.querySelectorAll('iframe')[1]?.contentDocument?.querySelector('[data-comparison-change]'));
    const [before, after] = [...comparison.querySelectorAll('iframe')].map((frame) => frame.contentDocument);
    assert.equal(before.querySelector('h1 [data-comparison-change="removed"]').textContent, 'Old');
    assert.equal(after.querySelector('h1 [data-comparison-change="added"]').textContent, 'New');
    assert.equal(after.querySelector('h1').textContent, 'New title');
    assert.equal(before.querySelectorAll('[data-comparison-id]').length, 2);
    assert.equal(after.querySelectorAll('[data-comparison-id]').length, 2);
    assert.equal(after.querySelector('p').textContent, 'Anchor one');
    assert.isFalse(after.querySelector('p').hasAttribute('data-comparison-change'));
    assert.include(comparison.querySelector('.comparison-summary').textContent, 'Added 1');
    assert.include(comparison.querySelector('.comparison-summary').textContent, 'Removed 1');
    assert.include(comparison.querySelector('.comparison-summary').textContent, 'Updated 1');
    const [previous, next] = comparison.querySelectorAll('.comparison-toolbar button');
    next.click();
    assert.equal(before.querySelector('[data-comparison-active]').textContent, 'Removed paragraph');
    assert.isNull(after.querySelector('[data-comparison-active]'));
    assert.equal(comparison.querySelector('.comparison-position').textContent, '2 of 3');
    next.click();
    assert.equal(after.querySelector('[data-comparison-active]').textContent, 'Added paragraph');
    previous.click();
    assert.equal(before.querySelector('[data-comparison-active]').textContent, 'Removed paragraph');
    assert.equal(mutations.length, 0);
  });

  it('shows only an inserted word against the import snapshot and keeps full DA comparison explicit', async () => {
    const heading = 'Congrats, you are ready to go!';
    const context = '<p>Unchanged context</p>'.repeat(30);
    diffResult.before = `<main><div>${context}<h1>${heading}</h1><p>DA representation</p><p><br></p></div></main>`;
    diffResult.localBefore = `<main><div>${context}<h1>${heading}</h1><p>Imported representation</p></div></main>`;
    diffResult.localBaseline = 'Originally imported version';
    diffResult.after = diffResult.localBefore.replace('go!', 'go neeraj!');
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    await waitFor(() => panel.querySelectorAll('.content-comparison iframe')[1]?.contentDocument?.querySelector('[data-comparison-change]'));
    let frames = panel.querySelectorAll('.content-comparison iframe');
    assert.equal(panel.querySelector('.comparison-summary').textContent, 'Added 1');
    assert.isNull(frames[0].contentDocument.querySelector('[data-comparison-change]'));
    assert.equal(frames[1].contentDocument.querySelector('[data-comparison-change]').textContent.trim(), 'neeraj');
    assert.equal(frames[1].contentDocument.querySelectorAll('[data-comparison-change]').length, 1);
    assert.equal(frames[0].contentDocument.querySelector('h1').textContent, heading);
    await waitFor(() => [...frames].every((frame) => frame.contentWindow.scrollY > 0));
    const baseline = panel.querySelector('[aria-label="Comparison baseline"]');
    assert.equal(baseline.value, 'local');
    baseline.value = 'da';
    baseline.dispatchEvent(new Event('change'));
    await waitFor(() => panel.querySelector('.comparison-scope').textContent.includes('Full DA'));
    frames = panel.querySelectorAll('.content-comparison iframe');
    await waitFor(() => frames[0]?.contentDocument?.querySelector('p'));
    assert.include(frames[0].contentDocument.body.textContent, 'DA representation');
    assert.include(panel.querySelector('.comparison-summary').textContent, 'Updated 1');
  });

  it('compares link destinations, formatting and image alternatives as authored changes', async () => {
    diffResult.before = '<main><div><p><a href="/old">Same label</a></p><p><strong>Text</strong></p><img src="/media.jpg" alt="Old description"></div></main>';
    diffResult.after = '<main><div><p><a href="/new">Same label</a></p><p><em>Text</em></p><img src="/media.jpg" alt="New description"></div></main>';
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    await waitFor(() => panel.querySelectorAll('.content-comparison iframe')[1]?.contentDocument?.querySelector('a'));
    const after = panel.querySelectorAll('.content-comparison iframe')[1].contentDocument;
    assert.equal(after.querySelector('a').dataset.comparisonChange, 'added');
    assert.include(after.querySelector('a').title, '/new');
    assert.isFalse(after.querySelector('a').hasAttribute('href'));
    assert.equal(after.querySelector('em').dataset.comparisonChange, 'added');
    assert.equal(after.querySelector('img').dataset.comparisonChange, 'added');
    assert.include(panel.querySelector('.comparison-summary').textContent, 'Updated 3');
  });

  it('confirms a full-file local revert, guards drafts, and refreshes the open document', async () => {
    Object.assign(diffResult, {
      localBefore: '<html><head><title>Preserved metadata</title></head><body><main>Original</main></body></html>',
      localBaseline: 'Originally imported version',
      after: '<body><main>Edited</main></body>',
      afterRevision: 'reviewed-saved-revision',
      afterState: 'present',
    });
    const reopened = [];
    studio.open = async (...args) => {
      reopened.push(args);
      return true;
    };
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    const revert = panel.querySelector('.comparison-restore');
    await waitFor(() => !revert.disabled);
    revert.click();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    assert.equal(mutations.length, 0);
    studio.dirty = true;
    events.get('dirty')();
    assert.isTrue(revert.disabled);
    studio.dirty = false;
    events.get('dirty')();
    accepted = true;
    revert.click();
    await waitFor(() => messages.some(([text]) => text.includes('Reverted index.html locally')));
    assert.deepEqual(mutations, [[
      '/studio/page?path=%2F', 'PUT',
      { html: diffResult.localBefore, revision: 'reviewed-saved-revision' },
    ]]);
    assert.deepEqual(reopened, [['/', { force: true }]]);
    assert.isFalse(studio.busy);
  });

  it('keeps the comparison intact when a revert detects an external change', async () => {
    Object.assign(diffResult, {
      localBefore: '<main>Original</main>',
      after: '<main>Saved edit</main>',
      afterRevision: 'old-revision',
    });
    studio.mutate = async () => {
      throw Object.assign(new Error('File changed outside Studio'), { status: 409 });
    };
    accepted = true;
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    const revert = panel.querySelector('.comparison-restore');
    await waitFor(() => !revert.disabled);
    revert.click();
    await waitFor(() => messages.some(([text, error]) => error && text.includes('File changed')));
    assert.isFalse(panel.querySelector('.content-comparison').hidden);
    assert.equal(panel.querySelectorAll('.content-comparison iframe').length, 2);
    assert.isFalse(revert.disabled);
    assert.isFalse(studio.busy);
    assert.equal(mutations.length, 0);
  });

  it('opens the selected file for editing without reloading an existing draft', async () => {
    let opens = 0;
    studio.open = async () => {
      opens += 1;
      return true;
    };
    studio.dirty = true;
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    await waitFor(() => panel.querySelector('.content-comparison[aria-busy="false"]'));
    panel.querySelector('.comparison-edit').click();
    assert.equal(opens, 0);
    assert.isTrue(panel.querySelector('.content-comparison').hidden);
    assert.isTrue(studio.dirty);
  });

  it('ignores HTML serialization differences and explains when body content is unchanged', async () => {
    diffResult.before = '<html><head><title>Old metadata</title></head><body><main><div>\n<h1 class="title" title="Heading">Same title</h1><p>Same   words</p></div></main></body></html>';
    diffResult.after = '<html><head><title>New metadata</title></head><body><main><div><h1 title="Heading" class="title">Same title</h1>\n<p>Same words</p></div></main></body></html>';
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    await waitFor(() => panel.querySelectorAll('.content-comparison iframe')[1]?.contentDocument?.querySelector('h1'));
    assert.include(panel.querySelector('.comparison-summary').textContent, 'No visible body changes');
    assert.include(panel.querySelector('.comparison-summary').textContent, 'metadata');
    for (const frame of panel.querySelectorAll('.content-comparison iframe')) {
      assert.isNull(frame.contentDocument.querySelector('[data-comparison-change]'));
    }
  });

  it('aligns an inserted paragraph in a large document without marking the unchanged tail', async () => {
    const paragraphs = Array.from({ length: 220 }, (_, index) => `<p>Paragraph ${index}</p>`);
    diffResult.before = `<main><div>${paragraphs.join('')}</div></main>`;
    paragraphs.splice(110, 0, '<p>Inserted paragraph</p>');
    diffResult.after = `<main><div>${paragraphs.join('')}</div></main>`;
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    await waitFor(() => panel.querySelectorAll('.content-comparison iframe')[1]?.contentDocument?.querySelectorAll('p').length === 221);
    const [before, after] = [...panel.querySelectorAll('.content-comparison iframe')].map((frame) => frame.contentDocument);
    assert.isNull(before.querySelector('[data-comparison-change]'));
    assert.equal(after.querySelectorAll('[data-comparison-change]').length, 1);
    assert.equal(after.querySelector('[data-comparison-change]').textContent, 'Inserted paragraph');
    assert.include(panel.querySelector('.comparison-summary').textContent, 'Added 1');
  });

  it('retains authored navigation fragments and significant whitespace in code blocks', async () => {
    diffResult.before = '<header><nav><p>Old navigation</p></nav></header><pre>one  two</pre>';
    diffResult.after = '<header><nav><p>New navigation</p></nav></header><pre>one two</pre>';
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    await waitFor(() => panel.querySelectorAll('.content-comparison iframe')[1]?.contentDocument?.querySelector('nav'));
    const after = panel.querySelectorAll('.content-comparison iframe')[1].contentDocument;
    assert.equal(after.querySelector('nav').textContent, 'New navigation');
    assert.isNotNull(after.querySelector('nav [data-comparison-change]'));
    assert.isNotNull(after.querySelector('pre [data-comparison-change]'));
    assert.include(panel.querySelector('.comparison-summary').textContent, 'Updated 2');
  });

  it('distinguishes new and deleted pages from an unloaded DA baseline', async () => {
    diffResult.before = '';
    diffResult.beforeState = 'missing';
    diffResult.after = '<main><div><h1>New page</h1></div></main>';
    diffResult.afterState = 'present';
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    await waitFor(() => panel.querySelector('.content-comparison iframe')?.contentDocument?.querySelector('[data-comparison-change]'));
    assert.include(panel.querySelector('.comparison-summary').textContent, 'Added 1');
    diffResult.before = diffResult.after;
    diffResult.beforeState = 'present';
    diffResult.after = '';
    diffResult.afterState = 'missing';
    panel.querySelector('#changes-content .change-files button').click();
    await waitFor(() => panel.querySelector('.content-comparison iframe')?.contentDocument?.querySelector('[data-comparison-change="removed"]'));
    assert.include(panel.querySelector('.comparison-summary').textContent, 'Removed 1');
    assert.include(panel.querySelector('.comparison-columns').textContent, 'deleted locally');
  });

  it('loads the DA baseline only through an explicit review and warns about unsaved edits', async () => {
    Object.assign(state.content, {
      mode: 'http', canReview: true, canPublish: false, reviewed: [],
    });
    diffResult.before = '';
    diffResult.beforeState = 'unreviewed';
    diffResult.after = '<main><h1>Saved title</h1></main>';
    studio.mutate = async (...args) => {
      mutations.push(args);
      diffResult.before = '<main><h1>DA title</h1></main>';
      diffResult.beforeState = 'present';
      state.content.reviewed = ['index.html'];
      return { message: 'DA source loaded' };
    };
    await open();
    panel.querySelector('#changes-content .change-files button').click();
    await waitFor(() => panel.querySelector('[data-comparison-review]'));
    assert.equal(mutations.length, 0);
    studio.dirty = true;
    events.get('dirty')();
    assert.isTrue(panel.querySelector('[data-comparison-review]').disabled);
    assert.include(panel.querySelector('.comparison-context').textContent, 'Unsaved editor changes are not included');
    studio.dirty = false;
    events.get('change')();
    panel.querySelector('[data-comparison-review]').click();
    await waitFor(() => panel.querySelectorAll('.content-comparison iframe').length === 2);
    assert.deepEqual(mutations, [[
      '/studio/changes/content/review', 'POST',
      { paths: ['index.html'], revision: 'content-review' },
    ]]);
    assert.include(panel.querySelector('.comparison-summary').textContent, 'Updated 1');
  });

  it('does not reopen a closed comparison when its request returns late', async () => {
    await open();
    let resolve;
    studio.request = () => new Promise((done) => {
      resolve = done;
    });
    panel.querySelector('#changes-content .change-files button').click();
    const comparison = panel.querySelector('.content-comparison');
    assert.isFalse(comparison.hidden);
    comparison.querySelector('button').click();
    resolve(diffResult);
    await new Promise((done) => {
      setTimeout(done, 20);
    });
    assert.isTrue(comparison.hidden);
    assert.equal(comparison.querySelectorAll('iframe').length, 0);
  });

  it('keeps failed content comparisons in the right pane and offers an explicit retry', async () => {
    await open();
    studio.request = async () => {
      throw Error('Comparison unavailable');
    };
    panel.querySelector('#changes-content .change-files button').click();
    const comparison = panel.querySelector('.content-comparison');
    await waitFor(() => comparison.textContent.includes('Comparison unavailable'));
    assert.isFalse(panel.querySelector('dialog').open);
    studio.request = async () => diffResult;
    comparison.querySelector('.comparison-columns button').click();
    await waitFor(() => comparison.querySelector('iframe'));
    assert.isFalse(comparison.hidden);
  });

  it('never sends a mutation when publishing is cancelled', async () => {
    await open();
    panel.querySelector('[data-publish="code"]').click();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    assert.equal(mutations.length, 0);
  });

  it('requires a message and sends only the reviewed revision to the explicit code endpoint', async () => {
    await open();
    accepted = true;
    const input = panel.querySelector('#changes-message');
    input.value = '';
    panel.querySelector('[data-publish="code"]').click();
    assert.equal(mutations.length, 0);
    input.value = 'Update styles';
    panel.querySelector('[data-publish="code"]').click();
    await waitFor(() => mutations.length === 1);
    assert.deepEqual(mutations[0], [
      '/studio/changes/publish/code', 'POST',
      { revision: 'code-review', message: 'Update styles' },
    ]);
  });

  it('blocks content upload while dirty, including edits made during confirmation', async () => {
    await open();
    accepted = true;
    studio.dirty = true;
    events.get('dirty')();
    assert.isTrue(panel.querySelector('[data-publish="content"]').disabled);
    assert.isFalse(panel.querySelector('[data-publish="code"]').disabled);
    assert.isFalse(panel.querySelector('#changes-draft').hidden);
    studio.dirty = false;
    events.get('change')();
    studio.confirm = async () => {
      studio.dirty = true;
      return true;
    };
    panel.querySelector('[data-publish="content"]').click();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    assert.equal(mutations.length, 0);
  });

  it('keeps plain HTTP imports local without suggesting a DA clone', async () => {
    state.content = {
      files: [{ path: 'index.html', status: 'local' }],
      canPublish: false,
      reason: 'Local HTML documents. DA publishing is not connected.',
    };
    await open();
    assert.isTrue(panel.querySelector('[data-publish="content"]').disabled);
    assert.include(panel.textContent, 'Local');
    assert.notInclude(panel.textContent, 'content clone');
  });

  it('reports upload failures and refreshes without retrying a remote write', async () => {
    await open();
    accepted = true;
    studio.mutate = async (...args) => {
      mutations.push(args);
      throw Error('Files changed; review again');
    };
    panel.querySelector('[data-publish="content"]').click();
    await waitFor(() => messages.length > 0 && requests.length === 2);
    assert.deepEqual(messages[0], ['Files changed; review again', true]);
    assert.equal(mutations.length, 1);
    assert.isFalse(panel.querySelector('#changes-refresh').disabled);
  });

  it('connects DA separately and publishes only the selected remote-reviewed files', async () => {
    let previewRefreshes = 0;
    studio.refreshPreview = () => {
      previewRefreshes += 1;
    };
    Object.assign(state.content, {
      mode: 'http', canConnect: true, canPublish: false, reviewed: [],
    });

    studio.project = { daUrl: 'https://da.live/#/org/site' };
    const { mutate } = studio;
    studio.mutate = async (...args) => {
      const result = await mutate(...args);
      if (args[0].endsWith('/connect')) {
        Object.assign(state.content, { canConnect: false, canReview: true });
      } else if (args[0].endsWith('/review')) {
        Object.assign(state.content, { canPublish: true, reviewed: args[2].paths });
      }
      return result;
    };
    await open();
    accepted = true;
    assert.equal(panel.querySelector('[aria-label="DA organization/site"]').value, 'org/site');
    panel.querySelector('[data-da-action="connect"]').click();
    await waitFor(() => panel.querySelector('[data-da-file]'));
    assert.deepEqual(mutations[0], [
      '/studio/changes/content/connect', 'POST', { org: 'org', site: 'site' },
    ]);
    assert.isTrue(panel.querySelector('[data-publish="content"]').disabled);
    panel.querySelector('[data-da-file]').click();
    panel.querySelector('[data-da-action="review"]').click();
    await waitFor(() => !panel.querySelector('[data-publish="content"]').disabled);
    assert.deepEqual(mutations[1], [
      '/studio/changes/content/review', 'POST',
      { paths: ['index.html'], revision: 'content-review' },
    ]);
    assert.equal(previewRefreshes, 0);
    panel.querySelector('[data-da-file]').click();
    assert.isTrue(panel.querySelector('[data-publish="content"]').disabled);
    panel.querySelector('[data-da-file]').click();
    panel.querySelector('[data-publish="content"]').click();
    await waitFor(() => previewRefreshes === 1);
    assert.equal(mutations.length, 4);
    assert.deepEqual(mutations[2], [
      '/studio/changes/content/review', 'POST',
      { paths: ['index.html'], revision: 'content-review' },
    ]);
    assert.deepEqual(mutations[3], [
      '/studio/changes/publish/content', 'POST',
      { revision: 'content-review', message: 'Update code', paths: ['index.html'] },
    ]);
  });

  it('fetches fresh DA source on push and leaves the selection unpushed when conflict review is cancelled', async () => {
    Object.assign(state.content, {
      mode: 'http', canReview: true, reviewed: ['index.html'],
    });
    diffResult = {
      path: 'index.html',
      before: '<p>Latest DA</p>',
      after: '<p>Local</p>',
      afterRevision: 'local-hash',
      resolution: {
        remoteHash: 'new-remote-hash',
        regions: [{ local: '<p>Local</p>', remote: '<p>Latest DA</p>' }],
      },
    };
    studio.mutate = async (...args) => {
      mutations.push(args);
      state.content.canPublish = false;
      state.content.conflicts = ['index.html'];
      return { conflicts: ['index.html'], message: 'DA changed' };
    };
    accepted = true;
    await open();
    panel.querySelector('[data-publish="content"]').click();
    await waitFor(() => document.querySelector('.da-conflict[open]'));
    document.querySelector('.da-conflict [data-action="cancel"]').click();
    await waitFor(() => panel.querySelector('[data-da-action="review"]').textContent === 'Resolve DA changes');
    assert.equal(mutations.length, 1);
    assert.equal(mutations[0][0], '/studio/changes/content/review');
    assert.isTrue(panel.querySelector('[data-publish="content"]').disabled);
    assert.include(panel.querySelector('[data-review-status]').textContent, 'resolve before pushing');
  });

  it('preserves pending selections across refresh and prunes files that disappear', async () => {
    Object.assign(state.content, {
      mode: 'http',
      canReview: true,
      reviewed: ['index.html'],
      files: [{ path: 'index.html', status: 'modified' }, { path: 'nav.html', status: 'local' }],
    });
    await open();
    panel.querySelector('[data-da-file="nav.html"]').click();
    assert.include(panel.querySelector('[data-review-status]').textContent, '2 files selected');
    assert.isTrue(panel.querySelector('[data-publish="content"]').disabled);
    panel.querySelector('#changes-refresh').click();
    await waitFor(() => requests.filter((url) => url === '/studio/changes').length === 2
      && panel.querySelector('#changes-list').getAttribute('aria-busy') === 'false');
    assert.isTrue(panel.querySelector('[data-da-file="index.html"]').checked);
    assert.isTrue(panel.querySelector('[data-da-file="nav.html"]').checked);
    state.content.files.shift();
    state.content.reviewed = [];
    state.content.canPublish = false;
    panel.querySelector('#changes-refresh').click();
    await waitFor(() => !panel.querySelector('[data-da-file="index.html"]'));
    assert.isTrue(panel.querySelector('[data-da-file="nav.html"]').checked);
    panel.querySelector('[data-da-file="nav.html"]').click();
    events.get('saved')();
    await waitFor(() => requests.filter((url) => url === '/studio/changes').length === 4
      && panel.querySelector('#changes-list').getAttribute('aria-busy') === 'false');
    assert.isFalse(panel.querySelector('[data-da-file="nav.html"]').checked);
    assert.include(panel.querySelector('[data-review-status]').textContent, 'Select files');
  });

  it('opens the right-pane diff when a checkbox is checked and restores an already-selected comparison', async () => {
    const switcher = document.createElement('div');
    switcher.className = 'view-switch';
    const preview = document.createElement('button');
    preview.dataset.view = 'preview';
    switcher.append(preview);
    panel.append(switcher);
    let previewSelections = 0;
    preview.addEventListener('click', () => {
      previewSelections += 1;
    });
    Object.assign(state.content, {
      mode: 'http',
      canReview: true,
      reviewed: ['index.html'],
      files: [{ path: 'index.html', status: 'modified' }, { path: 'nav.html', status: 'modified' }],
    });
    await open();
    await waitFor(() => panel.querySelector('.content-comparison[aria-busy="false"]'));
    assert.equal(previewSelections, 1);
    events.get('saved')();
    await waitFor(() => panel.querySelector('#changes-list').getAttribute('aria-busy') === 'false');
    assert.equal(previewSelections, 1);
    events.get('tab')('changes');
    await waitFor(() => previewSelections === 2);
    assert.include(panel.querySelector('.comparison-context').textContent, 'index.html');
    panel.querySelector('[data-da-file="nav.html"]').click();
    await waitFor(() => panel.querySelector('.comparison-context').textContent.includes('nav.html'));
    assert.isTrue(panel.querySelector('#preview').closest('.pane').classList.contains('comparing'));
    panel.querySelector('[data-da-file="nav.html"]').click();
    await waitFor(() => panel.querySelector('.comparison-context').textContent.includes('index.html'));
    panel.querySelector('[data-da-file="index.html"]').click();
    assert.include(panel.querySelector('.content-comparison').textContent, 'Select a changed file');
    assert.equal(mutations.length, 0);
  });

  it('tracks the compared row independently from publication selection across refresh and tabs', async () => {
    Object.assign(state.content, {
      mode: 'http',
      canReview: true,
      reviewed: ['index.html'],
      files: [{ path: 'index.html', status: 'modified' }, { path: 'nav.html', status: 'modified' }],
    });
    const current = () => [...panel.querySelectorAll('#changes-content [data-change-path][aria-current]')]
      .map((button) => button.dataset.changePath);
    const refresh = async () => {
      const previous = panel.querySelector('#changes-content');
      panel.querySelector('#changes-refresh').click();
      await waitFor(() => panel.querySelector('#changes-content') !== previous);
    };
    await open();
    assert.deepEqual(current(), ['index.html']);
    panel.querySelector('[data-change-path="nav.html"]').click();
    assert.deepEqual(current(), ['nav.html']);
    assert.isFalse(panel.querySelector('[data-da-file="nav.html"]').checked);
    panel.querySelector('[data-da-file="nav.html"]').click();
    assert.isTrue(panel.querySelector('[data-da-file="index.html"]').checked);
    assert.deepEqual(current(), ['nav.html']);
    await refresh();
    assert.deepEqual(current(), ['nav.html']);
    panel.querySelector('#changes-tab-code').click();
    panel.querySelector('#changes-tab-content').click();
    assert.deepEqual(current(), ['nav.html']);
    assert.include(panel.querySelector('.comparison-context').textContent, 'nav.html');
    panel.querySelector('[data-da-file="nav.html"]').click();
    assert.deepEqual(current(), ['index.html']);
    panel.querySelector('[data-da-file="index.html"]').click();
    assert.deepEqual(current(), []);
    await refresh();
    assert.deepEqual(current(), []);
    panel.querySelector('[data-change-path="nav.html"]').click();
    state.content.files.pop();
    await refresh();
    assert.deepEqual(current(), []);
    assert.include(panel.querySelector('.content-comparison').textContent, 'Select a changed file');
    assert.equal(mutations.length, 0);
  });

  it('shows review progress and locks selection and sign-in until the request settles', async () => {
    Object.assign(state.content, {
      mode: 'http', canReview: true, canPublish: false, reviewed: [],
    });
    await open();
    panel.querySelector('[data-da-file]').click();
    let finish;
    studio.mutate = () => new Promise((resolve) => {
      finish = () => {
        Object.assign(state.content, { canPublish: true, reviewed: ['index.html'] });
        resolve({ message: 'Reviewed' });
      };
    });
    panel.querySelector('[data-da-action="review"]').click();
    await waitFor(() => finish);
    assert.include(panel.querySelector('[data-review-status]').textContent, 'Reviewing');
    assert.isTrue(panel.querySelector('[data-da-action="review"]').disabled);
    assert.isTrue(panel.querySelector('[data-da-file]').disabled);
    assert.isTrue(panel.querySelector('[data-da-auth]').disabled);
    finish();
    await waitFor(() => !panel.querySelector('[data-publish="content"]').disabled);
    assert.include(panel.querySelector('[data-review-status]').textContent, 'reviewed and ready');
    assert.isTrue(panel.querySelector('[data-publish="content"]').classList.contains('primary'));
    assert.isFalse(panel.querySelector('[data-da-action="review"]').classList.contains('primary'));
  });

  it('keeps authenticated account controls compact and preserves explicit disclosure', async () => {
    state.authentication = { authenticated: true, method: 'cached', state: 'idle' };
    await open();
    assert.isFalse(panel.querySelector('.changes-account').open);
    assert.include(panel.querySelector('.changes-account summary').textContent, 'Signed in');
    panel.querySelector('.changes-account summary').click();
    assert.isTrue(panel.querySelector('.changes-account').open);
    panel.querySelector('#changes-refresh').click();
    await waitFor(() => requests.length === 2
      && panel.querySelector('#changes-list').getAttribute('aria-busy') === 'false');
    assert.isTrue(panel.querySelector('.changes-account').open);
    assert.equal(panel.querySelector('[data-da-auth]').textContent, 'Switch Adobe account');
    assert.equal(mutations.length, 0);
  });
});
