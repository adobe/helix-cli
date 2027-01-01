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
import { icon } from './studio-icons.js';
import { daPageUrl } from './studio-sites.js';

export function createEdsActions() {
  const region = document.createElement('div');
  region.className = 'eds-actions';
  region.setAttribute('role', 'group');
  region.setAttribute('aria-label', 'EDS delivery for the open page');
  for (const [action, label] of [['preview', 'EDS Preview'], ['publish', 'Publish']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.dataset.edsAction = action;
    button.dataset.idle = '';
    button.dataset.edit = '';
    button.dataset.blocked = 'true';
    button.disabled = true;
    region.append(button);
  }
  const open = document.createElement('a');
  open.dataset.edsOpen = '';
  open.className = 'icon-button';
  open.setAttribute('aria-label', 'Open EDS preview');
  open.dataset.tip = 'Open EDS preview';
  open.append(icon('external'));
  open.target = '_blank';
  open.rel = 'noopener';
  open.hidden = true;
  region.append(open);
  return region;
}

export function initEds(studio) {
  const context = document.querySelector('#page-delivery');
  if (!context) {
    return;
  }
  const actions = createEdsActions();
  const push = document.createElement('button');
  push.type = 'button';
  push.dataset.edsPush = '';
  push.dataset.idle = '';
  push.dataset.edit = '';
  push.dataset.blocked = 'true';
  push.disabled = true;
  push.textContent = 'Push to DA';
  actions.prepend(push);
  const da = document.createElement('a');
  da.className = 'icon-button';
  da.dataset.daPage = '';
  da.target = '_blank';
  da.rel = 'noopener noreferrer';
  da.setAttribute('aria-label', 'Open this page in DA');
  da.dataset.tip = 'Open this page in DA';
  da.append(icon('da'));
  da.hidden = true;
  push.after(da);
  context.append(actions);
  const delivery = document.createElement('div');
  delivery.className = 'delivery-status';
  const steps = document.createElement('span');
  steps.className = 'delivery-steps';
  steps.textContent = 'Save locally → Push to DA → EDS Preview → Publish';
  const feedback = document.createElement('span');
  feedback.id = 'delivery-message';
  feedback.setAttribute('role', 'status');
  feedback.setAttribute('aria-live', 'polite');
  delivery.append(steps, feedback);
  document.querySelector('#studio-workspace').prepend(delivery);
  let configuration = {};
  let checking = true;
  let generation = 0;
  let busy = false;
  let running;
  let resultPage;
  const update = () => {
    const daUrl = daPageUrl(configuration.daUrl || studio.project?.daUrl, studio.pagePath);
    da.hidden = !daUrl;
    if (daUrl) {
      da.href = daUrl;
      da.title = `Open ${studio.pagePath} in DA. Shows DA source, not unsaved local edits.`;
    } else {
      da.removeAttribute('href');
    }
    const local = document.querySelector('#open-preview');
    if (local) {
      local.hidden = !studio.pagePath;
      if (!local.hidden) {
        const url = new URL(studio.pagePath, window.location.origin);
        url.searchParams.set('_studio', window.crypto.randomUUID());
        local.href = url.href;
      } else {
        local.removeAttribute('href');
      }
    }
    const reviewed = configuration.ready && configuration.revision === studio.revision;
    const blocked = busy || checking || studio.dirty || !studio.pagePath || !reviewed;
    const pushBlocked = busy || checking || studio.dirty
      || !studio.pagePath || configuration.synced;
    push.dataset.blocked = String(!!pushBlocked);
    push.disabled = studio.busy || !!pushBlocked;
    push.textContent = 'Push to DA';
    if (configuration.synced) {
      push.textContent = 'Synced to DA';
    } else if (configuration.connected === false) {
      push.textContent = 'Connect DA';
    }
    push.title = configuration.synced ? 'This saved page is already synced to DA.'
      : 'Review and push the open page in Changes. Nothing is uploaded without confirmation.';
    delivery.hidden = !studio.pagePath;
    delivery.dataset.state = reviewed && !studio.dirty ? 'ready' : 'pending';
    let instruction = configuration.reason || 'Save and push this page to DA before using EDS delivery.';
    if (busy) {
      instruction = running === 'publish' ? 'Publishing the synced DA page…' : 'Updating EDS Preview from DA…';
    } else if (studio.dirty) {
      instruction = 'Unsaved changes. Save locally before pushing to DA.';
    } else if (checking) {
      instruction = 'Checking this page’s DA sync…';
    } else if (reviewed) {
      instruction = 'Synced to DA. Preview remotely, then publish when ready.';
      if (resultPage?.path === studio.pagePath && resultPage.revision === studio.revision) {
        instruction = resultPage.action === 'publish' ? 'Published from DA. Local saves remain separate.'
          : 'EDS Preview updated. Review the remote page before publishing.';
      }
    } else if (configuration.synced && configuration.ready) {
      instruction = 'The saved page changed on disk. Reload and review it before continuing.';
    }
    feedback.textContent = instruction;
    for (const button of document.querySelectorAll('[data-eds-action]')) {
      button.dataset.blocked = String(blocked);
      button.disabled = studio.busy || blocked;
      button.setAttribute('aria-describedby', feedback.id);
      button.textContent = busy && button.dataset.edsAction === running
        ? `${running === 'publish' ? 'Publishing' : 'Previewing'}…`
        : { preview: 'EDS Preview', publish: 'Publish' }[button.dataset.edsAction];
      button.title = blocked ? instruction
        : `Uses the synced DA page: ${studio.pagePath}. Local JS/CSS changes require a separate Git push.`;
    }
    for (const link of document.querySelectorAll('[data-eds-open]')) {
      link.hidden = !resultPage || resultPage.path !== studio.pagePath
        || resultPage.revision !== studio.revision || studio.dirty;
      if (!link.hidden) {
        link.href = resultPage.url;
        const label = resultPage.action === 'publish' ? 'Open live page' : 'Open EDS preview';
        link.setAttribute('aria-label', label);
        link.dataset.tip = label;
      } else {
        link.removeAttribute('href');
      }
    }
    for (const label of document.querySelectorAll('[data-eds-page]')) {
      label.textContent = `EDS delivery · open page: ${studio.pagePath || 'none'}`;
    }
  };
  const refresh = async () => {
    generation += 1;
    const current = generation;
    const page = { path: studio.pagePath, revision: studio.revision };
    checking = true;
    update();
    try {
      const result = await studio.request(`${studio.route}/eds?path=${encodeURIComponent(page.path || '')}`);
      if (current === generation && page.path === studio.pagePath
        && page.revision === studio.revision) {
        configuration = result;
      }
    } catch (error) {
      if (current === generation) {
        configuration = { ready: false, reason: error.message };
      }
    } finally {
      if (current === generation) {
        checking = false;
        update();
      }
    }
  };
  push.addEventListener('click', () => {
    if (!push.disabled) {
      studio.emit('review-content', { file: configuration.file });
    }
  });
  document.addEventListener('click', async (event) => {
    const link = event.target.closest('[data-eds-open], #open-preview');
    if (link && !link.hidden) {
      const url = new URL(link.href);
      url.searchParams.set('_studio', window.crypto.randomUUID());
      link.href = url.href;
      return;
    }
    const button = event.target.closest('[data-eds-action]');
    if (!button || button.disabled || busy || checking || studio.dirty || studio.busy
      || !configuration.ready || configuration.revision !== studio.revision) {
      return;
    }
    const action = button.dataset.edsAction;
    const page = { path: studio.pagePath, revision: studio.revision };
    const origin = action === 'publish' ? configuration.liveOrigin : configuration.previewOrigin;
    if (action === 'publish' && !await studio.confirm({
      title: 'Publish this page live?',
      description: `${origin}${page.path} will become public. Studio refreshes EDS Preview from DA first, then publishes that version using remote Git code. This does not upload local edits or local JS/CSS, or publish other pages.`,
      confirmLabel: 'Publish live',
      danger: true,
    })) {
      return;
    }
    if (busy || checking || studio.dirty || studio.busy || !configuration.ready
      || configuration.revision !== page.revision || studio.pagePath !== page.path
      || studio.revision !== page.revision) {
      return;
    }
    busy = true;
    running = action;
    update();
    let popup;
    try {
      popup = window.open('about:blank', '_blank');
      if (popup) {
        popup.opener = null;
        popup.document.title = action === 'publish' ? 'Publishing EDS page' : 'Updating EDS preview';
        popup.document.body.textContent = 'Waiting for EDS to confirm the operation…';
      }
    } catch {
      popup = null;
    }
    try {
      const result = await studio.mutate(`${studio.route}/eds/${action}`, 'POST', {
        ...page, ...(action === 'publish' ? { confirm: true } : {}),
      });
      const url = new URL(result.url);
      if (url.origin !== origin || url.pathname !== new URL(page.path, origin).pathname
        || url.username || url.password) {
        throw new Error('EDS responded with an unexpected page address.');
      }
      url.search = '';
      url.hash = '';
      url.searchParams.set('_studio', window.crypto.randomUUID());
      resultPage = {
        path: page.path, revision: page.revision, url: url.href, action,
      };
      if (popup && !popup.closed) {
        popup.location.replace(url.href);
      }
      if (studio.pagePath === page.path) {
        studio.refreshPreview();
      }
      studio.message(result.message);
    } catch (error) {
      popup?.close();
      studio.message(error.message, true);
    } finally {
      busy = false;
      update();
    }
  });
  studio.on('dirty', update);
  for (const event of ['page', 'saved', 'changes-refreshed', 'preview-refreshed', 'project-changed']) {
    studio.on(event, refresh);
  }
  refresh();
}
