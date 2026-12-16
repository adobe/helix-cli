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
/* global KeyboardEvent, PointerEvent */
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';
import {
  addColumn, addRow, blockInfo, columnCount, removeColumn, rowsOf,
  sectionStyle, setSectionStyle, toDiv, toTable,
} from '../src/studio-model.js';

async function waitFor(condition) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('Studio did not reach the expected state.');
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

describe('Studio launcher browser', () => {
  it('offers project setup without mounting an editor', async () => {
    const frame = document.createElement('iframe');
    frame.srcdoc = `<!doctype html><body data-studio-launcher>
      <main id="sites-dashboard"></main><p id="status"></p>
      <script type="module">
        window.fetch = async (url) => ({
          ok: true,
          async json() {
            return url.endsWith('/session') ? { token: 'launcher-token', project: null }
              : { sites: [], defaultDirectory: '/projects' };
          },
        });
        await import(${JSON.stringify(new URL('../src/studio.js', import.meta.url).href)});
      </script>`;
    document.body.append(frame);
    try {
      await waitFor(() => frame.contentDocument?.querySelector('.sites-list .empty'));
      const doc = frame.contentDocument;
      const dashboard = doc.querySelector('main');
      assert.equal(dashboard.querySelector('h1')?.textContent, 'Local sites');
      assert.isNull(doc.querySelector('#document, dialog[open]'));
      const mode = dashboard.querySelector('#sites-mode');
      const directory = dashboard.querySelector('#sites-directory');
      dashboard.querySelector('#sites-add').click();
      assert.equal(mode.value, 'github');
      assert.isFalse(dashboard.querySelector('#sites-github').hidden);
      dashboard.querySelector('#sites-existing').click();
      assert.equal(mode.value, 'existing');
      assert.equal(directory.value, '');
      assert.isFalse(dashboard.querySelector('#sites-form').hidden);
    } finally {
      frame.remove();
    }
  });
});

describe('Local content Studio browser', () => {
  let frame;
  let doc;
  let editor;

  function edit(text) {
    editor.querySelector('p').textContent = text;
    editor.dispatchEvent(new Event('input'));
  }

  async function answerDialog(accept) {
    await waitFor(() => doc.querySelector('dialog[open]'));
    const dialog = doc.querySelector('dialog[open]');
    const closed = new Promise((resolve) => {
      dialog.addEventListener('close', resolve, { once: true });
    });
    dialog.querySelector(accept ? '[value="confirm"]' : '[type="button"]').click();
    await closed;
  }

  async function showPageTree() {
    frame.contentWindow.pages = [
      { path: '/communities/details', title: 'Community details' },
      { path: '/communities/', title: '/communities/' },
      { path: '/communities', title: 'Community landing' },
      { path: '/fragments/tech-talks-summary/topic', title: 'Technical deep dive' },
      { path: '/about', title: 'About the team' },
      { path: '/', title: 'Home' },
    ];
    doc.querySelector('#page-refresh').click();
    await waitFor(() => doc.querySelector('#page-count').textContent === '6'
      && doc.querySelector('#page-list').getAttribute('aria-busy') === 'false');
  }

  function treeKey(item, key) {
    item.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }

  beforeEach(async () => {
    window.localStorage.removeItem('aem-studio-ai-open');
    window.localStorage.removeItem('aem-studio-agent');
    window.localStorage.removeItem('aem-studio-ai-auto');
    window.localStorage.removeItem('aem-studio-draw-theme');
    frame = document.createElement('iframe');
    document.body.append(frame);
    const previewUrl = new URL('./studio-preview.html', import.meta.url).pathname;
    frame.src = `${new URL('./studio-fixture.html', import.meta.url).href}?path=${encodeURIComponent(previewUrl)}`;
    await waitFor(() => frame.contentWindow.ready
      && frame.contentDocument.querySelector('#document').contentDocument?.body?.isContentEditable);
    doc = frame.contentDocument;
    editor = doc.querySelector('#document').contentDocument.body;
  });

  afterEach(() => {
    frame.remove();
  });

  it('keeps experimental developer tools out of the default authoring workspace', () => {
    assert.isNull(doc.querySelector('#tab-developer'));
    assert.isNull(doc.querySelector('#panel-developer'));
    assert.isNull(doc.querySelector('#developer-workspace'));
    assert.isFalse(doc.body.classList.contains('developer-active'));
  });

  it('loads authoring styles inside the script-blocked document in every browser', async () => {
    await waitFor(() => editor.ownerDocument.styleSheets.length > 0);
    assert.equal(
      editor.ownerDocument.styleSheets[0].href,
      new URL('../src/studio.css', import.meta.url).href,
    );
    assert.equal(frame.contentWindow.getComputedStyle(editor).fontSize, '16px');
    assert.include(
      editor.ownerDocument.querySelector('meta[http-equiv="Content-Security-Policy"]').content,
      "script-src 'none'",
    );
  });

  it('ignores a stale authoring load event while the next document is opening', async () => {
    const documentFrame = doc.querySelector('#document');
    const descriptor = Object.getOwnPropertyDescriptor(frame.contentWindow.HTMLIFrameElement.prototype, 'srcdoc');
    let navigate;
    Object.defineProperty(documentFrame, 'srcdoc', {
      configurable: true,
      set(value) { navigate = () => descriptor.set.call(this, value); },
    });
    doc.querySelector('#reload').click();
    await waitFor(() => navigate);
    try {
      documentFrame.dispatchEvent(new Event('load'));
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
      assert.equal(doc.querySelector('#state').textContent, 'Opening…');
    } finally {
      delete documentFrame.srcdoc;
      navigate();
    }
    await waitFor(() => doc.querySelector('#state').textContent === 'Saved locally');
  });

  it('shows real project context and a recoverable empty search with accurate counts', async () => {
    assert.equal(doc.querySelector('#project-name').textContent, 'Craft <studio>');
    assert.isNull(doc.querySelector('#project-name studio'));
    await waitFor(() => doc.querySelector('#page-count').textContent === '1');
    const input = doc.querySelector('#page-search');
    input.value = 'no-such-page';
    input.dispatchEvent(new Event('input'));
    assert.include(doc.querySelector('#page-list').textContent, 'No matching pages');
    assert.equal(doc.querySelector('#page-summary').textContent, '0 of 1 pages');
    doc.querySelector('#page-list .empty button').click();
    assert.equal(input.value, '');
    assert.include(doc.querySelector('#page-list [data-page-path]').title, 'Home');
    assert.equal(doc.querySelector('#page-summary').textContent, '1 local page in content/');
  });

  it('groups pages by real folders and distinguishes a landing page from a directory index', async () => {
    await showPageTree();
    const root = doc.querySelector('#page-list');
    assert.equal(root.getAttribute('role'), 'tree');
    assert.deepEqual(
      [...root.children].map((item) => item.getAttribute('aria-label')),
      ['communities', 'fragments', 'about.html', 'communities.html', 'index.html'],
    );
    const folder = doc.querySelector('[data-folder-path="/communities"]');
    assert.equal(folder.getAttribute('aria-expanded'), 'false');
    assert.equal(folder.querySelector('.page-tree-count').textContent, '2');
    assert.isTrue(folder.querySelector('[role="group"]').hidden);
    folder.firstElementChild.click();
    const opened = doc.querySelector('[data-folder-path="/communities"]');
    assert.equal(opened.getAttribute('aria-expanded'), 'true');
    assert.isFalse(opened.querySelector('[role="group"]').hidden);
    assert.equal(opened.querySelector('[data-page-path="/communities/"]').getAttribute('aria-label'), 'index.html');
    assert.equal(root.querySelector('[data-page-path="/communities"]').getAttribute('aria-level'), '1');
    assert.equal(root.querySelector('[data-page-path="/communities/details"]').getAttribute('aria-level'), '2');
  });

  it('offers icon-only DA links on every page without navigating the local editor', async () => {
    await showPageTree();
    const pages = [...doc.querySelectorAll('#page-list [data-page-path]')];
    assert.isAbove(pages.length, 1);
    const initialPath = doc.querySelector('#page-path').value;
    for (const page of pages) {
      const link = page.querySelector('.page-da-link');
      assert.exists(link);
      assert.equal(link.textContent, '');
      assert.exists(link.querySelector('svg'));
      assert.equal(link.target, '_blank');
      assert.include(link.rel, 'noopener');
      link.addEventListener('click', (event) => event.preventDefault());
      link.click();
    }
    assert.equal(doc.querySelector('#page-path').value, initialPath);
    const home = doc.querySelector('[data-page-path="/"] .page-da-link');
    const directory = doc.querySelector('[data-page-path="/communities/"] .page-da-link');
    assert.equal(home.href, 'https://da.live/edit#/content-org/content-site/index');
    assert.equal(directory.href, 'https://da.live/edit#/content-org/content-site/communities/index');
  });

  it('supports IDE-style roving focus, arrow navigation, Home, End and type-ahead', async () => {
    await showPageTree();
    const initialPath = doc.querySelector('#page-path').value;
    const folder = doc.querySelector('[data-folder-path="/communities"]');
    folder.focus();
    treeKey(folder, 'ArrowRight');
    assert.equal(doc.activeElement.dataset.folderPath, '/communities');
    treeKey(doc.activeElement, 'ArrowRight');
    assert.equal(doc.activeElement.dataset.pagePath, '/communities/details');
    treeKey(doc.activeElement, 'ArrowDown');
    assert.equal(doc.activeElement.dataset.pagePath, '/communities/');
    treeKey(doc.activeElement, 'ArrowLeft');
    assert.equal(doc.activeElement.dataset.folderPath, '/communities');
    treeKey(doc.activeElement, 'ArrowLeft');
    assert.equal(doc.activeElement.getAttribute('aria-expanded'), 'false');
    treeKey(doc.activeElement, 'ArrowDown');
    assert.equal(doc.activeElement.dataset.folderPath, '/fragments');
    treeKey(doc.activeElement, 'End');
    assert.equal(doc.activeElement.dataset.pagePath, '/');
    treeKey(doc.activeElement, 'Home');
    assert.equal(doc.activeElement.dataset.folderPath, '/communities');
    treeKey(doc.activeElement, 'f');
    assert.equal(doc.activeElement.dataset.folderPath, '/fragments');
    assert.equal(doc.querySelectorAll('#page-list [tabindex="0"]').length, 1);
    assert.equal(doc.querySelector('#page-path').value, initialPath);
  });

  it('reveals an opened document in its folders and keeps selection separate from keyboard focus', async () => {
    await showPageTree();
    doc.querySelector('#page-path').value = '/fragments/tech-talks-summary/topic';
    doc.querySelector('#page-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => doc.querySelector('#state').textContent === 'Saved locally'
      && doc.querySelector('[data-page-path="/fragments/tech-talks-summary/topic"]')?.getAttribute('aria-selected') === 'true');
    assert.equal(doc.querySelector('[data-folder-path="/fragments"]').getAttribute('aria-expanded'), 'true');
    assert.equal(doc.querySelector('[data-folder-path="/fragments/tech-talks-summary"]').getAttribute('aria-expanded'), 'true');
    const current = doc.querySelector('[data-page-path="/fragments/tech-talks-summary/topic"]');
    current.focus();
    treeKey(current, 'ArrowLeft');
    assert.equal(doc.activeElement.dataset.folderPath, '/fragments/tech-talks-summary');
    assert.equal(current.getAttribute('aria-selected'), 'true');
    assert.equal(doc.querySelectorAll('#page-list [aria-selected="true"]').length, 1);
    assert.exists(current.querySelector('[aria-label="Delete /fragments/tech-talks-summary/topic"]'));
  });

  it('reveals matching titles with their ancestor folders and restores browsing expansion after search', async () => {
    await showPageTree();
    doc.querySelector('[data-folder-path="/communities"] > .select').click();
    const search = doc.querySelector('#page-search');
    search.focus();
    search.value = 'Technical deep dive';
    search.dispatchEvent(new Event('input'));
    assert.equal(doc.querySelector('#page-summary').textContent, '1 of 6 pages');
    assert.equal(doc.querySelector('[data-folder-path="/fragments"]').getAttribute('aria-expanded'), 'true');
    assert.equal(doc.querySelector('[data-folder-path="/fragments/tech-talks-summary"]').getAttribute('aria-expanded'), 'true');
    assert.include(doc.querySelector('[data-page-path="/fragments/tech-talks-summary/topic"]').title, 'Technical deep dive');
    const branch = doc.querySelector('[data-folder-path="/fragments"]');
    branch.focus();
    treeKey(branch, 'ArrowLeft');
    assert.equal(doc.activeElement.getAttribute('aria-expanded'), 'false');
    search.focus();
    search.value = '';
    search.dispatchEvent(new Event('input'));
    assert.equal(doc.activeElement, search);
    assert.equal(doc.querySelector('[data-folder-path="/communities"]').getAttribute('aria-expanded'), 'true');
    assert.equal(doc.querySelector('[data-folder-path="/fragments"]').getAttribute('aria-expanded'), 'false');
    assert.equal(doc.querySelector('#page-summary').textContent, '6 local pages in content/');
  });

  it('preserves expanded folders and focused rows across background catalog refreshes', async () => {
    await showPageTree();
    const folder = doc.querySelector('[data-folder-path="/communities"]');
    folder.firstElementChild.click();
    treeKey(doc.activeElement, 'ArrowRight');
    assert.equal(doc.activeElement.dataset.pagePath, '/communities/details');
    frame.contentWindow.pages.push({ path: '/communities/new-page', title: 'New content from an agent' });
    doc.querySelector('#page-refresh').click();
    await waitFor(() => doc.querySelector('#page-count').textContent === '7'
      && doc.querySelector('#page-list').getAttribute('aria-busy') === 'false');
    assert.equal(doc.activeElement.dataset.pagePath, '/communities/details');
    assert.equal(doc.querySelector('[data-folder-path="/communities"]').getAttribute('aria-expanded'), 'true');
    assert.equal(doc.querySelector('[data-folder-path="/fragments"]').getAttribute('aria-expanded'), 'false');
    assert.include(doc.querySelector('[data-page-path="/communities/new-page"]').title, 'New content from an agent');
  });

  it('does not discard a draft when navigating to a tree page and cancelling the confirmation', async () => {
    await showPageTree();
    const initialPath = doc.querySelector('#page-path').value;
    edit('Draft stays while browsing folders');
    doc.querySelector('[data-page-path="/about"] > .select').click();
    await answerDialog(false);
    assert.equal(doc.querySelector('#page-path').value, initialPath);
    assert.equal(editor.querySelector('p').textContent, 'Draft stays while browsing folders');
    assert.equal(doc.querySelector('[data-page-path="/about"]').getAttribute('aria-selected'), 'false');
    assert.isFalse(doc.querySelector('#save').disabled);
  });

  it('preserves a draft through an offline save and clears the persistent error on recovery', async () => {
    edit('Draft survives the server going offline');
    frame.contentWindow.offline = true;
    doc.querySelector('#save').click();
    await waitFor(() => !doc.querySelector('#workspace-notice').hidden);
    assert.include(doc.querySelector('#notice-message').textContent, 'Keep this window open');
    assert.equal(editor.querySelector('p').textContent, 'Draft survives the server going offline');
    assert.include(doc.querySelector('#state').textContent, 'Unsaved');
    frame.contentWindow.offline = false;
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#state').textContent === 'Saved locally');
    assert.include(frame.contentWindow.model.html, 'Draft survives the server going offline');
    assert.isTrue(doc.querySelector('#workspace-notice').hidden);
  });

  it('explains unreadable server responses without discarding edited content', async () => {
    edit('Keep this draft too');
    frame.contentWindow.unreadableResponse = true;
    doc.querySelector('#save').click();
    await waitFor(() => !doc.querySelector('#workspace-notice').hidden);
    assert.include(doc.querySelector('#notice-message').textContent, 'unreadable response');
    assert.equal(editor.querySelector('p').textContent, 'Keep this draft too');
    doc.querySelector('#dismiss-notice').click();
    assert.isTrue(doc.querySelector('#workspace-notice').hidden);
    assert.isFalse(doc.querySelector('#save').disabled);
  });

  it('renews an expired Studio session after restart without reloading unsaved content', async () => {
    edit('Save my draft after a server restart');
    frame.contentWindow.requireToken = 'renewed-session';
    frame.contentWindow.sessionToken = 'renewed-session';
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#state').textContent === 'Saved locally');
    assert.include(frame.contentWindow.model.html, 'Save my draft after a server restart');
    assert.equal(frame.contentWindow.savedToken, 'renewed-session');
    assert.equal(frame.contentWindow.sessionRequests, 2);
  });

  it('keeps the newest page catalog when an earlier refresh finishes late', async () => {
    frame.contentWindow.holdNextPageList = true;
    doc.querySelector('#page-refresh').click();
    await waitFor(() => frame.contentWindow.releasePageList);
    frame.contentWindow.pages.push({ path: '/newer-page', title: 'Newest page' });
    edit('Refresh catalog after save');
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('[data-page-path="/newer-page"]'));
    frame.contentWindow.releasePageList();
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    assert.include(doc.querySelector('[data-page-path="/newer-page"]').title, 'Newest page');
    assert.equal(doc.querySelector('#page-count').textContent, '2');
  });

  it('adds a link to the original selection after the in-app dialog returns focus', async () => {
    const range = editor.ownerDocument.createRange();
    range.selectNodeContents(editor.querySelector('p'));
    const selection = editor.ownerDocument.defaultView.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    doc.querySelector('[data-command="createLink"]').click();
    await waitFor(() => doc.querySelector('dialog').open);
    assert.equal(doc.querySelector('dialog h2').textContent, 'Add a link');
    doc.querySelector('dialog input').value = '/about';
    await answerDialog(true);
    await waitFor(() => editor.querySelector('a'));
    assert.equal(editor.querySelector('a').getAttribute('href'), '/about');
    assert.equal(editor.querySelector('a').textContent, 'Original');
  });

  it('shows keyboard tooltips immediately and dismisses them with Escape', async () => {
    const button = doc.querySelector('#reload');
    button.focus();
    await waitFor(() => !doc.querySelector('[role="tooltip"]').hidden);
    assert.equal(doc.querySelector('[role="tooltip"]').textContent, 'Reload from disk');
    assert.equal(button.getAttribute('aria-describedby'), 'studio-tooltip');
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.isTrue(doc.querySelector('[role="tooltip"]').hidden);
    assert.isNull(button.getAttribute('aria-describedby'));
  });

  it('rejects executable link protocols without changing the document', async () => {
    doc.querySelector('[data-command="createLink"]').click();
    await waitFor(() => doc.querySelector('dialog').open);
    // eslint-disable-next-line no-script-url -- Deliberate protocol rejection case.
    doc.querySelector('dialog input').value = 'javascript:alert(1)';
    await answerDialog(true);
    await waitFor(() => !doc.querySelector('#workspace-notice').hidden);
    assert.include(doc.querySelector('#notice-message').textContent, 'Use a page path');
    assert.isNull(editor.querySelector('a'));
    assert.equal(editor.querySelector('p').textContent, 'Original');
    assert.isTrue(doc.querySelector('#save').disabled);
  });

  it('removes the extra library catalog while retaining previously installed project blocks', async () => {
    assert.isNull(doc.querySelector('[data-filter="blocks-ui"]'));
    assert.notInclude(frame.contentWindow.blockRequests, 'blocks-ui');
    frame.contentWindow.blocks.push({
      name: 'accordion',
      title: 'Accordion',
      description: 'Existing accordion',
      inProject: true,
      inBlocksUI: true,
      sampleSource: 'blocks-ui',
      usage: [],
    });
    doc.querySelector('#block-refresh').click();
    await waitFor(() => doc.querySelector('[data-name="accordion"]'));
    assert.equal(doc.querySelector('[data-name="accordion"] .badge').textContent, 'Project');
    assert.notInclude(doc.querySelector('#block-feedback').textContent, 'license pending');
    doc.querySelector('[data-name="accordion"] .primary').click();
    await waitFor(() => doc.querySelector('#status').textContent.includes('Accordion inserted'));
    assert.isUndefined(frame.contentWindow.installSource);
    assert.equal(frame.contentWindow.sampleSource, 'blocks-ui');
    assert.include(editor.textContent, 'Question');
    assert.include(doc.querySelector('#status').textContent, 'Sample content from this project');
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#status').textContent.startsWith('Saved locally'));
    assert.match(frame.contentWindow.model.html, /<th[^>]*>Accordion<\/th>/);
    doc.querySelector('[data-filter="project"]').click();
    await waitFor(() => doc.querySelector('[data-name="hero"]'));
    assert.exists(doc.querySelector('[data-name="accordion"]'));
  });

  it('shows descriptions only through the info control and uses an icon-only insert action', async () => {
    await waitFor(() => doc.querySelector('[data-name="hero"]'));
    const card = doc.querySelector('[data-name="hero"]');
    const info = card.querySelector('.block-info');
    assert.isFalse(info.open);
    assert.equal(card.querySelectorAll(':scope > p').length, 0);
    const summary = info.querySelector('summary');
    assert.equal(summary.getAttribute('aria-label'), 'About Hero');
    summary.click();
    assert.isTrue(info.open);
    assert.equal(info.querySelector('p').textContent, 'Opening content');
    summary.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.isFalse(info.open);
    const insert = card.querySelector('.primary');
    assert.equal(insert.getAttribute('aria-label'), 'Insert Hero');
    assert.equal(insert.textContent.trim(), '');
    assert.exists(insert.querySelector('svg'));
  });

  it('previews a block in a dialog without navigating or changing an unsaved document', async () => {
    edit('Keep this draft');
    const location = frame.contentWindow.location.href;
    frame.contentWindow.blocks[0].exampleUrl = new URL('./studio-preview.html', import.meta.url).href;
    doc.querySelector('#block-refresh').click();
    await waitFor(() => doc.querySelector('[aria-label="Preview Hero"]'));
    const button = doc.querySelector('[aria-label="Preview Hero"]');
    assert.equal(button.tagName, 'BUTTON');
    assert.isTrue(button.classList.contains('block-thumbnail'));
    assert.include(button.textContent, 'Layout sketch');
    assert.isNotNull(button.querySelector('svg'));
    assert.isNull(button.querySelector('iframe, img'));
    button.click();
    const preview = doc.querySelector('.block-preview');
    assert.isTrue(preview.open);
    assert.equal(preview.querySelector('h2').textContent, 'Hero preview');
    assert.equal(preview.querySelector('iframe').getAttribute('sandbox'), 'allow-scripts');
    assert.equal(frame.contentWindow.location.href, location);
    assert.equal(doc.querySelector('#document').contentDocument.body, editor);
    assert.equal(editor.querySelector('p').textContent, 'Keep this draft');
    assert.isFalse(doc.querySelector('#save').disabled);
    preview.querySelector('[aria-label="Close block preview"]').click();
    await waitFor(() => !preview.querySelector('iframe') && doc.activeElement === button);
    assert.isFalse(doc.querySelector('#save').disabled);
    assert.isUndefined(frame.contentWindow.installSource);
  });

  it('shows a live thumbnail and project preview for custom blocks with authored content', async () => {
    frame.contentWindow.blocks.push({
      name: 'search-panel',
      title: 'Search Panel',
      description: 'Drawn by the agent',
      inProject: true,
      inCollection: false,
      livePreview: true,
      usage: [],
    }, {
      name: 'empty-shell', title: 'Empty Shell', description: 'No content yet', inProject: true, usage: [],
    });
    doc.querySelector('#block-refresh').click();
    await waitFor(() => doc.querySelector('[aria-label="Preview Search Panel"]'));
    const thumbnail = doc.querySelector('[aria-label="Preview Search Panel"]');
    assert.isTrue(thumbnail.classList.contains('live'));
    assert.include(thumbnail.textContent, 'Live preview');
    let live = thumbnail.querySelector('iframe');
    const url = new URL(live.src);
    assert.equal(url.pathname, '/.aem/cli/studio/developer/playground');
    assert.equal(url.searchParams.get('name'), 'search-panel');
    assert.equal(live.getAttribute('loading'), 'lazy');
    assert.equal(live.getAttribute('aria-hidden'), 'true');
    assert.equal(live.tabIndex, -1);
    // Known layouts keep their sketch but preview the project's own block locally.
    frame.contentWindow.blocks[0].livePreview = true;
    doc.querySelector('#block-refresh').click();
    await waitFor(() => doc.querySelector('[aria-label="Preview Hero"]'));
    const hero = doc.querySelector('[aria-label="Preview Hero"]');
    assert.include(hero.textContent, 'Layout sketch');
    assert.isNull(hero.querySelector('iframe'));
    hero.click();
    const heroPreview = doc.querySelector('.block-preview');
    assert.equal(new URL(heroPreview.querySelector('iframe').src).searchParams.get('name'), 'hero');
    heroPreview.querySelector('[aria-label="Close block preview"]').click();
    await waitFor(() => !heroPreview.open);
    // Custom blocks without content keep the generic placeholder.
    const shell = doc.querySelector('[data-name="empty-shell"] .block-thumbnail');
    assert.equal(shell.tagName, 'DIV');
    assert.include(shell.textContent, 'Custom block');

    // Searching and filtering hide cards without reloading live thumbnails.
    live = doc.querySelector('[data-name="search-panel"] iframe');
    const search = doc.querySelector('#block-search');
    search.value = 'hero';
    search.dispatchEvent(new Event('input'));
    assert.isTrue(doc.querySelector('[data-name="search-panel"]').hidden);
    assert.isFalse(doc.querySelector('[data-name="hero"]').hidden);
    search.value = 'search';
    search.dispatchEvent(new Event('input'));
    assert.isFalse(doc.querySelector('[data-name="search-panel"]').hidden);
    assert.equal(doc.querySelector('[data-name="search-panel"] iframe'), live);
    search.value = 'nothing-matches';
    search.dispatchEvent(new Event('input'));
    assert.include(doc.querySelector('#block-list').textContent, 'No blocks match.');
    search.value = '';
    search.dispatchEvent(new Event('input'));
    assert.notInclude(doc.querySelector('#block-list').textContent, 'No blocks match.');

    doc.querySelector('[aria-label="Preview Search Panel"]').click();
    const preview = doc.querySelector('.block-preview');
    assert.isTrue(preview.open);
    const frameInDialog = preview.querySelector('iframe');
    assert.equal(new URL(frameInDialog.src).searchParams.get('name'), 'search-panel');
    assert.equal(frameInDialog.getAttribute('sandbox'), 'allow-scripts allow-same-origin');
    preview.querySelector('[aria-label="Close block preview"]').click();
    await waitFor(() => !preview.open);

    // A catalog refresh renders a fresh thumbnail for changed block code.
    doc.querySelector('#block-refresh').click();
    await waitFor(() => doc.querySelector('[data-name="search-panel"] iframe') !== live);
    frame.contentWindow.blocks = frame.contentWindow.blocks.filter(({ name }) => name !== 'search-panel');
    doc.querySelector('#block-refresh').click();
    await waitFor(() => !doc.querySelector('[data-name="search-panel"]'));
  });

  it('previews saved styles and applies only ready classes with Undo preserving the draft', async () => {
    edit('Keep this draft');
    doc.querySelector('#outline .block > .select').click();
    frame.contentWindow.library = {
      blocks: [{
        name: 'hero',
        samples: [{
          page: '/',
          index: 0,
          variants: ['dark'],
          html: '<div class="hero dark"><div><div>Saved sample</div></div></div>',
        }],
      }],
    };
    doc.querySelector('[aria-label="Try styles for Hero"]').click();
    const dialog = doc.querySelector('.block-variants');
    await waitFor(() => dialog.querySelector('iframe'));
    const use = dialog.querySelector('.variant-use');
    const input = dialog.querySelector('input');
    const ready = (view) => frame.contentWindow.dispatchEvent(new MessageEvent('message', {
      origin: frame.contentWindow.location.origin,
      source: view.contentWindow,
      data: {
        type: 'aem-studio-playground',
        requestId: new URL(view.src).searchParams.get('requestId'),
        status: 'ready',
      },
    }));
    assert.equal(use.textContent, 'Apply this version');
    assert.isTrue(use.disabled);
    const original = dialog.querySelector('iframe');
    assert.equal(new URL(original.src).searchParams.get('variantMode'), 'replace');
    const choices = dialog.querySelector('select');
    choices.value = 'dark';
    choices.dispatchEvent(new Event('change'));
    const dark = dialog.querySelector('iframe');
    ready(original);
    assert.isTrue(use.disabled);
    ready(dark);
    assert.isFalse(use.disabled);
    input.value = 'compact';
    input.dispatchEvent(new Event('input'));
    ready(dark);
    assert.isTrue(use.disabled);
    dialog.querySelector('[type="submit"]').click();
    ready(dialog.querySelector('iframe'));
    use.click();
    await waitFor(() => !dialog.open);
    assert.deepEqual(blockInfo(editor.querySelector('table')).variants, ['compact']);
    assert.equal(editor.querySelector('p').textContent, 'Keep this draft');
    doc.querySelector('#undo').click();
    assert.deepEqual(blockInfo(editor.querySelector('table')).variants, []);
    assert.equal(editor.querySelector('p').textContent, 'Keep this draft');
    assert.isFalse(doc.querySelector('#save').disabled);
  });

  it('inserts the exact saved style sample rather than cloning different on-page content', async () => {
    frame.contentWindow.library = {
      blocks: [{
        name: 'hero',
        samples: [{
          page: '/',
          index: 0,
          variants: [],
          html: '<div class="hero"><div><div><p>Exact preview sample</p></div></div></div>',
        }],
      }],
    };
    doc.querySelector('[aria-label="Try styles for Hero"]').click();
    const dialog = doc.querySelector('.block-variants');
    await waitFor(() => dialog.querySelector('iframe'));
    const view = dialog.querySelector('iframe');
    frame.contentWindow.dispatchEvent(new MessageEvent('message', {
      origin: frame.contentWindow.location.origin,
      source: view.contentWindow,
      data: {
        type: 'aem-studio-playground',
        requestId: new URL(view.src).searchParams.get('requestId'),
        status: 'ready',
      },
    }));
    assert.equal(dialog.querySelector('.variant-use').textContent, 'Insert this version');
    dialog.querySelector('.variant-use').click();
    await waitFor(() => !dialog.open);
    assert.equal(editor.querySelectorAll('table').length, 2);
    assert.include(editor.querySelectorAll('table')[1].textContent, 'Exact preview sample');
    assert.include(editor.querySelectorAll('table')[0].textContent, 'Original');
    doc.querySelector('#undo').click();
    assert.equal(editor.querySelectorAll('table').length, 1);
    assert.isTrue(doc.querySelector('#save').disabled);
  });

  it('gives style previews a wide workspace and keeps short-screen dialog controls reachable', async () => {
    const stylesheet = doc.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('../src/studio.css', import.meta.url).href;
    await new Promise((resolve) => {
      stylesheet.onload = resolve;
      doc.head.append(stylesheet);
    });
    frame.style.width = '1280px';
    frame.style.height = '850px';
    frame.style.border = '0';
    doc.querySelector('#tab-blocks').click();
    doc.querySelector('[aria-label="Try styles for Hero"]').click();
    const dialog = doc.querySelector('.block-variants');
    await waitFor(() => dialog.querySelector('iframe'));
    assert.equal(dialog.getBoundingClientRect().width, 1000);
    assert.equal(frame.contentWindow.getComputedStyle(dialog.querySelector('h2')).fontSize, '16px');
    const stage = dialog.querySelector('.variant-stage');
    assert.isAbove(stage.getBoundingClientRect().height, 400);
    frame.style.width = '320px';
    frame.style.height = '500px';
    const bounds = dialog.getBoundingClientRect();
    assert.isAtLeast(bounds.left, 0);
    assert.isAtMost(bounds.right, 320);
    assert.isAtMost(bounds.height, 476);
    assert.isAtMost(dialog.scrollWidth, dialog.clientWidth);
    dialog.querySelector('footer').scrollIntoView({ block: 'end' });
    assert.isAtMost(dialog.querySelector('footer').getBoundingClientRect().bottom, 500);
    dialog.querySelector('[aria-label="Close style preview"]').click();
    await waitFor(() => !dialog.open
      && doc.activeElement.getAttribute('aria-label') === 'Try styles for Hero');
    assert.equal(doc.activeElement.getAttribute('aria-label'), 'Try styles for Hero');
    assert.isTrue(doc.querySelector('#save').disabled);
  });

  it('switches block preview width and reloads failed examples without reusing a stale frame', async () => {
    frame.contentWindow.blocks[0].exampleUrl = new URL('./studio-preview.html', import.meta.url).href;
    doc.querySelector('#block-refresh').click();
    await waitFor(() => doc.querySelector('[aria-label="Preview Hero"]'));
    doc.querySelector('[aria-label="Preview Hero"]').click();
    const preview = doc.querySelector('.block-preview');
    const original = preview.querySelector('iframe');
    await waitFor(() => preview.querySelector('.block-preview-stage').getAttribute('aria-busy') === 'false');
    preview.querySelector('[aria-label="Mobile block preview"]').click();
    assert.equal(preview.querySelector('.block-preview-stage').dataset.width, 'mobile');
    assert.equal(preview.querySelector('[aria-label="Mobile block preview"]').getAttribute('aria-pressed'), 'true');
    original.dispatchEvent(new Event('error'));
    assert.include(preview.querySelector('[role="status"]').textContent, 'Could not load');
    preview.querySelector('[aria-label="Reload block preview"]').click();
    const next = preview.querySelector('iframe');
    assert.notEqual(next, original);
    assert.equal(preview.querySelector('.block-preview-stage').dataset.width, 'mobile');
    original.dispatchEvent(new Event('error'));
    assert.notInclude(preview.querySelector('[role="status"]').textContent, 'Could not load');
    preview.close();
    await waitFor(() => !preview.querySelector('iframe'));
  });

  it('blocks conflicting library actions instead of reusing a different same-name project block', async () => {
    frame.contentWindow.blocks = [{
      name: 'hero',
      title: 'Hero',
      description: 'Collection hero',
      inProject: false,
      inCollection: true,
      usage: [],
      conflict: 'The project already has hero. Existing blocks are never overwritten.',
    }];
    doc.querySelector('#block-refresh').click();
    await waitFor(() => doc.querySelector('[data-name="hero"] .hint'));
    const card = doc.querySelector('[data-name="hero"]');
    assert.isTrue(card.querySelector('.primary').disabled);
    assert.isTrue(card.querySelector('[aria-label="Install without inserting"]').disabled);
    assert.include(card.textContent, 'never overwritten');
    assert.isUndefined(frame.contentWindow.installSource);
  });

  it('saves table text without editor attributes or losing document metadata', async () => {
    edit('Updated text');
    assert.isFalse(doc.querySelector('#save').disabled);
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#status').textContent.startsWith('Saved locally'));
    assert.include(frame.contentWindow.model.html, '<p>Updated text</p>');
    assert.include(frame.contentWindow.model.html, '<title>Keep title</title>');
    assert.include(frame.contentWindow.model.html, 'content="Keep metadata"');
    assert.include(frame.contentWindow.model.html, '<th>Hero</th>');
    assert.notInclude(frame.contentWindow.model.html, 'contenteditable');
    assert.equal(frame.contentWindow.savedToken, 'session-token');
    assert.isTrue(doc.querySelector('#save').disabled);
  });

  it('keeps unsaved text on a conflict and reloads only after confirmation', async () => {
    edit('Unsaved edit');
    frame.contentWindow.model = {
      html: '<main><p>IDE edit</p></main>', revision: 'external',
    };
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#status').textContent.includes('file changed'));
    assert.equal(editor.querySelector('p').textContent, 'Unsaved edit');
    assert.isFalse(doc.querySelector('#save').disabled);
    doc.querySelector('#reload').focus();
    doc.querySelector('#reload').click();
    await waitFor(() => doc.querySelector('dialog').open);
    assert.equal(doc.activeElement.textContent, 'Cancel');
    frame.contentWindow.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }));
    assert.equal(frame.contentWindow.model.revision, 'external');
    await answerDialog(false);
    assert.equal(editor.querySelector('p').textContent, 'Unsaved edit');
    assert.equal(doc.activeElement.id, 'reload');
    doc.querySelector('#reload').click();
    await answerDialog(true);
    await waitFor(() => doc.querySelector('#document').contentDocument.body.textContent === 'IDE edit');
    assert.isTrue(doc.querySelector('#save').disabled);
  });

  it('pastes plain text rather than executable markup', async () => {
    const editorDoc = editor.ownerDocument;
    const range = editorDoc.createRange();
    range.selectNodeContents(editor.querySelector('p'));
    const selection = editorDoc.defaultView.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const paste = new Event('paste', { cancelable: true });
    Object.defineProperty(paste, 'clipboardData', {
      value: { files: [], getData: (type) => (type === 'text/plain' ? '<img src=x onerror=alert(1)>' : '') },
    });
    editor.dispatchEvent(paste);
    assert.isNull(editor.querySelector('img'));
    assert.include(editor.textContent, '<img src=x onerror=alert(1)>');
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#status').textContent.startsWith('Saved locally'));
    assert.include(frame.contentWindow.model.html, '&lt;img');
  });

  it('blocks authored scripts while keeping text editing functional', async () => {
    frame.contentWindow.model = {
      html: '<main><p>Safe text</p><script>parent.authoredScriptRan = true;</script><img src="/missing" onerror="parent.authoredScriptRan = true"></main>',
      revision: 'unsafe-source',
    };
    doc.querySelector('#reload').click();
    await waitFor(() => doc.querySelector('#document').contentDocument?.body?.isContentEditable
      && doc.querySelector('#document').contentDocument.body.textContent.includes('Safe text')
      && !doc.querySelector('#reload').disabled);
    const current = doc.querySelector('#document').contentDocument;
    assert.include(current.querySelector('meta[http-equiv]').content, "script-src 'none'");
    assert.isUndefined(frame.contentWindow.authoredScriptRan);
    current.querySelector('img').dispatchEvent(new Event('error'));
    assert.isUndefined(frame.contentWindow.authoredScriptRan);
    editor = current.body;
    edit('Still editable');
    assert.isFalse(doc.querySelector('#save').disabled);
  });

  it('keeps the page selector aligned with the document after a failed navigation', async () => {
    const input = doc.querySelector('#page-path');
    const originalPath = input.value;
    input.value = '/missing';
    doc.querySelector('#page-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => doc.querySelector('#status').textContent.includes('not found'));
    assert.equal(input.value, originalPath);
    assert.equal(editor.querySelector('p').textContent, 'Original');
    assert.isTrue(doc.querySelector('#save').disabled);
  });

  it('resolves nested page images without a base element or loss on save', async () => {
    frame.contentWindow.model = {
      html: '<main><p>Nested media</p><picture><source srcset="./small.webp 1x, ../large.webp 2x"><img src="./photo.webp"></picture></main>',
      revision: 'nested-media',
    };
    doc.querySelector('#page-path').value = '/products/details';
    doc.querySelector('#page-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => doc.querySelector('#document').contentDocument.body.textContent.includes('Nested media')
      && !doc.querySelector('#reload').disabled);
    const current = doc.querySelector('#document').contentDocument;
    assert.isNull(current.querySelector('base'));
    assert.equal(current.querySelector('img').getAttribute('src'), '/products/photo.webp');
    assert.equal(current.querySelector('source').getAttribute('srcset'), '/products/small.webp 1x, /large.webp 2x');
    editor = current.body;
    edit('Saved nested media');
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#save').disabled);
    assert.include(frame.contentWindow.model.html, 'src="./photo.webp"');
  });

  it('undoes and redoes typing with the caret and saved state intact', async () => {
    const selection = editor.ownerDocument.defaultView.getSelection();
    const range = editor.ownerDocument.createRange();
    range.setStart(editor.querySelector('p').firstChild, 3);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    editor.dispatchEvent(new Event('beforeinput'));
    edit('Changed text');
    assert.isFalse(doc.querySelector('#undo').disabled);
    doc.querySelector('#undo').click();
    assert.equal(editor.querySelector('p').textContent, 'Original');
    assert.equal(selection.anchorOffset, 3);
    assert.isTrue(doc.querySelector('#save').disabled);
    assert.equal(doc.querySelector('#state').textContent, 'Saved locally');
    doc.querySelector('#redo').click();
    assert.equal(editor.querySelector('p').textContent, 'Changed text');
    assert.isFalse(doc.querySelector('#save').disabled);
    doc.querySelector('#undo').click();
    edit('Different branch');
    assert.isTrue(doc.querySelector('#redo').disabled);
  });

  it('keeps typing and structural changes in one ordered undo/redo history', () => {
    edit('Typed before section');
    doc.querySelector('#add-section').click();
    assert.equal(editor.children.length, 2);
    doc.querySelector('#undo').click();
    assert.equal(editor.children.length, 1);
    assert.equal(editor.querySelector('p').textContent, 'Typed before section');
    editor.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'z', ctrlKey: true, bubbles: true, cancelable: true,
    }));
    assert.equal(editor.querySelector('p').textContent, 'Original');
    editor.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
    }));
    doc.querySelector('#redo').click();
    assert.equal(editor.children.length, 2);
    assert.equal(editor.querySelector('p').textContent, 'Typed before section');
  });

  it('reflects selected formatting and lets authors clear it with undo support', () => {
    const selection = editor.ownerDocument.defaultView.getSelection();
    const range = editor.ownerDocument.createRange();
    range.selectNodeContents(editor.querySelector('p'));
    selection.removeAllRanges();
    selection.addRange(range);
    const bold = doc.querySelector('[data-command="bold"]');
    bold.click();
    assert.isNotNull(editor.querySelector('p b, p strong'));
    assert.equal(bold.getAttribute('aria-pressed'), 'true');
    doc.querySelector('[data-command="removeFormat"]').click();
    assert.isNull(editor.querySelector('p b, p strong'));
    assert.equal(bold.getAttribute('aria-pressed'), 'false');
    doc.querySelector('#undo').click();
    assert.isNotNull(editor.querySelector('p b, p strong'));
    doc.querySelector('#redo').click();
    assert.isNull(editor.querySelector('p b, p strong'));
  });

  it('keeps composition input as one undo step without rewriting it mid-composition', () => {
    editor.dispatchEvent(new Event('compositionstart'));
    edit('Composing');
    edit('Composed text');
    editor.dispatchEvent(new Event('compositionend'));
    doc.querySelector('#undo').click();
    assert.equal(editor.querySelector('p').textContent, 'Original');
    doc.querySelector('#redo').click();
    assert.equal(editor.querySelector('p').textContent, 'Composed text');
  });

  it('keeps heading weight semantic without creating CSP-blocked inline styling', () => {
    const selection = editor.ownerDocument.defaultView.getSelection();
    const range = editor.ownerDocument.createRange();
    range.selectNodeContents(editor.querySelector('p'));
    selection.removeAllRanges();
    selection.addRange(range);
    const style = doc.querySelector('#format-block');
    style.value = 'h2';
    style.dispatchEvent(new Event('change'));
    assert.isNotNull(editor.querySelector('h2'));
    const bold = doc.querySelector('[data-command="bold"]');
    assert.isTrue(bold.disabled);
    bold.click();
    assert.isNull(editor.querySelector('[style]'));
    const shortcut = new KeyboardEvent('keydown', {
      key: 'b', ctrlKey: true, bubbles: true, cancelable: true,
    });
    editor.dispatchEvent(shortcut);
    assert.isTrue(shortcut.defaultPrevented);
    assert.isNull(editor.querySelector('[style]'));
    doc.querySelector('#undo').click();
    assert.equal(editor.querySelector('p').textContent, 'Original');
    assert.isTrue(doc.querySelector('#save').disabled);
  });

  it('starts a new typing undo step after saving', async () => {
    const selection = editor.ownerDocument.defaultView.getSelection();
    const caret = editor.ownerDocument.createRange();
    const text = editor.querySelector('p').firstChild;
    caret.setStart(text, text.length);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
    const type = (suffix) => {
      editor.dispatchEvent(new Event('beforeinput'));
      text.appendData(suffix);
      caret.setStart(text, text.length);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);
      editor.dispatchEvent(new frame.contentWindow.InputEvent('input', { inputType: 'insertText' }));
    };
    type(' A');
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#state').textContent === 'Saved locally');
    type(' B');
    doc.querySelector('#undo').click();
    assert.equal(editor.querySelector('p').textContent, 'Original A');
    assert.isTrue(doc.querySelector('#save').disabled);
  });

  it('inserts a block as an authoring table and undoes the entire structural edit', async () => {
    await waitFor(() => doc.querySelector('.card .primary'));
    doc.querySelector('.card .primary').click();
    await waitFor(() => editor.querySelectorAll('table').length === 2);
    assert.equal(editor.querySelectorAll(':scope > div').length, 2);
    assert.equal(editor.querySelectorAll('table')[1].rows[1].cells[0].textContent, 'Original');
    assert.isFalse(doc.querySelector('#undo').disabled);
    doc.querySelector('#undo').click();
    assert.equal(editor.querySelectorAll('table').length, 1);
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#save').disabled);
    assert.notInclude(frame.contentWindow.model.html, 'data-studio-selected');
  });

  it('adds and duplicates a section without losing its contents, then restores it with Undo', async () => {
    doc.querySelector('#add-section').click();
    assert.equal(editor.children.length, 2);
    const duplicate = doc.querySelector('[aria-label="Duplicate Section 2"]');
    duplicate.click();
    assert.equal(editor.children.length, 3);
    assert.equal(editor.lastElementChild.textContent, 'New section');
    doc.querySelector('[aria-label="Delete Section 3"]').click();
    assert.equal(editor.children.length, 2);
    doc.querySelector('#undo').click();
    assert.equal(editor.children.length, 3);
  });

  it('omits blank spacer paragraphs from Outline without removing authored content', async () => {
    const section = editor.firstElementChild;
    section.insertAdjacentHTML('afterbegin', '<p> </p><p><br></p><h2>Meaningful heading</h2>');
    section.insertAdjacentHTML('beforeend', '<p><br></p><p><img src="image.png" alt="Example"></p>');
    const before = section.innerHTML;
    editor.dispatchEvent(new Event('input'));
    doc.querySelector('#tab-outline').click();
    await waitFor(() => doc.querySelector('#outline').textContent.includes('Meaningful heading'));
    const text = doc.querySelector('#outline').textContent;
    assert.notInclude(text, 'Empty');
    assert.include(text, 'Meaningful heading');
    assert.include(text, 'Image');
    assert.equal(section.innerHTML, before);
  });
  it('collapses the selected Outline descendant without editing, preserves disclosure state and reveals editor selection', async () => {
    doc.querySelector('#tab-outline').click();
    const outline = doc.querySelector('#outline');
    outline.querySelector('.block > .select').click();
    outline.querySelector('.tree-toggle').click();
    let toggle = outline.querySelector('.tree-toggle');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(doc.activeElement, toggle);
    assert.isTrue(outline.querySelector('.tree-children').hidden);
    assert.equal(outline.querySelector('[aria-current]').title.split('\n')[0], 'Section 1');
    assert.isTrue(doc.querySelector('#save').disabled);
    assert.isTrue(doc.querySelector('#undo').disabled);

    edit('Typing while the section is collapsed');
    toggle = outline.querySelector('.tree-toggle');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.isTrue(outline.querySelector('.tree-children').hidden);
    toggle.click();
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.isFalse(outline.querySelector('.tree-children').hidden);
    toggle.click();

    editor.focus();
    const selection = editor.ownerDocument.defaultView.getSelection();
    const range = editor.ownerDocument.createRange();
    range.selectNodeContents(editor.querySelector('p'));
    selection.removeAllRanges();
    selection.addRange(range);
    editor.ownerDocument.dispatchEvent(new Event('selectionchange'));
    await waitFor(() => outline.querySelector('.tree-toggle').getAttribute('aria-expanded') === 'true');
    assert.exists(outline.querySelector('.block > .select[aria-current]'));
    assert.isNull(outline.getAttribute('role'));
    doc.querySelector('#undo').click();
    assert.equal(editor.querySelector('p').textContent, 'Original');
    assert.isTrue(doc.querySelector('#save').disabled);
  });

  it('uses the same compact row height and single indentation step in Pages and Outline', async () => {
    const stylesheet = doc.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('../src/studio.css', import.meta.url).href;
    await new Promise((resolve) => {
      stylesheet.onload = resolve;
      doc.head.append(stylesheet);
    });
    await showPageTree();
    doc.querySelector('#tab-pages').click();
    doc.querySelector('[data-folder-path="/communities"] > .select').click();
    const folder = doc.querySelector('[data-folder-path="/communities"]');
    const row = folder.querySelector('.tree-row');
    const child = folder.querySelector('.tree-children .tree-row');
    assert.equal(row.getBoundingClientRect().height, 36);
    assert.equal(child.getBoundingClientRect().left - row.getBoundingClientRect().left, 16);
    doc.querySelector('#tab-outline').click();
    const section = doc.querySelector('#outline .section > .select');
    const block = doc.querySelector('#outline .block > .select');
    assert.equal(section.getBoundingClientRect().height, 36);
    assert.equal(block.getBoundingClientRect().height, 36);
    assert.equal(block.getBoundingClientRect().left - section.getBoundingClientRect().left, 16);
  });

  it('deletes hovered blocks, images and sections from floating buttons only after confirmation', async () => {
    const editorDocument = editor.ownerDocument;
    const hover = (node) => node.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    const table = editor.querySelector('table');
    const itemButton = editorDocument.querySelector('.studio-delete-item');
    const sectionButton = editorDocument.querySelector('.studio-delete-section');
    assert.isTrue(itemButton.hidden);
    assert.isTrue(sectionButton.hidden);
    assert.notEqual(itemButton.parentElement, editor);

    hover(table.rows[1].cells[0]);
    assert.isFalse(itemButton.hidden);
    assert.isFalse(sectionButton.hidden);
    assert.equal(itemButton.getAttribute('aria-label'), 'Delete Hero');
    assert.equal(sectionButton.getAttribute('aria-label'), 'Delete Section 1');
    itemButton.click();
    await answerDialog(false);
    assert.exists(editor.querySelector('table'));
    hover(table);
    itemButton.click();
    await answerDialog(true);
    await waitFor(() => !editor.querySelector('table'));
    assert.isTrue(itemButton.hidden);
    doc.querySelector('#undo').click();
    assert.exists(editor.querySelector('table'));

    editor.firstElementChild.insertAdjacentHTML('beforeend', '<p><picture><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></picture></p>');
    hover(editor.querySelector('img'));
    assert.equal(itemButton.getAttribute('aria-label'), 'Delete Image');
    itemButton.click();
    await answerDialog(true);
    await waitFor(() => !editor.querySelector('img'));
    assert.exists(editor.querySelector('table'));

    hover(editor.firstElementChild);
    assert.isTrue(itemButton.hidden);
    assert.isFalse(sectionButton.hidden);
    const target = editor.firstElementChild;
    sectionButton.click();
    assert.include(doc.querySelector('dialog h2').textContent, 'Section 1');
    await answerDialog(true);
    await waitFor(() => !target.isConnected);
    assert.isNull(editor.querySelector('table'));
    doc.querySelector('#undo').click();
    assert.exists(editor.querySelector('table'));
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#save').disabled);
    assert.notInclude(frame.contentWindow.model.html, 'studio-delete');
  });

  it('keeps table and div block rows, columns, variants and section metadata compatible', () => {
    const table = editor.querySelector('table');
    addRow(table);
    addColumn(table);
    assert.equal(rowsOf(table).length, 2);
    assert.equal(columnCount(table), 2);
    assert.equal(table.rows[0].cells[0].colSpan, 2);
    const block = toDiv(table, editor.ownerDocument);
    assert.equal(blockInfo(block).name, 'hero');
    assert.equal(rowsOf(block).length, 2);
    assert.isTrue(removeColumn(block));
    assert.isFalse(removeColumn(block));
    const restored = toTable(block, editor.ownerDocument);
    assert.equal(restored.rows[1].cells[0].textContent, 'Original');
    const section = table.parentElement;
    setSectionStyle(section, 'dark, wide', true);
    assert.equal(sectionStyle(section), 'dark, wide');
    setSectionStyle(section, '', true);
    assert.equal(sectionStyle(section), '');
    assert.equal(section.querySelectorAll('table').length, 1);
  });

  it('creates a page and opens it without keeping the old document selection', async () => {
    doc.querySelector('#new-page-path').value = 'My New Page';
    doc.querySelector('#new-page-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => doc.querySelector('#page-path').value === '/my-new-page'
      && !doc.querySelector('#reload').disabled);
    assert.equal(doc.querySelector('#document').contentDocument.querySelector('h1').textContent, 'New page');
    assert.equal(doc.querySelector('#state').textContent, 'Saved locally');
  });

  it('clears the editor after deleting its last page instead of allowing stale saves', async () => {
    await waitFor(() => doc.querySelector('#page-list .row-action'));
    doc.querySelector('#page-list .row-action').click();
    await answerDialog(true);
    await waitFor(() => frame.contentWindow.deleted && doc.querySelector('#state').textContent === 'No page');
    assert.isTrue(doc.querySelector('#save').disabled);
    assert.isTrue(doc.querySelector('#reload').disabled);
    await waitFor(() => doc.querySelector('#document').contentDocument?.body?.textContent.includes('Your next page'));
    assert.isFalse(doc.querySelector('#document').contentDocument.body.isContentEditable);
  });

  it('supports keyboard panel navigation and save shortcuts inside the editor', async () => {
    doc.querySelector('#tab-pages').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    assert.equal(doc.activeElement.id, 'tab-outline');
    assert.equal(doc.querySelector('#tab-outline').getAttribute('aria-selected'), 'true');
    doc.querySelector('#tab-outline').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    assert.equal(doc.activeElement.id, 'tab-ai');
    doc.querySelector('#tab-ai').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    assert.equal(doc.activeElement.id, 'tab-pages');
    edit('Keyboard save');
    editor.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }));
    await waitFor(() => doc.querySelector('#save').disabled);
    assert.include(frame.contentWindow.model.html, 'Keyboard save');
  });

  async function connectAgent() {
    doc.querySelector('#tab-ai').click();
    await waitFor(() => doc.querySelector('#agent-list button'));
    doc.querySelector('#agent-list button').click();
    await waitFor(() => doc.querySelector('.session-dialog[open]'));
    const session = doc.querySelector('.session-dialog');
    session.querySelector('[value="fresh"]').click();
    session.querySelector('[type="submit"]').click();
    await waitFor(() => !doc.querySelector('#agent-send').disabled);
  }

  function sendPrompt(text) {
    const prompt = doc.querySelector('#agent-prompt');
    prompt.value = text;
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  }

  it('browses and searches saved chats without connecting, replaying tools or changing the editor', async () => {
    const records = [{
      id: '00000000-0000-0000-0000-000000000001',
      title: 'Create a polished page from my PDF',
      agent: 'copilot',
      updatedAt: '2026-12-15T05:30:00Z',
      messages: 2,
    }, {
      id: '00000000-0000-0000-0000-000000000002',
      title: 'Draw a product block',
      agent: 'copilot',
      updatedAt: '2026-12-14T05:30:00Z',
      messages: 2,
    }];
    const originalFetch = frame.contentWindow.fetch;
    frame.contentWindow.fetch = async (url, options) => {
      const request = new URL(url, frame.contentWindow.location.href);
      if (request.pathname.includes('/agent/history')) {
        return {
          ok: true,
          async json() {
            return request.pathname.endsWith('/history') ? { conversations: records } : {
              ...records[0],
              events: [
                { type: 'user', text: 'Create a polished page from my PDF' },
                { type: 'assistant', text: '**Published** the page. <img src=x onerror=bad()>' },
                {
                  type: 'tool', title: 'Publish page', status: 'completed', files: ['content/demo.html'],
                },
                {
                  type: 'turn', text: 'Done', draft: 'old-draft', experiment: 'old-experiment',
                },
              ],
              actions: [{ name: 'publish_page' }],
              permissions: [{ id: 'old-permission' }],
            };
          },
        };
      }
      return originalFetch(url, options);
    };
    const before = frame.contentWindow.model.html;
    doc.querySelector('#tab-ai').click();
    doc.querySelector('#agent-history-toggle').click();
    await waitFor(() => doc.querySelectorAll('[data-conversation]').length === 2);
    assert.isTrue(doc.querySelector('#agent-workspace').hidden);
    assert.include(doc.querySelector('#agent-history').textContent, 'Saved on this machine');
    const search = doc.querySelector('[aria-label="Search conversations"]');
    search.value = 'draw';
    search.dispatchEvent(new Event('input'));
    assert.lengthOf(doc.querySelectorAll('[data-conversation]'), 1);
    search.value = 'missing';
    search.dispatchEvent(new Event('input'));
    assert.include(doc.querySelector('#agent-history').textContent, 'No conversations match');
    search.value = '';
    search.dispatchEvent(new Event('input'));
    doc.querySelector('[data-conversation]').click();
    await waitFor(() => doc.querySelector('.agent-history-log'));
    const saved = doc.querySelector('.agent-history-detail');
    assert.include(saved.textContent, 'Read-only');
    assert.include(saved.textContent, 'Publish page');
    assert.equal(saved.querySelector('.msg-agent strong:not(.agent-history-speaker)').textContent, 'Published');
    assert.equal(saved.querySelector('.agent-history-speaker').textContent, 'You');
    assert.isFalse(saved.querySelector('.agent-history-tools').open);
    assert.isNull(saved.querySelector('img'));
    assert.isNull(saved.querySelector('.draft-controls'));
    assert.isNull(saved.querySelector('.approval-card'));
    assert.isTrue(doc.querySelector('#agent-conversation').hidden);
    assert.isUndefined(frame.contentWindow.sentPrompt);
    assert.isUndefined(frame.contentWindow.agentConnectRequest);
    assert.isUndefined(frame.contentWindow.agentActionResults);
    assert.equal(frame.contentWindow.model.html, before);
    saved.querySelector('button').click();
    assert.isFalse(doc.querySelector('.agent-history-browse').hidden);
    doc.querySelector('#agent-history-toggle').click();
    assert.isTrue(doc.querySelector('#agent-history').hidden);
    assert.isFalse(doc.querySelector('#agent-workspace').hidden);
  });

  it('shows current conversation artifacts, safe links and source without replaying saved actions', async () => {
    const id = '00000000-0000-0000-0000-000000000003';
    const record = {
      id,
      title: 'My PDF page',
      agent: 'copilot',
      updatedAt: '2026-12-15T05:30:00Z',
      messages: 2,
      events: [
        { type: 'user', text: 'Create a PDF page' },
        { type: 'tool', title: 'create_page', status: 'completed' },
        { type: 'tool', title: 'save_page', status: 'completed' },
        { type: 'assistant', text: 'Created the page. Here is the artifact.' },
      ],
      artifacts: [{
        id: 'page:/',
        kind: 'page',
        title: 'PDF overview',
        path: '/',
        daUrl: 'https://da.live/#/org/site',
        liveUrl: 'data:text/html,unsafe',
        files: ['index.html'],
      }, {
        id: 'page://evil.example',
        kind: 'page',
        title: 'Unsafe preview',
        path: '//evil.example',
        files: [],
      }, {
        id: 'block:demo',
        kind: 'block',
        name: 'demo',
        title: 'Recorded demo block',
        localAvailable: false,
        archivedSources: true,
        image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=',
        files: ['blocks/demo/demo.js'],
      }],
    };
    const originalFetch = frame.contentWindow.fetch;
    let sourceReads = 0;
    frame.contentWindow.fetch = async (url, options) => {
      const request = new URL(url, frame.contentWindow.location.href);
      if (request.pathname.includes('/agent/history')) {
        let body = record;
        if (request.pathname.endsWith('/history')) {
          body = { conversations: [record] };
        } else if (request.pathname.endsWith('/artifact')) {
          sourceReads += 1;
          assert.equal(JSON.parse(options.body).artifactId, 'page:/');
          body = { files: [{ path: 'content/index.html', content: '<main><h1>Actual source</h1></main>' }] };
        }
        return {
          ok: true,
          async json() {
            return body;
          },
        };
      }
      return originalFetch(url, options);
    };
    const before = frame.contentWindow.model.html;
    doc.querySelector('#tab-ai').click();
    doc.querySelector('#agent-history-toggle').click();
    await waitFor(() => doc.querySelector('[data-conversation]'));
    doc.querySelector('[data-conversation]').click();
    await waitFor(() => doc.querySelector('.agent-history-artifact'));
    const saved = doc.querySelector('.agent-history-detail');
    assert.lengthOf(saved.querySelectorAll('.agent-history-artifact'), 2);
    assert.include(saved.textContent, 'The local block is no longer present');
    assert.isNotNull(saved.querySelector('img[alt="Recorded output of Recorded demo block"]'));
    assert.include(saved.textContent, 'Files may have changed since this conversation');
    assert.include(saved.textContent, '2 tool steps');
    assert.isFalse(saved.querySelector('.agent-history-tools').open);
    const preview = saved.querySelector('.agent-history-artifact-preview');
    assert.equal(preview.getAttribute('src'), `${frame.contentWindow.location.origin}/`);
    assert.equal(saved.querySelector('[aria-label="DA"]').href, 'https://da.live/edit#/org/site/index');
    assert.isNull(saved.querySelector('[aria-label="Live"]'));
    saved.querySelector('.agent-history-artifact-source').open = true;
    await waitFor(() => saved.querySelector('pre code'));
    assert.include(saved.querySelector('pre code').textContent, '<h1>Actual source</h1>');
    assert.isNull(saved.querySelector('pre h1'));
    assert.equal(sourceReads, 1);
    assert.isUndefined(frame.contentWindow.agentConnectRequest);
    assert.isUndefined(frame.contentWindow.agentActionResults);
    assert.isUndefined(frame.contentWindow.publishedContent);
    assert.equal(frame.contentWindow.model.html, before);
  });

  it('keeps new chat and history unavailable during a turn and starts a distinct chat when idle', async () => {
    await connectAgent();
    sendPrompt('Create my demo page');
    await waitFor(() => frame.contentWindow.sentPrompt);
    assert.isTrue(doc.querySelector('#agent-new-chat').disabled);
    assert.isTrue(doc.querySelector('#agent-history-toggle').disabled);
    frame.contentWindow.agentState.state = 'ready';
    frame.contentWindow.agentState.turn = 1;
    await waitFor(() => !doc.querySelector('#agent-new-chat').disabled);
    doc.querySelector('#agent-prompt').value = 'Unsent old prompt';
    doc.querySelector('#agent-new-chat').click();
    await waitFor(() => !doc.querySelector('#agent-send').disabled
      && !doc.querySelector('#agent-log').textContent);
    assert.equal(frame.contentWindow.agentConnectRequest.agent, 'copilot');
    assert.isUndefined(frame.contentWindow.agentConnectRequest.sessionId);
    assert.equal(doc.querySelector('#agent-prompt').value, '');
    assert.isFalse(doc.querySelector('#agent-suggestions').hidden);
  });

  it('shows empty history and a recoverable error without hiding chat permanently', async () => {
    const originalFetch = frame.contentWindow.fetch;
    let failed = false;
    frame.contentWindow.fetch = async (url, options) => {
      if (String(url).endsWith('/agent/history')) {
        return {
          ok: !failed,
          status: failed ? 500 : 200,
          async json() {
            return failed ? { message: 'Disk unavailable' } : { conversations: [] };
          },
        };
      }
      return originalFetch(url, options);
    };
    doc.querySelector('#tab-ai').click();
    doc.querySelector('#agent-history-toggle').click();
    await waitFor(() => doc.querySelector('#agent-history').textContent.includes('No saved conversations yet'));
    doc.querySelector('#agent-history-toggle').click();
    failed = true;
    doc.querySelector('#agent-history-toggle').click();
    await waitFor(() => doc.querySelector('#agent-history').textContent.includes('Disk unavailable'));
    doc.querySelector('#agent-history-toggle').click();
    assert.isFalse(doc.querySelector('#agent-workspace').hidden);
  });

  it('executes the complete assistant Studio workflow using the real editor and mocked DA/EDS', async () => {
    await connectAgent();
    sendPrompt('Create and insert a demo block, save, push to DA, preview, publish and open live.');
    await waitFor(() => frame.contentWindow.sentPrompt);
    const { clientId } = frame.contentWindow.sentPrompt;
    frame.contentWindow.deliveryState = { file: 'index.html', revision: 'saved', synced: false };
    frame.contentWindow.changeState = {
      mode: 'http',
      destination: 'https://da.live/#/org/site',
      revision: 'review-revision',
      files: [{ path: 'index.html' }],
    };
    let id = 0;
    const perform = async (name, args = {}, confirmation = true, inspect = null) => {
      id += 1;
      frame.contentWindow.agentState.actions = [{
        id: String(id),
        name,
        args,
        clientId,
        page: frame.contentWindow.editorContext.page,
        revision: frame.contentWindow.model.revision,
      }];
      if (confirmation) {
        if (inspect) {
          await waitFor(() => doc.querySelector('dialog[open]'));
          inspect(doc.querySelector('dialog[open]'));
        }
        await answerDialog(true);
      }
      await waitFor(() => frame.contentWindow.agentActionResults?.length === id);
      const completed = frame.contentWindow.agentActionResults.at(-1);
      assert.isUndefined(completed.error);
      return completed.result;
    };
    await perform('create_block', { name: 'demo-card' });
    assert.isTrue(frame.contentWindow.blocks.some((block) => block.name === 'demo-card'));
    await perform('insert_block', { name: 'demo-card' });
    assert.include(editor.textContent, 'Inserted demo-card');
    assert.include(doc.querySelector('#agent-current-page').textContent, 'Unsaved draft');
    await perform('save_page', {}, false);
    assert.include(frame.contentWindow.model.html, 'Demo Card');
    assert.notInclude(frame.contentWindow.model.html, 'data-studio-selected');
    assert.include(doc.querySelector('#agent-current-page').textContent, 'Saved locally');
    await perform('push_to_da', {}, true, (dialog) => {
      assert.notInclude(dialog.querySelector('#dialog-description').textContent, '<main>');
      assert.include(dialog.querySelector('[data-side="after"]').srcdoc, 'Inserted demo-card');
      assert.equal(dialog.querySelector('[data-side="before"]').title, 'DA source');
      assert.equal(dialog.querySelector('[data-side="after"]').title, 'Saved locally');
    });
    assert.deepEqual(frame.contentWindow.reviewedContent.paths, ['index.html']);
    assert.deepEqual(frame.contentWindow.publishedContent.paths, ['index.html']);
    await perform('eds_preview', {}, false);
    await perform('publish_page');
    assert.deepEqual(frame.contentWindow.edsCalls.map(({ action }) => action), ['preview', 'publish']);
    assert.isTrue(frame.contentWindow.edsCalls[1].body.confirm);
    let opened;
    frame.contentWindow.open = (url, target, features) => {
      opened = { url, target, features };
      return null;
    };
    await perform('open_url', { target: 'live' });
    assert.include(opened.url, 'https://main--site--org.aem.live/');
    assert.equal(opened.target, '_blank');
    assert.equal(opened.features, 'noopener,noreferrer');
  });

  it('makes assistant uploads stop for DA conflicts and requires a separate push after overwrite approval', async () => {
    await connectAgent();
    sendPrompt('Push this page to DA.');
    await waitFor(() => frame.contentWindow.sentPrompt);
    frame.contentWindow.deliveryState = { file: 'index.html', revision: 'original', synced: false };
    frame.contentWindow.changeState = {
      mode: 'http',
      destination: 'org/site',
      revision: 'review-revision',
      files: [{ path: 'index.html' }],
    };
    frame.contentWindow.conflictDiff = {
      path: 'index.html',
      before: '<main><p>Another author edited DA</p></main>',
      after: frame.contentWindow.model.html,
      afterRevision: 'original',
      resolution: {
        remoteHash: 'remote-hash',
        regions: [{ local: frame.contentWindow.model.html, remote: '<main>DA edit</main>' }],
      },
    };
    const action = {
      name: 'push_to_da',
      args: {},
      clientId: frame.contentWindow.sentPrompt.clientId,
      page: frame.contentWindow.sentPrompt.page,
      revision: frame.contentWindow.model.revision,
    };
    frame.contentWindow.agentState.actions = [{ ...action, id: 'resolve-da' }];
    await waitFor(() => doc.querySelector('.da-conflict[open]'));
    assert.isUndefined(frame.contentWindow.publishedContent);
    doc.querySelector('.da-conflict [data-action="overwrite"]').click();
    await answerDialog(true);
    await waitFor(() => frame.contentWindow.agentActionResults?.length === 1);
    assert.isUndefined(frame.contentWindow.agentActionResults[0].error);
    assert.isTrue(frame.contentWindow.agentActionResults[0].result.resolved);
    assert.equal(frame.contentWindow.resolvedContent.remoteHash, 'remote-hash');
    assert.isUndefined(frame.contentWindow.publishedContent);
    frame.contentWindow.agentState.actions = [{ ...action, id: 'push-resolved-da' }];
    await answerDialog(true);
    await waitFor(() => frame.contentWindow.agentActionResults?.length === 2);
    assert.isUndefined(frame.contentWindow.agentActionResults[1].error);
    assert.deepEqual(frame.contentWindow.publishedContent.paths, ['index.html']);
  });

  it('requires consent for PDF sharing and applies composed page content as an undoable unsaved draft', async () => {
    await connectAgent();
    sendPrompt('Create a page from /Documents/brief.pdf.');
    await waitFor(() => frame.contentWindow.sentPrompt);
    let id = 0;
    const perform = async (name, args, accepted = true, inspect = null) => {
      id += 1;
      frame.contentWindow.agentState.actions = [{
        id: `pdf-${id}`,
        name,
        args,
        clientId: frame.contentWindow.sentPrompt.clientId,
        page: frame.contentWindow.editorContext.page,
        revision: frame.contentWindow.model.revision,
      }];
      if (inspect) {
        await waitFor(() => doc.querySelector('dialog[open]'));
        inspect(doc.querySelector('dialog[open]'));
      }
      await answerDialog(accepted);
      await waitFor(() => frame.contentWindow.agentActionResults?.length === id);
      return frame.contentWindow.agentActionResults.at(-1);
    };
    const cancelled = await perform('read_local_pdf', { path: '/Documents/brief.pdf' }, false);
    assert.include(cancelled.error, 'cancelled');
    assert.isUndefined(frame.contentWindow.pdfRequest);
    const extracted = await perform('read_local_pdf', { path: '/Documents/brief.pdf' }, true, (dialog) => {
      assert.include(dialog.textContent, '/Documents/brief.pdf');
      assert.include(dialog.textContent, 'connected AI assistant');
    });
    assert.equal(extracted.result.pages[0].text, 'Enterprise AEM content');
    assert.isTrue(frame.contentWindow.pdfRequest.confirm);
    const saved = frame.contentWindow.model.html;
    const html = '<div><div class="hero"><div><div><h1>Enterprise AEM</h1><p>From the PDF brief.</p></div></div></div></div>';
    await perform('set_page_content', { html }, false);
    assert.isUndefined(frame.contentWindow.pageContentRequest);
    await perform('set_page_content', { html }, true, (dialog) => {
      assert.equal(dialog.querySelector('[data-side="before"]').title, 'Current draft');
      assert.equal(dialog.querySelector('[data-side="after"]').title, 'Proposed draft');
    });
    assert.include(editor.textContent, 'Enterprise AEM');
    assert.isFalse(doc.querySelector('#save').disabled);
    assert.equal(frame.contentWindow.model.html, saved);
    await perform('undo', {});
    assert.notInclude(editor.textContent, 'Enterprise AEM');
    await perform('redo', {});
    assert.include(editor.textContent, 'Enterprise AEM');
    doc.querySelector('#save').click();
    await waitFor(() => doc.querySelector('#save').disabled);
    assert.include(frame.contentWindow.model.html, 'Enterprise AEM');
    assert.include(frame.contentWindow.model.html, 'Keep metadata');
    assert.isUndefined(frame.contentWindow.publishedContent);
    assert.isUndefined(frame.contentWindow.edsCalls);
  });

  it('does not apply an assistant page draft if the author edits during content validation', async () => {
    await connectAgent();
    sendPrompt('Compose a page.');
    await waitFor(() => frame.contentWindow.sentPrompt);
    let release;
    frame.contentWindow.pageContentGate = new Promise((resolve) => {
      release = resolve;
    });
    frame.contentWindow.agentState.actions = [{
      id: 'pdf-stale',
      name: 'set_page_content',
      args: { html: '<div><h1>Generated content</h1></div>' },
      clientId: frame.contentWindow.sentPrompt.clientId,
      page: frame.contentWindow.editorContext.page,
      revision: frame.contentWindow.model.revision,
    }];
    await answerDialog(true);
    await waitFor(() => frame.contentWindow.pageContentRequest);
    edit('Author edit wins');
    release();
    await waitFor(() => frame.contentWindow.agentActionResults?.length);
    assert.include(frame.contentWindow.agentActionResults[0].error, 'editor changed');
    assert.include(editor.textContent, 'Author edit wins');
    assert.notInclude(editor.textContent, 'Generated content');
  });

  it('confirms migration from legacy DA and uploads only the current page', async () => {
    await connectAgent();
    sendPrompt('Push only this page to DA.');
    await waitFor(() => frame.contentWindow.sentPrompt);
    frame.contentWindow.deliveryState = { file: 'index.html', revision: 'original', synced: false };
    frame.contentWindow.changeState = {
      destination: 'org/site',
      revision: 'review-revision',
      files: [{ path: 'index.html' }, { path: 'unrelated.html' }],
    };
    frame.contentWindow.agentState.actions = [{
      id: 'legacy-single-page',
      name: 'push_to_da',
      args: {},
      clientId: frame.contentWindow.sentPrompt.clientId,
      page: frame.contentWindow.sentPrompt.page,
      revision: frame.contentWindow.model.revision,
    }];
    await answerDialog(true);
    await answerDialog(true);
    await waitFor(() => frame.contentWindow.agentActionResults?.length === 1);
    assert.isUndefined(frame.contentWindow.agentActionResults[0].error);
    assert.deepEqual(frame.contentWindow.connectedContent, { org: 'org', site: 'site' });
    assert.deepEqual(frame.contentWindow.reviewedContent.paths, ['index.html']);
    assert.deepEqual(frame.contentWindow.publishedContent.paths, ['index.html']);
  });

  it('leaves the legacy DA connection unchanged when migration is declined', async () => {
    await connectAgent();
    sendPrompt('Push only this page to DA.');
    await waitFor(() => frame.contentWindow.sentPrompt);
    frame.contentWindow.deliveryState = { file: 'index.html', revision: 'original', synced: false };
    frame.contentWindow.changeState = {
      destination: 'org/site',
      revision: 'review-revision',
      files: [{ path: 'index.html' }, { path: 'unrelated.html' }],
    };
    frame.contentWindow.agentState.actions = [{
      id: 'declined-migration',
      name: 'push_to_da',
      args: {},
      clientId: frame.contentWindow.sentPrompt.clientId,
      page: frame.contentWindow.sentPrompt.page,
      revision: frame.contentWindow.model.revision,
    }];
    await answerDialog(false);
    await waitFor(() => frame.contentWindow.agentActionResults?.length === 1);
    assert.include(frame.contentWindow.agentActionResults[0].error, 'author cancelled');
    assert.isUndefined(frame.contentWindow.connectedContent);
    assert.isUndefined(frame.contentWindow.publishedContent);
  });

  it('ignores another browser’s tool action and refuses a declined live publish', async () => {
    await connectAgent();
    sendPrompt('Publish this page.');
    await waitFor(() => frame.contentWindow.sentPrompt);
    frame.contentWindow.agentState.actions = [{
      id: 'declined-live',
      name: 'publish_page',
      args: {},
      clientId: 'another-browser',
      page: frame.contentWindow.sentPrompt.page,
      revision: frame.contentWindow.model.revision,
    }];
    await new Promise((resolve) => {
      setTimeout(resolve, 600);
    });
    assert.isNull(doc.querySelector('dialog[open]'));
    assert.isUndefined(frame.contentWindow.edsCalls);
    frame.contentWindow.agentState.actions[0].clientId = frame.contentWindow.sentPrompt.clientId;
    await answerDialog(false);
    await waitFor(() => frame.contentWindow.agentActionResults?.length === 1);
    assert.include(frame.contentWindow.agentActionResults[0].error, 'author cancelled');
    assert.isUndefined(frame.contentWindow.edsCalls);
  });

  it('does not create a block after the author stops its pending confirmation', async () => {
    await connectAgent();
    sendPrompt('Create a block.');
    await waitFor(() => frame.contentWindow.sentPrompt);
    frame.contentWindow.agentState.actions = [{
      id: 'stopped-create',
      name: 'create_block',
      args: { name: 'cancelled-block' },
      clientId: frame.contentWindow.sentPrompt.clientId,
      page: frame.contentWindow.sentPrompt.page,
      revision: frame.contentWindow.model.revision,
    }];
    await waitFor(() => doc.querySelector('dialog[open] [value="confirm"]'));
    doc.querySelector('#agent-stop').click();
    await waitFor(() => frame.contentWindow.agentCancelled);
    await answerDialog(true);
    await waitFor(() => frame.contentWindow.agentActionResults?.length === 1);
    assert.include(frame.contentWindow.agentActionResults[0].error, 'no longer active');
    assert.isFalse(frame.contentWindow.blocks.some(({ name }) => name === 'cancelled-block'));
  });

  it('does not create a block after its tool request expires during confirmation', async () => {
    await connectAgent();
    sendPrompt('Create a block.');
    await waitFor(() => frame.contentWindow.sentPrompt);
    frame.contentWindow.agentState.actions = [{
      id: 'expired-create',
      name: 'create_block',
      args: { name: 'expired-block' },
      clientId: frame.contentWindow.sentPrompt.clientId,
      page: frame.contentWindow.sentPrompt.page,
      revision: frame.contentWindow.model.revision,
    }];
    await waitFor(() => doc.querySelector('dialog[open] [value="confirm"]'));
    frame.contentWindow.agentState.actions = [];
    await new Promise((resolve) => {
      setTimeout(resolve, 600);
    });
    await answerDialog(true);
    await waitFor(() => frame.contentWindow.agentActionResults?.length === 1);
    assert.include(frame.contentWindow.agentActionResults[0].error, 'no longer active');
    assert.isFalse(frame.contentWindow.blocks.some(({ name }) => name === 'expired-block'));
  });

  it('opens the AI assistant in place of the sidebar from the rail with current page context', async () => {
    let context;
    let opened = 0;
    doc.addEventListener('aem-studio:agent-open', (event) => {
      context = event.detail;
      opened += 1;
    });
    doc.querySelector('#tab-blocks').click();
    doc.querySelector('#tab-ai').click();
    assert.isFalse(doc.querySelector('#panel-ai').hidden);
    assert.isTrue(doc.querySelector('#panel-blocks').hidden);
    assert.equal(doc.querySelector('#tab-ai').getAttribute('aria-selected'), 'true');
    assert.equal(context.path, doc.querySelector('#page-path').value);
    assert.equal(context.revision, 'original');
    assert.isFalse(context.dirty);
    doc.querySelector('#tab-ai').click();
    assert.equal(opened, 1);
    assert.equal(doc.querySelector('#agent-page').textContent, context.path);
    await waitFor(() => doc.querySelector('#agent-status').textContent === '1 local agent found');
    assert.include(doc.querySelector('#agent-list').textContent, 'GitHub Copilot');
    assert.include(doc.querySelector('#agent-list').textContent, 'Install gemini');
    assert.lengthOf(doc.querySelectorAll('#agent-list button'), 1);
    assert.notInclude(doc.querySelector('#agent-list').textContent, 'Claude Code');
    doc.querySelector('#ai-heading').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.isTrue(doc.querySelector('#panel-ai').hidden);
    assert.isFalse(doc.querySelector('#panel-blocks').hidden);
    assert.equal(doc.activeElement.id, 'tab-blocks');
    edit('Agent context keeps unsaved work');
    doc.querySelector('#tab-ai').click();
    assert.isTrue(context.dirty);
    assert.equal(editor.querySelector('p').textContent, 'Agent context keeps unsaved work');
    doc.querySelector('#ai-close').click();
    assert.isTrue(doc.querySelector('#panel-ai').hidden);
    assert.equal(doc.querySelector('#tab-blocks').getAttribute('aria-selected'), 'true');
  });

  it('handles agent discovery failures and refreshes the actual local inventory', async () => {
    frame.contentWindow.agentFailure = true;
    doc.querySelector('#tab-ai').click();
    await waitFor(() => doc.querySelector('#agent-status').textContent === 'Discovery unavailable');
    assert.include(doc.querySelector('#agent-list').textContent, 'Discovery failed');
    frame.contentWindow.agentFailure = false;
    frame.contentWindow.agents = [];
    doc.querySelector('#agent-refresh').click();
    await waitFor(() => doc.querySelector('#agent-status').textContent === '0 local agents found');
    assert.include(doc.querySelector('#agent-list').textContent, 'No supported CLI found');
    assert.isFalse(doc.querySelector('#agent-refresh').disabled);
  });

  it('sends a real conversation request and refreshes the authored page for follow-ups', async () => {
    await connectAgent();
    assert.include(doc.querySelector('#agent-connection').textContent, 'GitHub Copilot · Ready');
    assert.isTrue(doc.querySelector('#agent-workspace').hidden);
    assert.isFalse(doc.querySelector('#agent-suggestions').hidden);
    assert.equal(frame.contentWindow.localStorage.getItem('aem-studio-agent'), 'copilot');
    sendPrompt('Change the heading');
    await waitFor(() => frame.contentWindow.sentPrompt);
    assert.equal(frame.contentWindow.sentPrompt.text, 'Change the heading');
    assert.equal(frame.contentWindow.sentPrompt.page, doc.querySelector('#page-path').value);
    await waitFor(() => doc.querySelector('#agent-log').textContent.includes('Changed the page'));
    assert.isNull(doc.querySelector('#agent-log img'));
    assert.isTrue(doc.querySelector('#agent-suggestions').hidden);
    assert.isFalse(doc.querySelector('#agent-stop').hidden);
    assert.isTrue(doc.querySelector('#agent-send').hidden);
    assert.equal(doc.querySelector('#agent-prompt').value, '');
    frame.contentWindow.agentState.events.push({
      sequence: 3, type: 'assistant', text: '\n\n**Done.** See `content/index.html`:\n- heading\n- [docs](javascript:alert(1))',
    }, {
      sequence: 4, id: 'tool:1', type: 'tool', title: 'Edit page', kind: 'edit', status: 'in_progress', files: ['content/index.html'],
    });
    await waitFor(() => doc.querySelector('#agent-log .tool'));
    const reply = doc.querySelector('#agent-log .msg-agent .msg-body');
    assert.equal(reply.querySelector('strong').textContent, 'Done.');
    assert.equal(reply.querySelector('code').textContent, 'content/index.html');
    assert.equal(reply.querySelector('li').textContent, 'heading');
    assert.isNull(reply.querySelector('a'));
    assert.equal(doc.querySelector('#agent-log .tool').dataset.status, 'in_progress');
    frame.contentWindow.agentState.events.push({
      sequence: 5, id: 'tool:1', type: 'tool', title: 'Edit page', kind: 'edit', status: 'completed', files: ['content/index.html'],
    }, {
      sequence: 6, type: 'turn', text: 'Turn complete.', stopReason: 'end_turn', files: ['content/index.html'],
    });
    frame.contentWindow.model = { html: '<main><div><h1>Agent updated page</h1></div></main>', revision: 'agent-edit' };
    frame.contentWindow.agentState.state = 'ready';
    frame.contentWindow.agentState.turn = 1;
    await waitFor(() => doc.querySelector('#document').contentDocument.querySelector('h1')?.textContent === 'Agent updated page');
    assert.lengthOf(doc.querySelectorAll('#agent-log .tool'), 1);
    assert.equal(doc.querySelector('#agent-log .tool').dataset.status, 'completed');
    assert.include(doc.querySelector('#agent-log .turn-card').textContent, 'content/index.html');
    assert.isTrue(doc.querySelector('#save').disabled);
    assert.isFalse(doc.querySelector('#agent-send').disabled);
    sendPrompt('Make it shorter');
    await waitFor(() => frame.contentWindow.sentPrompt.text === 'Make it shorter');
    doc.querySelector('#agent-disconnect').click();
    await waitFor(() => doc.querySelector('#agent-connection').textContent === 'Not connected');
    assert.isFalse(doc.querySelector('#agent-ended').hidden);
    assert.isTrue(doc.querySelector('#agent-form').hidden);
    doc.querySelector('#agent-choose').click();
    await waitFor(() => !doc.querySelector('#agent-workspace').hidden
      && doc.querySelector('#agent-list').textContent.includes('Last used'));
    assert.isTrue(doc.querySelector('#agent-conversation').hidden);
  });

  it('sends the selected block as context unless the author excludes it', async () => {
    await connectAgent();
    const chip = doc.querySelector('#agent-selection');
    assert.isTrue(chip.hidden);
    doc.querySelector('#outline .select').click();
    await waitFor(() => !chip.hidden);
    assert.include(chip.textContent.toLowerCase(), 'section 1');
    sendPrompt('Tighten this');
    await waitFor(() => frame.contentWindow.sentPrompt);
    assert.equal(frame.contentWindow.sentPrompt.selection.section, 1);
    frame.contentWindow.agentState.state = 'ready';
    frame.contentWindow.agentState.turn = 1;
    await waitFor(() => !doc.querySelector('#agent-send').disabled && !doc.querySelector('#agent-send').hidden);
    doc.querySelector('#outline .select').click();
    await waitFor(() => !chip.hidden);
    chip.click();
    assert.equal(chip.getAttribute('aria-pressed'), 'false');
    sendPrompt('Ignore the selection');
    await waitFor(() => frame.contentWindow.sentPrompt.text === 'Ignore the selection');
    assert.isUndefined(frame.contentWindow.sentPrompt.selection);
  });

  it('fills or sends quick prompts and stops a running turn', async () => {
    await connectAgent();
    const buttons = [...doc.querySelectorAll('#agent-suggestions button:not([data-action])')];
    assert.deepEqual(buttons.map((button) => button.textContent), ['Create page from PDF', 'Create a block', "Improve this section's copy", 'Generate alt text', 'Check accessibility', 'Translate page']);
    buttons[0].click();
    assert.include(doc.querySelector('#agent-prompt').value, 'PDF path: ');
    buttons[1].click();
    assert.equal(doc.querySelector('#agent-prompt').value, 'Create a new block for this project called ');
    assert.isUndefined(frame.contentWindow.sentPrompt);
    buttons[3].click();
    await waitFor(() => frame.contentWindow.sentPrompt);
    assert.include(frame.contentWindow.sentPrompt.text, 'alt text');
    await waitFor(() => !doc.querySelector('#agent-stop').hidden);
    doc.querySelector('#agent-stop').click();
    await waitFor(() => frame.contentWindow.agentCancelled);
    await waitFor(() => doc.querySelector('#agent-stop').disabled
      && doc.querySelector('#agent-connection').textContent.includes('Stopping'));
  });

  it('requires explicit tool approval and preserves dirty editor text after an agent turn', async () => {
    await connectAgent();
    edit('Keep unsaved browser work');
    frame.contentWindow.agentState.permissions = [{
      id: 'approval-1',
      tool: {
        kind: 'edit',
        title: 'Update page content',
        rawInput: { path: 'content/index.html', diff: '-<h2>Old</h2>\n+<h2>Launch locally</h2>' },
      },
      options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    }];
    await waitFor(() => doc.querySelector('#agent-permissions button'));
    assert.include(doc.querySelector('#agent-connection').textContent, 'Awaiting your approval');
    assert.isTrue(doc.querySelector('#agent-send').disabled);
    assert.equal(doc.querySelector('#agent-permissions code').textContent, 'content/index.html');
    const diff = doc.querySelector('[aria-label="Proposed file changes"]');
    assert.deepEqual([...diff.children].map((line) => line.dataset.kind), ['removed', 'added']);
    assert.equal(diff.textContent, '-<h2>Old</h2>+<h2>Launch locally</h2>');
    assert.isNull(doc.querySelector('#agent-permissions h2'));
    assert.include(doc.querySelector('#agent-permissions details').textContent, '"kind": "edit"');
    assert.isFalse(doc.querySelector('#agent-permissions details').open);
    assert.isUndefined(frame.contentWindow.agentApproval);
    doc.querySelector('#agent-permissions [data-approval="allow"]').dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true,
    }));
    await waitFor(() => frame.contentWindow.agentApproval);
    assert.equal(frame.contentWindow.agentApproval.optionId, 'once');
    frame.contentWindow.agentState.permissions = [{
      id: 'approval-2',
      tool: {
        kind: 'edit',
        title: 'Write block',
        content: [{
          type: 'diff', path: 'blocks/hero/hero.css', oldText: 'a\nb', newText: 'a\nc',
        }],
      },
      options: [{ optionId: 'reject', kind: 'reject_once' }],
    }];
    await waitFor(() => doc.querySelector('#agent-permissions code')?.textContent === 'blocks/hero/hero.css');
    assert.deepEqual([...doc.querySelectorAll('.diff-line')].map((line) => `${line.dataset.kind}:${line.textContent}`), ['same:a', 'removed:b', 'added:c']);
    assert.isNull(doc.querySelector('[data-approval="allow"]'));
    doc.querySelector('[data-approval="deny"]').click();
    await waitFor(() => frame.contentWindow.agentApproval.optionId === 'reject');
    frame.contentWindow.agentState.permissions = [{
      id: 'approval-3',
      tool: { kind: 'execute', rawInput: { command: 'node --version' } },
      options: [{ optionId: 'run', kind: 'allow_once' }],
    }];
    await waitFor(() => doc.querySelector('[aria-label="Command to run"]'));
    assert.equal(doc.querySelector('[aria-label="Command to run"]').textContent, '$ node --version');
    doc.querySelector('[data-approval="deny"]').click();
    await waitFor(() => frame.contentWindow.agentApproval.optionId === null);
    frame.contentWindow.agentState.turn = 1;
    await waitFor(() => doc.querySelector('#status').textContent.includes('unsaved edits are preserved'));
    assert.equal(editor.querySelector('p').textContent, 'Keep unsaved browser work');
    doc.querySelector('#agent-disconnect').click();
  });

  it('turns on auto-approve from an approval card or the switch and remembers it', async () => {
    await connectAgent();
    const auto = doc.querySelector('#agent-auto');
    assert.isFalse(auto.checked);
    assert.isFalse(auto.disabled);
    frame.contentWindow.agentState.permissions = [{
      id: 'approval-1',
      tool: { kind: 'execute', rawInput: { command: 'npm run lint' } },
      options: [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }],
    }];
    await waitFor(() => doc.querySelector('[data-approval="all"]'));
    doc.querySelector('[data-approval="all"]').click();
    await waitFor(() => frame.contentWindow.agentAuto === true);
    await waitFor(() => !doc.querySelector('#agent-permissions button'));
    assert.isTrue(auto.checked);
    assert.include(doc.querySelector('#agent-connection').textContent, 'Auto-approve on');
    assert.equal(frame.contentWindow.localStorage.getItem('aem-studio-ai-auto'), 'true');
    frame.contentWindow.agentState.events.push({
      sequence: 1, id: 'tool:x', type: 'tool', title: 'Run lint', kind: 'execute', status: 'completed', files: [], autoApproved: true,
    });
    await waitFor(() => doc.querySelector('#agent-log .tool-auto'));
    auto.checked = false;
    auto.dispatchEvent(new Event('change'));
    await waitFor(() => frame.contentWindow.agentAuto === false);
    assert.equal(frame.contentWindow.localStorage.getItem('aem-studio-ai-auto'), 'false');
    doc.querySelector('#agent-disconnect').click();
    await waitFor(() => doc.querySelector('#agent-connection').textContent === 'Not connected');
    assert.isTrue(auto.disabled);
    frame.contentWindow.localStorage.setItem('aem-studio-ai-auto', 'true');
    frame.contentWindow.agentAuto = undefined;
    doc.querySelector('#agent-reconnect').click();
    await waitFor(() => frame.contentWindow.agentAuto === true && auto.checked);
  });

  it('hands the conversation off to a terminal with the session ID and resume command', async () => {
    const copied = [];
    Object.defineProperty(frame.contentWindow.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { copied.push(text); } },
    });
    await connectAgent();
    const button = doc.querySelector('#agent-terminal');
    await waitFor(() => !button.hidden);
    sendPrompt('Change the heading');
    await waitFor(() => doc.querySelector('#agent-log').textContent.includes('Changed the page'));
    button.click();
    const dialog = doc.querySelector('.handoff-dialog');
    assert.isTrue(dialog.open);
    assert.include(dialog.textContent, 'Continue in your terminal');
    assert.equal(dialog.querySelector('pre').textContent, 'cd /sites/demo && copilot --resume ses-42');
    assert.equal(dialog.querySelector('code.handoff-value').textContent, 'ses-42');
    assert.include(dialog.querySelector('.handoff-note').textContent, 'still working');
    dialog.querySelector('[aria-label="Copy session id"]').click();
    await waitFor(() => copied.includes('ses-42'));
    const primary = dialog.querySelector('.dialog-actions .primary');
    assert.equal(primary.textContent, 'Copy and hand off');
    primary.click();
    await waitFor(() => !dialog.open);
    assert.equal(copied.at(-1), 'cd /sites/demo && copilot --resume ses-42');
    assert.equal(doc.querySelector('#agent-connection').textContent, 'Not connected');
    assert.include(doc.querySelector('#status').textContent, 'Paste it into a terminal');
    const ended = doc.querySelector('#agent-terminal-ended');
    assert.isFalse(doc.querySelector('#agent-ended').hidden);
    assert.isFalse(ended.hidden);
    ended.click();
    assert.isTrue(dialog.open);
    assert.isNull(dialog.querySelector('.handoff-note'));
    assert.equal(dialog.querySelector('.dialog-actions .primary').textContent, 'Copy command');
    assert.isTrue(button.hidden);
    dialog.querySelector('.dialog-actions button:not(.primary)').click();
    assert.isFalse(dialog.open);
    await waitFor(() => doc.activeElement === ended);
    doc.querySelector('#agent-choose').click();
    assert.isTrue(ended.hidden);
  });

  it('hides the terminal handoff for agents without a resumable session', async () => {
    await connectAgent();
    frame.contentWindow.agentState.handoff = null;
    await waitFor(() => doc.querySelector('#agent-terminal').hidden);
  });

  async function sketchBlock(name) {
    doc.querySelector('#agent-draw').click();
    const dialog = doc.querySelector('.draw-dialog');
    await waitFor(() => dialog.open);
    const canvas = dialog.querySelector('canvas');
    const bounds = canvas.getBoundingClientRect();
    const at = (type, x, y) => canvas.dispatchEvent(new frame.contentWindow.PointerEvent(type, {
      bubbles: true, button: 0, pointerId: 1, clientX: bounds.left + x, clientY: bounds.top + y,
    }));
    at('pointerdown', 20, 20);
    at('pointermove', 200, 120);
    at('pointerup', 200, 120);
    const input = dialog.querySelector('input[name="name"]');
    input.value = name;
    input.dispatchEvent(new Event('input'));
    dialog.querySelector('[type="submit"]').click();
    await waitFor(() => frame.contentWindow.drawRequest?.name === name);
    return dialog;
  }

  function finishDrawing(name, sequence) {
    Object.assign(frame.contentWindow.agentState, { state: 'ready', draft: null, turn: frame.contentWindow.agentState.turn + 1 });
    frame.contentWindow.agentState.events.push({
      sequence, type: 'turn', text: 'Turn complete.', stopReason: 'end_turn', files: [`blocks/${name}/${name}.js`], draft: name,
    });
  }

  it('draws a block in the AI panel, then accepts the agent\'s draft into Blocks', async () => {
    await connectAgent();
    const draw = doc.querySelector('#agent-draw');
    await waitFor(() => !draw.hidden);
    assert.exists(doc.querySelector('#agent-suggestions [data-action="draw"]:not([hidden])'));
    await sketchBlock('promo');
    const request = frame.contentWindow.drawRequest;
    assert.match(request.image, /^iVBORw0KGgo/);
    assert.equal(request.page, doc.querySelector('#page-path').value);
    assert.isTrue(request.theme);
    await waitFor(() => doc.querySelector('#agent-log .msg-sketch'));
    assert.equal(doc.querySelector('#agent-log .msg-sketch').getAttribute('src'), `data:image/png;base64,${request.image}`);
    assert.isTrue(draw.disabled);
    finishDrawing('promo', 2);
    const review = doc.querySelector('.draft-review');
    await waitFor(() => review.open);
    assert.include(review.querySelector('h2').textContent, 'Promo');
    const frameUrl = new URL(review.querySelector('iframe').src);
    assert.equal(frameUrl.pathname, '/.aem/cli/studio/developer/playground');
    assert.equal(frameUrl.searchParams.get('name'), 'promo');
    review.querySelector('[aria-label="Mobile"]').click();
    assert.equal(review.querySelector('.draft-stage').dataset.width, '390');
    frame.contentWindow.draftFailure = 'The agent did not create blocks/promo/promo.js.';
    review.querySelector('.dialog-actions .primary').click();
    await waitFor(() => review.querySelector('.draft-review-status').dataset.error === 'true');
    assert.include(review.querySelector('.draft-review-status').textContent, 'did not create');
    frame.contentWindow.draftFailure = null;
    review.querySelector('.dialog-actions .primary').click();
    await waitFor(() => !review.open);
    assert.equal(frame.contentWindow.draftDecision, '/.aem/cli/studio/agent/draft/promo/accept');
    const controls = doc.querySelector('#agent-log .draft-controls');
    assert.equal(controls.dataset.status, 'accepted');
    assert.include(controls.textContent, 'Open Blocks');
    assert.include(doc.querySelector('#status').textContent, 'Added Promo to Blocks');
    controls.querySelector('button').click();
    assert.equal(doc.querySelector('#tab-blocks').getAttribute('aria-selected'), 'true');
  });

  it('discards a drawn block only after confirmation, and can review it again later', async () => {
    await connectAgent();
    await waitFor(() => !doc.querySelector('#agent-draw').hidden);
    await sketchBlock('teaser');
    finishDrawing('teaser', 2);
    const review = doc.querySelector('.draft-review');
    await waitFor(() => review.open);
    const closed = new Promise((resolve) => {
      review.addEventListener('close', resolve, { once: true });
    });
    review.querySelector('.dialog-actions button:not(.primary):not(.draft-discard)').click();
    await closed;
    const controls = doc.querySelector('#agent-log .draft-controls');
    assert.equal(controls.dataset.status, 'pending');
    controls.querySelector('button').click();
    await waitFor(() => review.open);
    review.querySelector('.draft-discard').click();
    await answerDialog(false);
    assert.isTrue(review.open);
    assert.isUndefined(frame.contentWindow.draftDecision);
    review.querySelector('.draft-discard').click();
    await answerDialog(true);
    await waitFor(() => !review.open);
    assert.equal(frame.contentWindow.draftDecision, '/.aem/cli/studio/agent/draft/teaser/discard');
    assert.equal(controls.dataset.status, 'discarded');
    assert.isTrue(controls.querySelector('button').hidden);
  });

  it('hides drawing for agents that cannot read images', async () => {
    frame.contentWindow.agentImages = false;
    await connectAgent();
    assert.isTrue(doc.querySelector('#agent-draw').hidden);
    assert.isTrue(doc.querySelector('#agent-suggestions [data-action="draw"]').hidden);
  });

  it('discovers agent-created blocks and pages without replacing unsaved browser content', async () => {
    await connectAgent();
    edit('Keep my draft while the catalog refreshes');
    frame.contentWindow.blocks.push({
      name: 'workflow-spotlight',
      title: 'Workflow Spotlight',
      description: 'Created by the agent',
      inProject: true,
      inCollection: false,
      system: false,
      usage: [],
    });
    frame.contentWindow.pages.push({ path: '/agent-created', title: 'Agent-created content' });
    frame.contentWindow.pages[0].title = 'Updated page title';
    frame.contentWindow.agentState.turn = 1;
    await waitFor(() => doc.querySelector('[data-name="workflow-spotlight"]')
      && doc.querySelector('#page-list [title*="Agent-created content"]'));
    assert.exists(doc.querySelector('#page-list [title*="Updated page title"]'));
    assert.equal(editor.querySelector('p').textContent, 'Keep my draft while the catalog refreshes');
    assert.isFalse(doc.querySelector('#save').disabled);
    frame.contentWindow.pages[0].title = 'Partial changes after stopping';
    doc.querySelector('#agent-disconnect').click();
    await waitFor(() => doc.querySelector('#page-list [title*="Partial changes after stopping"]'));
  });

  it('does not revive a disconnected conversation when an older poll returns late', async () => {
    await connectAgent();
    frame.contentWindow.holdAgentState = true;
    await waitFor(() => frame.contentWindow.releaseAgentState);
    doc.querySelector('#agent-disconnect').click();
    await waitFor(() => doc.querySelector('#agent-connection').textContent === 'Not connected');
    frame.contentWindow.releaseAgentState();
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    assert.equal(doc.querySelector('#agent-connection').textContent, 'Not connected');
    assert.isTrue(doc.querySelector('#agent-send').disabled);
  });

  it('reopens the assistant after reload and restores the running conversation', async () => {
    frame.contentWindow.localStorage.setItem('aem-studio-ai-open', 'true');
    window.presetAgentState = {
      state: 'ready',
      agent: 'copilot',
      turn: 2,
      sequence: 2,
      events: [{ sequence: 1, type: 'user', text: 'Earlier request' }, { sequence: 2, type: 'assistant', text: 'Earlier reply' }],
      permissions: [],
    };
    frame.contentWindow.location.reload();
    try {
      await waitFor(() => frame.contentDocument.querySelector('#agent-log')?.textContent.includes('Earlier reply'));
    } finally {
      delete window.presetAgentState;
    }
    doc = frame.contentDocument;
    assert.isFalse(doc.querySelector('#panel-ai').hidden);
    assert.equal(doc.querySelector('#tab-ai').getAttribute('aria-selected'), 'true');
    assert.isTrue(doc.querySelector('#agent-suggestions').hidden);
    assert.include(doc.querySelector('#agent-connection').textContent, 'Ready');
  });
});
