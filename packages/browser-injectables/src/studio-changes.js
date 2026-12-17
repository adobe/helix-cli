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
import { createContentComparison } from './studio-comparison.js';
import { icon } from './studio-icons.js';
import { createEdsActions } from './studio-eds.js';
import { reviewDaContent } from './studio-da-conflicts.js';

function fileTree(files, renderFile, expanded, target) {
  const root = { folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split('/');
    let node = root;
    let folderPath = '';
    for (const name of parts.slice(0, -1)) {
      folderPath += `${name}/`;
      if (!node.folders.has(name)) {
        node.folders.set(name, {
          folders: new Map(), files: [], path: folderPath, count: 0,
        });
      }
      node = node.folders.get(name);
      node.count += 1;
    }
    node.files.push(file);
  }
  const compare = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const render = (node) => {
    const list = document.createElement('ul');
    list.className = 'tree-children';
    for (const [name, folder] of [...node.folders].sort(([a], [b]) => compare(a, b))) {
      const item = document.createElement('li');
      item.className = 'change-folder';
      const details = document.createElement('details');
      const key = `${target}:${folder.path}`;
      details.dataset.changeFolder = key;
      details.open = expanded.get(key) ?? true;
      const summary = document.createElement('summary');
      summary.className = 'tree-row';
      summary.title = folder.path;
      const chevron = icon('chevron-right');
      chevron.classList.add('tree-chevron');
      const label = document.createElement('span');
      label.className = 'tree-name';
      label.textContent = name;
      const count = document.createElement('span');
      count.className = 'badge tree-count';
      count.textContent = folder.count;
      count.setAttribute('aria-label', `${folder.count} changed files`);
      summary.append(chevron, icon('folder'), label, count);
      details.append(summary, render(folder));
      item.append(details);
      list.append(item);
    }
    for (const file of node.files.sort((a, b) => compare(a.path, b.path))) {
      list.append(renderFile(file));
    }
    return list;
  };
  const tree = render(root);
  tree.className = 'change-files studio-tree';
  tree.setAttribute('aria-label', `${target === 'code' ? 'Code' : 'Content'} changed files`);
  return tree;
}

// eslint-disable-next-line import/prefer-default-export
export function initChanges(studio) {
  const panel = document.querySelector('#panel-changes');
  if (!panel) {
    return;
  }
  const list = panel.querySelector('#changes-list');
  const refreshButton = panel.querySelector('#changes-refresh');
  const diff = panel.querySelector('#changes-diff');
  const message = panel.querySelector('#changes-message');
  const messageLabel = message.closest('label') || message;
  messageLabel.remove();
  const comparison = createContentComparison(studio, (file) => {
    const checkbox = [...panel.querySelectorAll('[data-da-file]')]
      .find((input) => input.dataset.daFile === file);
    const review = panel.querySelector('[data-da-action="review"]');
    if (!checkbox || !review) {
      studio.message('Connect DA publishing in Changes before reviewing its source.', true);
      return;
    }
    if (!checkbox.checked) {
      checkbox.click();
    }
    if (review.disabled) {
      studio.message('Save your document and finish Adobe sign-in before reviewing DA source.', true);
      return;
    }
    review.click();
  });
  const expanded = new Map();
  const activeFiles = new Map();
  let codeFiles = [];
  const markCurrent = (target, path) => {
    activeFiles.set(target, path);
    for (const row of list.querySelectorAll(`#changes-${target} .change-file`)) {
      const button = row.querySelector('[data-change-path]');
      const current = button.dataset.changePath === path;
      row.toggleAttribute('data-current', current);
      if (current) {
        button.setAttribute('aria-current', 'true');
      } else {
        button.removeAttribute('aria-current');
      }
    }
    if (target === 'code') {
      const current = panel.querySelector('#changes-code [data-code-editor]');
      if (current) {
        // eslint-disable-next-line no-use-before-define
        current.replaceWith(editorDropdown(path));
      }
    }
  };
  const selectedContent = new Set();
  let selectionInitialized = false;
  let revealSelection = false;
  let authExpanded = false;
  let progress = '';
  const tabs = document.createElement('div');
  tabs.className = 'changes-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Change type');
  list.before(tabs);
  let busy = false;
  let generation = 0;
  let diffGeneration = 0;
  let activeTab = 'content';
  let authentication = {};
  let authBusy = false;
  let authTimer;
  let authWindow;

  const selectTab = (target) => {
    activeTab = target;
    for (const tab of tabs.children) {
      const active = tab.dataset.changesTarget === target;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const section of list.children) {
      section.hidden = section.id !== `changes-${target}`;
    }
    const selected = activeFiles.get('content')
      || list.querySelector('[data-da-file]:checked')?.dataset.daFile;
    if (target === 'content' && selected) {
      markCurrent(target, selected);
      comparison?.show(selected);
    } else if (document.querySelector('.workspace')?.classList.contains('reviewing-changes')) {
      comparison?.empty();
    }
  };
  for (const [target, title] of [['content', 'Content'], ['code', 'Code']]) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = `changes-tab-${target}`;
    tab.dataset.changesTarget = target;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-label', title);
    tab.setAttribute('aria-controls', `changes-${target}`);
    tab.append(document.createTextNode(title), document.createElement('span'));
    tab.lastChild.className = 'badge';
    tab.lastChild.setAttribute('aria-hidden', 'true');
    tab.addEventListener('click', () => selectTab(target));
    tabs.append(tab);
  }
  selectTab(activeTab);
  tabs.addEventListener('keydown', (event) => {
    const keys = {
      ArrowLeft: 1, ArrowRight: 1, Home: 0, End: 1,
    };
    if (!(event.key in keys)) {
      return;
    }
    event.preventDefault();
    const index = event.key.startsWith('Arrow')
      ? 1 - [...tabs.children].findIndex((tab) => tab === event.target) : keys[event.key];
    tabs.children[index].click();
    tabs.children[index].focus();
  });

  const hint = (text) => {
    const element = document.createElement('p');
    element.className = 'hint';
    element.textContent = text;
    return element;
  };
  const editorDropdown = (file) => {
    const selected = codeFiles.find((entry) => entry.path === file);
    const unavailable = !selected || selected.status === 'deleted';
    const dropdown = document.createElement('details');
    dropdown.className = 'changes-editor';
    dropdown.dataset.codeEditor = '';
    const summary = document.createElement('summary');
    summary.className = 'icon-button';
    summary.append(icon('code'), icon('chevron-right'));
    summary.setAttribute('aria-label', file ? `Open ${file} in a local editor` : 'Open selected code file in a local editor');
    summary.setAttribute('aria-disabled', String(unavailable));
    summary.title = `Open ${file} in an installed local application`;
    if (unavailable) {
      summary.title = selected ? 'Deleted files cannot be opened.' : 'Select a code file first.';
    }
    if (unavailable) {
      summary.tabIndex = -1;
    }
    summary.addEventListener('click', (event) => {
      if (unavailable) {
        event.preventDefault();
      }
    });
    const menu = document.createElement('div');
    menu.className = 'changes-editor-options';
    const status = hint(unavailable ? summary.title : 'Loading local editor links…');
    status.setAttribute('role', 'status');
    menu.append(status);
    dropdown.append(summary, menu);
    dropdown.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && dropdown.open) {
        event.preventDefault();
        event.stopPropagation();
        dropdown.open = false;
        summary.focus();
      }
    });
    let loading = false;
    dropdown.addEventListener('toggle', async () => {
      if (!dropdown.open || unavailable || loading) {
        return;
      }
      loading = true;
      menu.replaceChildren(status);
      status.textContent = 'Loading local editor links…';
      try {
        const result = await studio.mutate(`${studio.route}/changes/editors`, 'POST', { path: file });
        if (!dropdown.isConnected) {
          return;
        }
        status.textContent = 'Requires the editor installed on this computer. Your browser may ask permission.';
        for (const editor of result.editors) {
          if (!/^(vscode|cursor|zed):\/\/file\//.test(editor.url)) {
            throw new Error('Unsupported local editor link.');
          }
          const link = document.createElement('a');
          link.href = editor.url;
          link.append(icon('code'), document.createTextNode(editor.name));
          link.addEventListener('click', () => {
            dropdown.open = false;
          });
          menu.append(link);
        }
      } catch (error) {
        menu.replaceChildren(status);
        status.textContent = error.message;
      } finally {
        loading = false;
      }
    });
    return dropdown;
  };
  const selectedPaths = () => [...panel.querySelectorAll('[data-da-file]:checked')]
    .map((input) => input.dataset.daFile);
  const updateDraft = () => {
    comparison?.updateDraft();
    panel.querySelector('#changes-draft').hidden = !studio.dirty;
    const publish = panel.querySelector('[data-publish="content"]');
    if (publish) {
      publish.disabled = busy || authBusy || authentication.state === 'waiting'
        || studio.dirty || publish.dataset.available !== 'true';
    }
    const review = panel.querySelector('[data-da-action="review"]');
    if (review) {
      review.disabled = busy || authBusy || authentication.state === 'waiting'
        || studio.dirty || !selectedPaths().length;
      const ready = publish?.dataset.available === 'true';
      review.classList.toggle('primary', !ready);
      review.classList.toggle('quiet', ready);
      publish?.classList.toggle('primary', ready);
      const summary = panel.querySelector('[data-review-status]');
      const count = selectedPaths().length;
      summary.dataset.ready = String(ready && !studio.dirty);
      if (progress) {
        summary.textContent = progress;
      } else if (studio.dirty) {
        summary.textContent = 'Save your document to continue.';
      } else if (!count) {
        summary.textContent = 'Select files to review.';
      } else if (Number(review.dataset.conflicts)) {
        summary.textContent = `${review.dataset.conflicts} DA conflict(s) · resolve before pushing`;
      } else {
        summary.textContent = `${count} ${count === 1 ? 'file' : 'files'} selected · ${ready ? 'reviewed and ready' : 'review required'}`;
      }
    }
    panel.querySelectorAll('[data-da-file]').forEach((input) => {
      input.toggleAttribute('disabled', busy || authBusy || authentication.state === 'waiting');
    });
    const authControl = panel.querySelector('[data-da-auth]');
    if (authControl) {
      authControl.disabled = busy || authBusy || authentication.method === 'api-token';
    }
  };
  const selectionOf = (group, publish) => () => {
    const selected = selectedPaths();
    selectedContent.clear();
    selected.forEach((file) => selectedContent.add(file));
    const same = JSON.stringify(selected.slice().sort())
      === JSON.stringify(group.reviewed.slice().sort());
    publish.setAttribute('data-available', String(group.canPublish && same && selected.length > 0));
    publish.toggleAttribute('disabled', busy || authBusy || authentication.state === 'waiting'
      || studio.dirty || !group.canPublish || !same || !selected.length);
    updateDraft();
  };
  const renderAuth = () => {
    const region = panel.querySelector('.changes-auth');
    if (!region) {
      return;
    }
    const waiting = authentication.state === 'waiting';
    const text = hint(authentication.message || (authentication.authenticated
      ? `DA credentials available${authentication.method === 'api-token' ? ' from AEM_DA_TOKEN' : ''}.`
      : 'Sign in with Adobe, or configure AEM_DA_TOKEN on the server.'));
    text.setAttribute('role', 'status');
    const control = document.createElement('button');
    control.type = 'button';
    control.dataset.daAuth = waiting ? 'cancel' : 'signin';
    control.textContent = waiting ? 'Cancel sign-in' : 'Sign in with Adobe';
    if (!waiting && authentication.authenticated) {
      control.textContent = 'Switch Adobe account';
    }
    control.className = 'quiet';
    control.disabled = busy || authBusy || authentication.method === 'api-token';
    control.hidden = authentication.method === 'api-token';
    control.addEventListener('click', async () => {
      if (authBusy) {
        return;
      }
      if (!waiting) {
        authWindow = window.open('about:blank', '_blank', 'popup,width=600,height=760');
        if (authWindow) {
          authWindow.document.title = 'Adobe sign-in';
          authWindow.document.body.textContent = 'Opening Adobe sign-in…';
        }
      }
      authBusy = true;
      renderAuth();
      updateDraft();
      try {
        const action = waiting ? '/cancel' : '';
        authentication = await studio.mutate(
          `${studio.route}/changes/content/auth${action}`,
          'POST',
          waiting ? {} : { openBrowser: !authWindow, page: studio.pagePath || '/' },
        );
        if (!waiting && authWindow && authentication.state === 'waiting' && authentication.loginUrl) {
          authWindow.location.replace(authentication.loginUrl);
        } else {
          authWindow?.close();
          authWindow = null;
        }
      } catch (error) {
        authWindow?.close();
        authWindow = null;
        studio.message(error.message, true);
      } finally {
        authBusy = false;
        // eslint-disable-next-line no-use-before-define
        refresh();
      }
    });
    const account = document.createElement('details');
    account.className = 'changes-account';
    account.open = waiting || !authentication.authenticated || authExpanded;
    const accountSummary = document.createElement('summary');
    accountSummary.textContent = authentication.authenticated ? 'Adobe account · Signed in' : 'Adobe account · Sign in required';
    if (authentication.method === 'api-token') {
      accountSummary.textContent = 'DA API token · Configured';
    }
    accountSummary.dataset.authenticated = String(!!authentication.authenticated);
    accountSummary.addEventListener('click', () => {
      authExpanded = !account.open;
    });
    if (waiting) {
      accountSummary.textContent = 'Adobe sign-in · Waiting…';
    }
    const accountBody = document.createElement('div');
    accountBody.append(text, control);
    if (!waiting && authentication.authenticated && authentication.method !== 'api-token') {
      const signout = document.createElement('button');
      signout.type = 'button';
      signout.className = 'quiet';
      signout.dataset.daAuth = 'signout';
      signout.textContent = 'Sign out of Studio';
      signout.disabled = busy || authBusy;
      signout.addEventListener('click', async () => {
        if (busy || authBusy || !await studio.confirm({
          title: 'Sign out of Adobe in Studio?',
          description: 'Remove this project’s cached DA credentials for the active DA environment. Your pages and DA connection stay intact. Other Adobe apps remain signed in. The next sign-in requests Adobe login again; your organization’s SSO may still sign you in automatically.',
          confirmLabel: 'Sign out',
        }) || busy || authBusy) {
          return;
        }
        authBusy = true;
        renderAuth();
        updateDraft();
        try {
          authentication = await studio.mutate(`${studio.route}/changes/content/auth/signout`, 'POST', {
            confirm: true,
          });
          authExpanded = true;
          studio.message(authentication.message);
        } catch (error) {
          studio.message(error.message, true);
        } finally {
          authBusy = false;
          // eslint-disable-next-line no-use-before-define
          refresh();
        }
      });
      accountBody.append(signout);
    }
    account.append(accountSummary, accountBody);
    region.replaceChildren(account);
    if (waiting && authentication.loginUrl) {
      const link = document.createElement('a');
      link.href = authentication.loginUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Open Adobe sign-in';
      accountBody.append(link);
    }
    panel.querySelector('[data-da-action="connect"]')?.toggleAttribute(
      'disabled',
      busy || authBusy || waiting,
    );
    updateDraft();
  };
  const pollAuth = () => {
    clearTimeout(authTimer);
    if (authentication.state !== 'waiting') {
      authWindow?.close();
      authWindow = null;
      return;
    }
    authTimer = setTimeout(async () => {
      if (!panel.isConnected) {
        return;
      }
      try {
        const previous = JSON.stringify(authentication);
        authentication = await studio.request(`${studio.route}/changes/content/auth`);
        if (JSON.stringify(authentication) !== previous) {
          renderAuth();
        }
        if (authentication.state !== 'waiting') {
          // eslint-disable-next-line no-use-before-define
          refresh();
          return;
        }
      } catch (error) {
        studio.message(error.message, true);
      }
      pollAuth();
    }, 1000);
  };
  const connectGroup = (input, control) => async () => {
    if (busy) {
      return;
    }
    const [org, site, extra] = input.value.trim().split('/');
    if (!org || !site || extra) {
      input.setCustomValidity('Enter organization/site.');
      input.reportValidity();
      return;
    }
    input.setCustomValidity('');
    if (!await studio.confirm({
      title: 'Connect DA publishing?',
      description: `Use server-side DA APIs for ${org}/${site}. This does not clone content or upload any files. Sign in with Adobe first, or configure an API token on the server.`,
      confirmLabel: 'Connect DA',
    }) || busy) {
      return;
    }
    busy = true;
    progress = 'Connecting to DA…';
    updateDraft();
    control.setAttribute('disabled', '');
    try {
      const result = await studio.mutate(`${studio.route}/changes/content/connect`, 'POST', { org, site });
      studio.message(result.message);
    } catch (error) {
      studio.message(error.message, true);
    } finally {
      busy = false;
      progress = '';
      // eslint-disable-next-line no-use-before-define
      refresh();
    }
  };
  const reviewGroup = (group) => async () => {
    if (busy || studio.dirty) {
      return;
    }
    const paths = selectedPaths();
    if (!paths.length) {
      return;
    }
    busy = true;
    progress = 'Reviewing current DA source…';
    const review = panel.querySelector('[data-da-action="review"]');
    review.textContent = 'Reviewing DA source…';
    review.setAttribute('aria-busy', 'true');
    updateDraft();
    try {
      const result = await reviewDaContent(studio, paths, group.revision, () => {
        if (studio.dirty) {
          throw Error('Save your editor draft before resolving DA changes.');
        }
      });
      studio.message(result.message);
      comparison?.refresh();
    } catch (error) {
      studio.message(error.message, true);
    } finally {
      busy = false;
      progress = '';
      // eslint-disable-next-line no-use-before-define
      refresh();
    }
  };
  const showDiff = async (target, file) => {
    diffGeneration += 1;
    markCurrent(target, file);
    if (target === 'content' && comparison) {
      if (diff.open) {
        diff.close();
      }
      await comparison.show(file);
      return;
    }
    const current = diffGeneration;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'quiet';
    close.textContent = 'Close comparison';
    close.addEventListener('click', () => {
      diff.close();
    });
    const editors = editorDropdown(file);
    const controls = comparison ? [] : [close, editors];
    diff.replaceChildren(...controls, hint('Loading saved-file comparison…'));
    diff.hidden = false;
    diff.classList.toggle('code-review', !!comparison);
    const comparisonClose = comparison?.showCode(file, diff, editors);
    if (!diff.open) {
      if (comparison) {
        diff.show();
      } else {
        diff.showModal();
      }
    }
    comparisonClose?.focus({ preventScroll: true });
    try {
      const result = await studio.request(`${studio.route}/changes/diff?target=${target}&path=${encodeURIComponent(file)}`);
      if (current !== diffGeneration) {
        return;
      }
      const title = document.createElement('h3');
      title.className = 'sr-only';
      title.textContent = result.path;
      diff.replaceChildren(title, ...controls);
      if (result.binary) {
        diff.append(hint('Binary file or large comparison. Review this file in your editor.'));
      } else {
        const versions = document.createElement('div');
        versions.className = 'code-versions';
        for (const [label, text] of [[result.baseline, result.before], ['Saved local file', result.after]]) {
          const version = document.createElement('section');
          const heading = document.createElement('h4');
          heading.textContent = label;
          const pre = document.createElement('pre');
          pre.tabIndex = 0;
          pre.setAttribute('role', 'region');
          pre.setAttribute('aria-label', label);
          pre.textContent = text || '(File not present)';
          version.append(heading, pre);
          versions.append(version);
        }
        diff.append(versions);
      }
    } catch (error) {
      if (current === diffGeneration) {
        diff.replaceChildren(...controls, hint(error.message));
      }
    }
  };

  const publishGroup = (target, group, publish) => async () => {
    if (busy || (target === 'content' && studio.dirty)) {
      return;
    }
    if (target === 'code' && group.files.length && !message.value.trim()) {
      message.reportValidity();
      message.focus();
      return;
    }
    if (target === 'content' && group.mode !== 'http') {
      const destination = /^([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)$/.exec(group.destination);
      if (destination && await studio.confirm({
        title: 'Enable reviewed DA uploads?',
        description: 'Switch this destination to selected-file API publishing so remote changes can be compared and resolved before uploading. Local content and Git history are preserved.',
        confirmLabel: 'Use DA API',
      })) {
        if (busy || studio.dirty) {
          return;
        }
        busy = true;
        try {
          await studio.mutate(`${studio.route}/changes/content/connect`, 'POST', {
            org: destination[1], site: destination[2],
          });
        } catch (error) {
          studio.message(error.message, true);
        } finally {
          busy = false;
          // eslint-disable-next-line no-use-before-define
          await refresh();
        }
      }
      return;
    }
    const accepted = await studio.confirm({
      title: target === 'code' ? 'Push code to Git?' : 'Push content to DA?',
      description: `${group.mode === 'http' ? group.reviewed.length : group.files.length} saved file changes${group.ahead ? ` and ${group.ahead} existing commits` : ''} will be sent to ${group.destination}${group.branch ? ` (${group.branch})` : ''}. Listed, selected deletions are included. ${target === 'code' ? 'Repository automation may run after pushing.' : 'This updates DA source content, not the live site.'}`,
      confirmLabel: target === 'code' ? 'Push code' : 'Push to DA',
    });
    if (!accepted || busy || (target === 'content' && studio.dirty)) {
      return;
    }
    busy = true;
    progress = target === 'content' ? 'Uploading DA source…' : 'Pushing code…';
    updateDraft();
    panel.querySelectorAll('[data-publish]').forEach((control) => {
      control.setAttribute('disabled', '');
    });
    const label = target === 'content' ? 'Connecting to DA…' : 'Pushing code…';
    publish.replaceChildren(document.createTextNode(label));
    try {
      if (target === 'content') {
        const result = await reviewDaContent(studio, selectedPaths(), group.revision, () => {
          if (studio.dirty) {
            throw Error('Save your editor draft before resolving DA changes.');
          }
        });
        if (result.cancelled || result.resolved) {
          studio.message(result.message);
          return;
        }
      }
      const result = await studio.mutate(`${studio.route}/changes/publish/${target}`, 'POST', {
        revision: group.revision,
        message: message.value.trim(),
        ...(group.mode === 'http' ? { paths: selectedPaths() } : {}),
      });
      studio.message(result.message);
      if (target === 'content') {
        studio.refreshPreview?.();
      }
      if (diff.open) {
        diff.close();
      }
    } catch (error) {
      studio.message(error.message, true);
      if (target === 'content' && group.mode === 'http' && error.status === 409
        && !studio.dirty) {
        try {
          const latest = await studio.request(`${studio.route}/changes`);
          await reviewDaContent(studio, selectedPaths(), latest.content.revision, () => {
            if (studio.dirty) {
              throw Error('Save your editor draft before resolving DA changes.');
            }
          });
        } catch (reviewError) {
          studio.message(reviewError.message, true);
        }
      }
    } finally {
      busy = false;
      progress = '';
      // eslint-disable-next-line no-use-before-define
      refresh();
    }
  };
  const fileRow = (target, group) => (file) => {
    const item = document.createElement('li');
    item.className = 'change-file tree-row';
    if (group.mode === 'http' && !group.canConnect) {
      const label = document.createElement('label');
      label.className = 'change-select';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.daFile = file.path;
      checkbox.setAttribute('aria-label', `Select ${file.path} for DA review`);
      checkbox.checked = selectedContent.has(file.path);
      checkbox.disabled = busy;
      checkbox.addEventListener('change', async () => {
        if (checkbox.checked) {
          await showDiff('content', file.path);
        } else if (comparison?.file === file.path) {
          const remaining = selectedPaths()[0];
          if (remaining) {
            await showDiff('content', remaining);
          } else {
            markCurrent('content', null);
            comparison.empty();
          }
        }
      });
      label.append(checkbox);
      item.append(label);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quiet';
    button.dataset.changePath = file.path;
    if (activeFiles.get(target) === file.path) {
      item.setAttribute('data-current', '');
      button.setAttribute('aria-current', 'true');
    }
    button.title = file.path;
    button.setAttribute('aria-label', `Compare ${file.path} (${file.status})`);
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = file.status === 'local' ? 'Local' : file.status.slice(0, 1).toUpperCase();
    badge.setAttribute('aria-label', file.status);
    const name = document.createElement('span');
    name.className = 'change-file-name';
    name.textContent = file.path.split('/').pop();
    const spacer = document.createElement('span');
    spacer.className = 'tree-chevron';
    spacer.setAttribute('aria-hidden', 'true');
    button.append(spacer, icon(target === 'code' ? 'code' : 'pages'), name, badge);
    button.addEventListener('click', () => showDiff(target, file.path));
    item.append(button);
    return item;
  };
  const refresh = async () => {
    generation += 1;
    const current = generation;
    refreshButton.disabled = true;
    list.setAttribute('aria-busy', 'true');
    try {
      const state = await studio.request(`${studio.route}/changes`);
      if (current !== generation) {
        return;
      }
      authentication = state.authentication || authentication;
      codeFiles = [...new Map([
        ...(state.code.pendingFiles || []), ...state.code.files,
      ].map((file) => [file.path, file])).values()];
      for (const details of list.querySelectorAll('[data-change-folder]')) {
        expanded.set(details.dataset.changeFolder, details.open);
      }
      list.replaceChildren();
      for (const target of ['content', 'code']) {
        const group = state[target];
        const visibleFiles = target === 'code' ? codeFiles : group.files;
        if (!visibleFiles.some((file) => file.path === activeFiles.get(target))) {
          activeFiles.delete(target);
        }
        if (group.mode === 'http' && !group.canConnect) {
          if (!selectionInitialized) {
            group.reviewed.forEach((file) => selectedContent.add(file));
            selectionInitialized = true;
          }
          const available = new Set(group.files.map((file) => file.path));
          for (const file of selectedContent) {
            if (!available.has(file)) {
              selectedContent.delete(file);
            }
          }
        }
        tabs.querySelector(`[data-changes-target="${target}"] .badge`).textContent = visibleFiles.length;
        const section = document.createElement('section');
        section.className = 'change-group';
        section.id = `changes-${target}`;
        section.setAttribute('role', 'tabpanel');
        section.setAttribute('aria-labelledby', `changes-tab-${target}`);
        section.hidden = activeTab !== target;
        const connection = document.createDocumentFragment();
        const context = document.createElement('div');
        context.className = 'changes-context';
        const heading = document.createElement('h3');
        heading.textContent = target === 'code' ? 'Git repository' : 'DA content';
        context.append(heading);
        if (group.destination) {
          const destination = hint(`${group.destination}${group.branch ? ` · ${group.branch}` : ''}`);
          destination.classList.add('change-destination');
          destination.title = destination.textContent;
          context.append(destination);
        }
        section.append(context);
        if (target === 'code') {
          context.append(editorDropdown(activeFiles.get('code')));
        }
        const actions = document.createElement('div');
        actions.className = 'changes-actions';
        actions.setAttribute('role', 'region');
        actions.setAttribute('aria-label', target === 'code' ? 'Git publishing' : 'DA publishing');
        if (group.canConnect) {
          const label = document.createElement('label');
          label.className = 'changes-message';
          label.textContent = 'DA destination';
          const input = document.createElement('input');
          input.placeholder = 'organization/site';
          if (studio.project?.daUrl) {
            input.value = new URL(studio.project.daUrl).hash.replace(/^#\//, '');
          }
          input.setAttribute('aria-label', 'DA organization/site');
          input.addEventListener('input', () => input.setCustomValidity(''));
          label.append(input);
          const connect = document.createElement('button');
          connect.type = 'button';
          connect.textContent = 'Connect DA publishing';
          connect.dataset.daAction = 'connect';
          connect.disabled = busy;
          connect.addEventListener('click', connectGroup(input, connect));
          connection.append(label, connect);
        }
        if (group.ahead) {
          context.append(hint(`${group.ahead} local commit${group.ahead === 1 ? '' : 's'} awaiting push. Committed files remain listed for review.`));
        }
        const files = fileTree(visibleFiles, fileRow(target, group), expanded, target);
        section.append(files);
        if (!visibleFiles.length) {
          const empty = document.createElement('li');
          empty.className = 'empty';
          empty.textContent = 'No saved file changes.';
          files.append(empty);
        }
        if (group.reason) {
          actions.append(hint(group.canReview ? 'Updates DA source, not the live site.' : group.reason));
        }
        if (target === 'content') {
          const auth = document.createElement('div');
          auth.className = 'changes-auth';
          actions.append(auth, connection);
        } else {
          actions.append(messageLabel);
        }
        const publish = document.createElement('button');
        publish.type = 'button';
        publish.className = 'primary';
        publish.dataset.publish = target;
        publish.dataset.available = String(group.canPublish);
        publish.textContent = group.files.length ? 'Commit & push code' : 'Push code commits';
        if (target === 'content') {
          publish.textContent = 'Push content to DA';
        }
        publish.disabled = busy || !group.canPublish;
        publish.addEventListener('click', publishGroup(target, group, publish));
        if (group.canReview) {
          const summary = hint('');
          summary.dataset.reviewStatus = '';
          summary.setAttribute('role', 'status');
          actions.append(summary);
          const review = document.createElement('button');
          review.type = 'button';
          review.textContent = 'Review selected files';
          if (group.conflicts?.length) {
            review.textContent = 'Resolve DA changes';
          }
          review.dataset.conflicts = String(group.conflicts?.length || 0);
          review.dataset.daAction = 'review';
          review.disabled = busy || studio.dirty || !selectedPaths().length;
          review.addEventListener('click', reviewGroup(group));
          actions.append(review);
        }
        actions.append(publish);
        if (target === 'content') {
          const currentPage = hint('');
          currentPage.dataset.edsPage = '';
          actions.append(currentPage, createEdsActions());
        }
        section.append(actions);
        list.append(section);
        if (group.mode === 'http') {
          const updateSelection = selectionOf(group, publish);
          section.addEventListener('change', updateSelection);
          updateSelection();
        }
      }
      renderAuth();
      pollAuth();
      updateDraft();
      if (comparison?.file && !state.content.files
        .some((file) => file.path === comparison.file)) {
        comparison.empty();
      }
      const selected = activeFiles.get('content') || selectedPaths()[0];
      if (activeTab === 'content' && selected && (revealSelection || !comparison?.file)) {
        markCurrent('content', selected);
        comparison?.show(selected, revealSelection);
      }
      if (comparison?.codeFile && !codeFiles
        .some((file) => file.path === comparison.codeFile)) {
        if (diff.open) {
          diff.close();
        }
        comparison.empty();
      }
      if (!comparison?.file && !comparison?.codeFile
        && document.querySelector('.workspace')?.classList.contains('reviewing-changes')) {
        comparison?.empty((activeTab === 'code' ? codeFiles : state.content.files).length
          ? 'Select a changed file to review its differences.' : 'No saved changes in this tab.');
      }
      revealSelection = false;
      studio.emit?.('changes-refreshed');
    } catch (error) {
      if (current === generation) {
        studio.message(error.message, true);
      }
    } finally {
      if (current === generation) {
        refreshButton.disabled = false;
        list.setAttribute('aria-busy', 'false');
      }
    }
  };
  const refreshIfVisible = () => {
    updateDraft();
    if (!panel.hidden && !busy) {
      refresh();
    }
  };
  diff.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && diff.open) {
      event.preventDefault();
      diff.close();
    }
  });
  diff.addEventListener('close', () => {
    if (diff.open) {
      return;
    }
    diffGeneration += 1;
    diff.hidden = true;
    if (comparison?.codeFile) {
      comparison.empty('Select a code file to review its saved changes.');
    }
  });
  refreshButton.addEventListener('click', refresh);
  window.addEventListener('message', (event) => {
    if (event.origin === 'http://localhost:9898' && event.source === authWindow
      && event.data?.type === 'aem-studio-da-auth-complete') {
      authWindow = null;
      window.focus();
      refresh();
    }
  });
  studio.on('review-content', ({ file }) => {
    selectTab('content');
    if (file) {
      selectedContent.clear();
      selectedContent.add(file);
      selectionInitialized = true;
      activeFiles.set('content', file);
    }
    studio.showTab('changes');
  });
  studio.on('tab', (name) => {
    document.querySelector('.workspace')?.classList.toggle('reviewing-changes', name === 'changes');
    if (name === 'changes') {
      if (!comparison?.file && !comparison?.codeFile) {
        comparison?.empty('Loading saved changes…');
      }
      revealSelection = true;
      refreshIfVisible();
    } else {
      comparison?.close(false);
    }
  });
  studio.on('change', updateDraft);
  studio.on('dirty', updateDraft);
  studio.on('saved', () => {
    refreshIfVisible();
    comparison?.refresh();
  });
  studio.on('page', () => {
    if (document.querySelector('.workspace')?.classList.contains('reviewing-changes')) {
      comparison?.empty();
    } else {
      comparison?.close(false);
    }
    refreshIfVisible();
  });
  studio.on('project-changed', () => {
    refreshIfVisible();
    comparison?.refresh();
  });
}
