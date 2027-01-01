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
import { icon, iconButton } from './studio-icons.js';
import { initGitHubSetup } from './studio-github-setup.js';

export function daPageUrl(daUrl, pagePath) {
  try {
    const url = new URL(daUrl);
    const site = /^#\/([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)\/?$/.exec(url.hash);
    if (url.origin !== 'https://da.live' || url.username || url.password || !site
      || typeof pagePath !== 'string' || !pagePath.startsWith('/')
      || pagePath.split('/').some((part) => part === '.' || part === '..')) {
      return null;
    }
    const file = pagePath.replace(/\.html$/, '').replace(/\/$/, '/index');
    return `https://da.live/edit#/${site[1]}/${site[2]}${file.split('/').map(encodeURIComponent).join('/')}`;
  } catch {
    return null;
  }
}

export function renderProjectLinks(container, site, configureDa) {
  container.replaceChildren();
  for (const [name, label, value, host] of [
    ['github', 'GitHub repository', site.githubUrl, 'github.com'],
    ['da', 'DA content', site.daUrl, 'da.live'],
  ]) {
    let url;
    try {
      const candidate = new URL(value);
      if (candidate.protocol === 'https:' && candidate.hostname === host
        && !candidate.username && !candidate.password) {
        url = candidate.href;
      }
    } catch { /* Missing connection. */ }
    const setup = !url && name === 'da' && configureDa;
    let element = 'span';
    let description = `${label} not configured`;
    if (url) {
      element = 'a';
      description = `Open ${label}`;
    } else if (setup) {
      element = 'button';
      description = 'Configure DA content';
    }
    const link = document.createElement(element);
    link.className = 'icon-button project-link';
    link.setAttribute('aria-label', description);
    link.dataset.tip = description;
    link.title = description;
    if (url) {
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    } else if (setup) {
      link.type = 'button';
      link.addEventListener('click', configureDa);
    } else {
      link.setAttribute('role', 'link');
      link.setAttribute('aria-disabled', 'true');
      link.tabIndex = 0;
    }
    link.append(icon(name));
    container.append(link);
  }
}

export async function initProjectConnections(studio, project) {
  const container = document.querySelector('#project-links');
  if (!container || !project) {
    return;
  }
  let prompting = false;
  const configure = async () => {
    if (prompting) {
      return;
    }
    prompting = true;
    try {
      let description = "Enter this project's DA organization/site or paste its DA URL. This saves the content link; it does not import or publish content.";
      while (!project.daUrl) {
        // eslint-disable-next-line no-await-in-loop
        const destination = await studio.prompt({
          title: 'Connect project to DA',
          description,
          label: 'DA organization/site or URL',
          placeholder: 'organization/site or https://da.live/#/organization/site',
          confirmLabel: 'Save connection',
        });
        if (!destination) {
          break;
        }
        try {
          // eslint-disable-next-line no-await-in-loop
          Object.assign(project, await studio.mutate(`${studio.route}/project/da`, 'POST', { destination }));
        } catch (error) {
          description = error.message;
        }
      }
      renderProjectLinks(container, project, configure);
    } finally {
      prompting = false;
    }
  };
  renderProjectLinks(container, project, configure);
  if (!project.daUrl) {
    await configure();
  }
}

export function initSites(studio) {
  const trigger = document.querySelector('#workspace-switcher');
  const launcher = document.querySelector('[data-studio-launcher] > main');
  if (!trigger && !launcher) {
    return;
  }
  const dashboard = launcher || document.createElement('dialog');
  dashboard.id = 'sites-dashboard';
  dashboard.className = launcher ? 'sites-dashboard' : 'studio-dialog sites-dashboard';
  dashboard.setAttribute('aria-labelledby', 'sites-title');
  dashboard.innerHTML = `
    <header class="sites-heading"><div>${launcher
    ? '<h1 id="sites-title">Local sites</h1><p>Open an existing AEM project or create a new one. Your files stay on this computer.</p>'
    : '<h2 id="sites-title">Your local sites</h2><p>Pick up a project, or start something new. Your files stay on this computer.</p>'}</div></header>
    <div class="sites-tools"><label class="search"><span class="sr-only">Search local sites</span>
    <input id="sites-search" type="search" placeholder="Search sites or folders" autocomplete="off"></label>
    <button type="button" class="quiet" id="sites-refresh">Refresh</button>
    ${launcher ? '<button type="button" class="quiet" id="sites-existing" aria-expanded="false" aria-controls="sites-form">Open existing project</button>' : ''}
    <button type="button" class="primary" id="sites-add" aria-expanded="false" aria-controls="sites-form">${launcher ? 'Create new project' : 'Add site'}</button></div>
    <p id="sites-error" class="sites-error" role="alert" hidden></p>
    <form id="sites-form" class="sites-form" hidden>
      <h3>Add a site</h3>
      <label>Setup<select id="sites-mode"><option value="github">Create new site on GitHub</option>
      <option value="existing">Open existing project folder</option></select></label>
      <ol id="sites-github" class="sites-steps">
        <li data-step="login"><h4><span class="step-number">1</span>Sign in with GitHub</h4><div class="step-body"></div></li>
        <li data-step="repo"><h4><span class="step-number">2</span>Create the site repository</h4><div class="step-body"></div></li>
        <li data-step="sync"><h4><span class="step-number">3</span>Connect AEM Code Sync</h4><div class="step-body"></div></li>
        <li data-step="content"><h4><span class="step-number">4</span>Connect Adobe content</h4><div class="step-body"></div></li>
        <li data-step="open"><h4><span class="step-number">5</span>Open in Studio</h4><div class="step-body"></div></li>
      </ol>
      <div id="sites-local" class="sites-local" hidden>
      <label>Local project path<input id="sites-directory" autocomplete="off" spellcheck="false"
      placeholder="~/aem-sites/my-site"></label>
      <label>EDS preview or live URL <span class="hint">(optional)</span>
      <input id="sites-source" type="url" autocomplete="off" spellcheck="false"
      placeholder="https://main--site--org.aem.page/"></label>
      <p class="hint" id="sites-setup-help">Choose a local EDS code project with Git already initialized. Add its preview/live URL if content has not been imported. Existing local content is preserved.</p>
      </div>
      <div class="dialog-actions"><button type="button" class="quiet" id="sites-cancel">Cancel</button>
      <button type="submit" class="primary" id="sites-submit">Open in Studio</button></div>
    </form>
    <p id="sites-status" class="hint" role="status" aria-live="polite"></p>
    <ul class="sites-list" aria-label="Local Studio sites"></ul>
    <footer class="sites-footer"><span class="hint">Local projects. Real EDS previews. Publish only when you choose.</span>
    <details><summary>Storage details</summary><span class="hint" id="sites-storage"></span></details></footer>`;
  const close = launcher ? null : iconButton('close', 'Close local sites');
  if (close) {
    dashboard.querySelector('.sites-heading').append(close);
    document.body.append(dashboard);
  }
  const $ = (selector) => dashboard.querySelector(selector);
  const form = $('#sites-form');
  const error = $('#sites-error');
  const status = $('#sites-status');
  const search = $('#sites-search');
  const mode = $('#sites-mode');
  const directory = $('#sites-directory');
  const existing = $('#sites-existing');
  let setupTrigger = $('#sites-add');
  $('.sites-tools .search').prepend(icon('search'));
  $('#sites-refresh').prepend(icon('refresh'));
  $('#sites-add').prepend(icon('add'));
  let state;
  let working = false;
  let loading = false;

  const showError = (text = '') => {
    error.textContent = text;
    error.hidden = !text;
  };
  const controls = () => {
    dashboard.setAttribute('aria-busy', String(working || loading));
    for (const control of dashboard.querySelectorAll('button, input, select')) {
      control.disabled = working || (loading && control.id === 'sites-refresh')
        || control.dataset.unavailable === 'true';
    }
  };
  const submit = $('#sites-submit');
  const github = initGitHubSetup(studio, $('#sites-github'), {
    onChange: () => {
      submit.dataset.unavailable = String(mode.value === 'github' && !github.ready);
      controls();
    },
  });
  const setWorking = (value, text = '') => {
    working = value;
    status.textContent = text;
    controls();
  };
  const toggleForm = (open) => {
    form.hidden = !open;
    $('#sites-add').setAttribute('aria-expanded', String(open && setupTrigger === $('#sites-add')));
    existing?.setAttribute('aria-expanded', String(open && setupTrigger === existing));
    if (open && mode.value === 'github') {
      github.start();
    } else {
      github.stop();
    }
    if (open) {
      (mode.value === 'github' ? $('#sites-github button:not(:disabled), #sites-github input') : directory)?.focus();
    } else {
      setupTrigger.focus();
    }
  };
  const openSite = (site) => async () => {
    if (working) {
      return;
    }
    if (site.current) {
      dashboard.close();
      return;
    }
    showError();
    setWorking(true, `Opening ${site.name}…`);
    try {
      const result = await studio.mutate(`${studio.route}/sites/open`, 'POST', { id: site.id });
      if (!await studio.navigate(result.url)) {
        status.textContent = 'Your current draft is preserved. The other site is ready to open.';
      }
    } catch (reason) {
      showError(reason.message);
    } finally {
      setWorking(false, status.textContent);
    }
  };
  const render = () => {
    const list = $('.sites-list');
    const query = search.value.trim().toLowerCase();
    const sites = (state?.sites || []).filter((site) => (
      `${site.name} ${site.directory} ${site.source || ''}`.toLowerCase().includes(query)
    ));
    list.replaceChildren();
    for (const site of sites) {
      const item = document.createElement('li');
      item.className = 'site-entry';
      item.toggleAttribute('data-current', site.current);
      item.toggleAttribute('data-unavailable', !site.available);
      const cover = document.createElement('div');
      cover.className = 'site-cover';
      cover.setAttribute('aria-hidden', 'true');
      cover.append(icon('pages'));
      const links = document.createElement('nav');
      links.className = 'project-links site-links';
      links.setAttribute('aria-label', `${site.name} connections`);
      renderProjectLinks(links, site);
      cover.removeAttribute('aria-hidden');
      cover.append(links);
      const text = document.createElement('div');
      text.className = 'site-description';
      const heading = document.createElement('strong');
      heading.textContent = site.name;
      const folder = document.createElement('span');
      folder.className = 'hint site-directory';
      folder.textContent = site.directory;
      folder.title = site.directory;
      const source = document.createElement('span');
      source.className = 'hint site-source';
      source.textContent = site.source || 'Local content · no EDS URL';
      source.title = site.source || '';
      text.append(heading, folder, source);
      const actions = document.createElement('div');
      actions.className = 'site-actions';
      const badge = document.createElement('span');
      badge.className = 'site-status hint';
      badge.dataset.running = String(site.running);
      badge.textContent = site.running ? 'Running' : 'Not running';
      if (!site.available) {
        badge.textContent = 'Folder missing';
      }
      if (site.current) {
        badge.textContent = 'Current';
      }
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'quiet';
      open.textContent = site.current ? 'Return to site' : 'Open site';
      open.setAttribute('aria-label', `${open.textContent} ${site.name}`);
      open.append(icon('arrow-right'));
      open.dataset.unavailable = String(!site.available);
      open.addEventListener('click', openSite(site));
      actions.append(badge, open);
      item.append(cover, text, actions);
      list.append(item);
    }
    if (!sites.length) {
      const item = document.createElement('li');
      item.className = 'empty';
      item.textContent = query ? 'No matching sites. Try another name or folder.'
        : 'No local sites yet. Open an existing project or create a new one.';
      list.append(item);
    }
    controls();
  };
  const refresh = async () => {
    if (loading || working) {
      return;
    }
    loading = true;
    controls();
    status.textContent = 'Checking local sites…';
    showError();
    try {
      state = await studio.request(`${studio.route}/sites`);
      const projectLinks = document.querySelector('#project-links');
      const current = state.sites.find((site) => site.current);
      if (projectLinks && current?.daUrl) {
        renderProjectLinks(projectLinks, current);
      }
      $('#sites-storage').textContent = `Site registry: ${state.registry}. Content is stored in a private Studio workspace; code stays in its project folder.`;
      status.textContent = `${state.sites.length} local site${state.sites.length === 1 ? '' : 's'}`;
      render();
    } catch (reason) {
      showError(reason.message);
      status.textContent = 'Could not load local sites. Use Refresh to retry.';
    } finally {
      loading = false;
      controls();
    }
  };
  close?.addEventListener('click', () => {
    if (!working) {
      dashboard.close();
    }
  });
  dashboard.addEventListener('cancel', (event) => {
    if (working) {
      event.preventDefault();
    }
  });
  dashboard.addEventListener('close', () => trigger.focus({ preventScroll: true }));
  trigger?.addEventListener('click', () => {
    dashboard.showModal();
    search.focus();
    refresh();
  });
  $('#sites-refresh').addEventListener('click', refresh);
  $('#sites-cancel').addEventListener('click', () => toggleForm(false));
  search.addEventListener('input', render);
  const updateSetup = () => {
    const viaGitHub = mode.value === 'github';
    $('#sites-github').hidden = !viaGitHub;
    $('#sites-local').hidden = viaGitHub;
    directory.required = !viaGitHub;
    submit.textContent = viaGitHub ? 'Open in Studio' : 'Open project';
    submit.dataset.unavailable = String(viaGitHub && !github.ready);
    if (viaGitHub && !form.hidden) {
      github.start();
    } else {
      github.stop();
    }
    controls();
  };
  const chooseSetup = (button, value) => {
    const open = form.hidden || setupTrigger !== button;
    setupTrigger = button;
    mode.value = value;
    updateSetup();
    toggleForm(open);
  };
  $('#sites-add').addEventListener('click', (event) => {
    if (launcher) {
      chooseSetup(event.currentTarget, 'github');
    } else {
      toggleForm(form.hidden);
    }
  });
  existing?.addEventListener('click', (event) => chooseSetup(event.currentTarget, 'existing'));
  dashboard.addEventListener('close', () => github.stop());
  updateSetup();
  if (launcher) {
    refresh();
  }
  mode.addEventListener('change', updateSetup);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const viaGitHub = mode.value === 'github';
    if (working || !form.reportValidity() || (viaGitHub && !github.ready)) {
      return;
    }
    showError();
    setWorking(true, viaGitHub
      ? `Opening ${github.site.owner}/${github.site.repo} in Studio… This may take a moment.`
      : 'Starting Studio and importing missing content if needed…');
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    submit.prepend(spinner);
    submit.setAttribute('aria-busy', 'true');
    let ready = false;
    try {
      const result = await studio.mutate(`${studio.route}/sites/open`, 'POST', viaGitHub
        ? { mode: 'github', owner: github.site.owner, repo: github.site.repo }
        : {
          mode: mode.value,
          directory: directory.value.trim(),
          source: $('#sites-source').value.trim(),
        });
      ready = true;
      if (viaGitHub) {
        github.reset();
      }
      if (!await studio.navigate(result.url)) {
        status.textContent = 'Site is ready. Your current draft is preserved; use Open site when ready.';
      }
    } catch (reason) {
      showError(reason.message);
      status.textContent = 'The current workspace has not been changed.';
    } finally {
      spinner.remove();
      submit.removeAttribute('aria-busy');
      setWorking(false, status.textContent);
      if (viaGitHub) {
        submit.dataset.unavailable = String(!github.ready);
        controls();
      }
      if (ready) {
        const notice = status.textContent;
        await refresh();
        status.textContent = notice;
      }
    }
  });
}
