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

const STORAGE_KEY = 'aem-studio-github-site';
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const element = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'role' || key.includes('-')) {
      node.setAttribute(key, value);
    } else {
      node[key] = value;
    }
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
};

const button = (id, label, className = 'quiet') => element('button', { type: 'button', id, className }, label);

/**
 * Renders one setup check as checking (with a spinner), done, or not done.
 */
const check = (state, label) => {
  const item = element('li', { className: 'setup-check' });
  item.dataset.state = state;
  item.append(state === 'checking' ? element('span', { className: 'spinner', 'aria-hidden': 'true' }) : icon(state === 'done' ? 'check' : 'circle'));
  item.append(element('span', {}, label));
  return item;
};

/**
 * Guides the author through GitHub sign-in, creating a repository from the AEM boilerplate,
 * connecting AEM Code Sync, and signing in with Adobe to pull the site's DA content.
 * Every GitHub and DA call goes through the local Studio server.
 */
// eslint-disable-next-line import/prefer-default-export
export function initGitHubSetup(studio, container, { onChange = () => {}, interval = 2000 } = {}) {
  const body = (step) => container.querySelector(`[data-step="${step}"] .step-body`);
  let account = null;
  let site = null;
  let content = null;
  let loading = null;
  let active = false;
  let timer = null;
  let error = '';
  let verifying = false;
  let verified = false;
  let skipped = false;
  let authWindow = null;
  const draft = { owner: null, name: '', private: false };
  try {
    site = JSON.parse(sessionStorage.getItem(STORAGE_KEY)) || null;
  } catch { /* Ignore unreadable session state. */ }

  const repoPath = () => `${studio.route}/github/repos/${encodeURIComponent(site.owner)}/${encodeURIComponent(site.repo)}`;
  const synced = () => !!site?.ready && !!site?.codeSync;
  const signedIn = () => !!content?.authentication?.authenticated;
  const waitingForAdobe = () => content?.authentication?.state === 'waiting';
  const contentReady = () => !!content?.pulled || skipped;

  const remember = (value) => {
    site = value;
    try {
      if (value) {
        const { owner, repo } = value;
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ owner, repo }));
      } else {
        sessionStorage.removeItem(STORAGE_KEY);
      }
    } catch { /* Session storage may be unavailable. */ }
  };

  const forget = () => {
    remember(null);
    content = null;
    verifying = false;
    verified = false;
    skipped = false;
    error = '';
  };

  const setStep = (step, state) => {
    container.querySelector(`[data-step="${step}"]`).setAttribute('data-state', state);
  };

  const renderLogin = () => {
    const target = body('login');
    target.replaceChildren();
    if (account?.state === 'signed-in') {
      setStep('login', 'done');
      const who = element('p', { className: 'setup-account' });
      if (account.user.avatarUrl) {
        who.append(element('img', {
          src: account.user.avatarUrl, alt: '', width: 24, height: 24, referrerPolicy: 'no-referrer',
        }));
      }
      who.append(element('span', {}, 'Signed in as ', element('strong', {}, `@${account.user.login}`)));
      const logout = button('github-logout', 'Sign out');
      logout.className = 'quiet small';
      who.append(logout);
      target.append(who);
      return;
    }
    setStep('login', 'current');
    if (account?.state === 'pending') {
      target.append(
        element('p', {}, 'Enter this code on GitHub, then approve access for AEM Studio:'),
        element('p', { className: 'setup-code' }, element('code', { id: 'github-code' }, account.userCode)),
      );
      const actions = element('div', { className: 'setup-actions' });
      const openGitHub = button('github-open', 'Copy code and open GitHub', 'primary');
      openGitHub.append(icon('external'));
      actions.append(openGitHub, button('github-cancel', 'Cancel'));
      target.append(actions, element('p', { className: 'hint', role: 'status' }, 'Waiting for you to approve on GitHub…'));
      return;
    }
    target.append(element('p', { className: 'hint' }, 'Studio uses your GitHub account to create the site repository. The sign-in token stays on this computer.'));
    target.append(button('github-login', 'Sign in with GitHub', 'primary'));
    if (account?.message) {
      target.append(element('p', { className: 'hint setup-warning' }, account.message));
    }
  };

  const renderRepository = () => {
    const target = body('repo');
    target.replaceChildren();
    if (site) {
      setStep('repo', 'done');
      const link = element('a', { href: site.htmlUrl || `https://github.com/${site.owner}/${site.repo}`, target: '_blank', rel: 'noopener noreferrer' }, `${site.owner}/${site.repo}`);
      const reset = button('github-another', 'Start over');
      reset.className = 'quiet small';
      target.append(element('p', { className: 'setup-account' }, element('span', {}, 'Created ', link, ' from adobe/aem-boilerplate'), reset));
      return;
    }
    const ready = account?.state === 'signed-in';
    setStep('repo', ready ? 'current' : 'todo');
    if (!ready) {
      return;
    }
    const owner = element('input', {
      id: 'github-owner', value: draft.owner ?? account.user.login, autocomplete: 'off', spellcheck: false,
    });
    const name = element('input', {
      id: 'github-name', value: draft.name, placeholder: 'my-site', autocomplete: 'off', spellcheck: false, maxLength: 50,
    });
    const visibility = element('input', { id: 'github-private', type: 'checkbox', checked: draft.private });
    const preview = element('p', { className: 'hint', id: 'github-preview' });
    const update = () => {
      draft.owner = owner.value;
      draft.name = name.value;
      draft.private = visibility.checked;
      const value = name.value.trim();
      preview.textContent = value && NAME.test(value)
        ? `Preview URL: https://main--${value}--${owner.value.trim().toLowerCase()}.aem.page/`
        : 'Use lowercase letters, numbers and single hyphens. The name becomes part of the site URL.';
    };
    owner.addEventListener('input', update);
    name.addEventListener('input', update);
    visibility.addEventListener('change', update);
    update();
    target.append(
      element(
        'div',
        { className: 'setup-fields' },
        element('label', {}, 'Owner', owner),
        element('label', {}, 'Site name', name),
      ),
      element('label', { className: 'check' }, visibility, ' Private repository'),
      preview,
      button('github-create', 'Create repository', 'primary'),
    );
  };

  const renderSync = () => {
    const target = body('sync');
    target.replaceChildren();
    if (!site) {
      setStep('sync', 'todo');
      return;
    }
    setStep('sync', synced() ? 'done' : 'current');
    if (synced() && !verifying && !verified) {
      target.append(element('p', { className: 'hint setup-success' }, 'AEM Code Sync is connected.'));
      return;
    }
    if (!synced()) {
      const install = element('a', {
        id: 'github-code-sync', className: 'button primary', href: site.codeSyncUrl || 'https://github.com/apps/aem-code-sync/installations/new', target: '_blank', rel: 'noopener noreferrer',
      }, 'Install AEM Code Sync');
      install.append(icon('external'));
      target.append(
        element(
          'ol',
          { className: 'setup-instructions' },
          element('li', {}, 'Click Install AEM Code Sync. This opens a new page on GitHub.'),
          element('li', {}, 'Install the app and give it access to ', element('strong', {}, `${site.owner}/${site.repo}`), '.'),
          element('li', {}, 'GitHub then opens the AEM setup page. Complete the steps there.'),
          element('li', {}, 'Come back here and click I have completed the steps.'),
        ),
        element('div', { className: 'setup-actions' }, install, verifying ? null : button('github-check', 'I have completed the steps')),
      );
    }
    if (!verifying && !verified) {
      return;
    }
    const state = (done) => {
      if (done) {
        return 'done';
      }
      return verifying ? 'checking' : 'todo';
    };
    target.append(element(
      'ul',
      { className: 'setup-checks', 'aria-label': 'Setup checks', 'aria-live': 'polite' },
      check(state(site.ready), site.ready ? 'Repository is ready on GitHub' : 'Checking the GitHub repository…'),
      check(state(site.codeSync), site.codeSync ? 'AEM Code Sync is connected' : 'Checking AEM Code Sync…'),
    ));
    if (synced()) {
      target.append(element('p', { className: 'hint setup-success', role: 'status' }, 'All steps are complete. Connect your Adobe content below.'));
    } else if (verifying) {
      const stop = button('github-check-stop', 'Stop checking');
      stop.className = 'quiet small';
      target.append(element('p', { className: 'hint setup-account', role: 'status' }, 'Checking every 2 seconds. This finishes on its own once the AEM setup is complete.', stop));
    }
  };

  const renderContent = () => {
    const target = body('content');
    target.replaceChildren();
    if (!synced()) {
      setStep('content', 'todo');
      return;
    }
    setStep('content', contentReady() ? 'done' : 'current');
    const destination = content?.destination || `${site.owner.toLowerCase()}/${site.repo.toLowerCase()}`;
    const da = element('a', { href: `https://da.live/#/${destination}`, target: '_blank', rel: 'noopener noreferrer' }, `da.live/#/${destination}`);
    if (content?.pulled) {
      target.append(element(
        'p',
        { className: 'hint setup-success', role: 'status' },
        content.pulled.starter
          ? `No pages found at da.live/#/${destination} yet. Studio added starter pages you can publish later.`
          : `Pulled ${content.pulled.files} file${content.pulled.files === 1 ? '' : 's'} from da.live/#/${destination}.`,
      ));
      const again = button('github-pull', 'Pull again');
      again.className = 'quiet small';
      target.append(again);
      return;
    }
    if (skipped) {
      target.append(element('p', { className: 'hint' }, 'Skipped. Studio opens the site with content from its preview, or starter pages.'));
      return;
    }
    if (waitingForAdobe()) {
      const actions = element('div', { className: 'setup-actions' });
      if (content.authentication.loginUrl) {
        const link = element('a', {
          className: 'button primary', href: content.authentication.loginUrl, target: '_blank', rel: 'noopener noreferrer',
        }, 'Open Adobe sign-in');
        link.append(icon('external'));
        actions.append(link);
      }
      actions.append(button('adobe-cancel', 'Cancel'));
      target.append(
        element('p', { className: 'setup-account', role: 'status' }, element('span', { className: 'spinner', 'aria-hidden': 'true' }), 'Complete Adobe sign-in in the window that opened…'),
        actions,
      );
      return;
    }
    if (!signedIn()) {
      target.append(
        element('p', {}, 'Sign in with your Adobe account to connect the site\'s DA content at ', da, '. Studio copies the repository to this computer first.'),
        button('adobe-login', 'Sign in with Adobe', 'primary'),
      );
    } else {
      target.append(
        element('p', { className: 'hint setup-success' }, 'Signed in with Adobe.'),
        element('p', {}, 'Pull a fresh copy of the site\'s content from ', da, ' into your local workspace.'),
        button('github-pull', 'Pull content', 'primary'),
      );
    }
    if (content?.authentication?.message && !signedIn()) {
      target.append(element('p', { className: 'hint' }, content.authentication.message));
    }
    const skip = button('github-skip-content', 'Skip for now');
    skip.className = 'quiet small';
    target.append(skip);
  };

  const renderOpen = () => {
    const target = body('open');
    target.replaceChildren();
    if (!site || !synced() || !contentReady()) {
      setStep('open', 'todo');
      return;
    }
    setStep('open', 'current');
    target.append(element('p', { className: 'hint' }, `Opens ${site.owner}/${site.repo} in Studio.`));
  };

  const render = () => {
    renderLogin();
    renderRepository();
    renderSync();
    renderContent();
    renderOpen();
    if (error) {
      const message = element('p', { className: 'sites-error', role: 'alert', id: 'github-error' }, error);
      container.querySelector('[data-step][data-state="current"] .step-body')?.append(message);
    }
    for (const control of container.querySelectorAll('button, input')) {
      control.dataset.unavailable = String(!!loading);
      if (loading && control.id === loading) {
        control.setAttribute('aria-busy', 'true');
        control.prepend(element('span', { className: 'spinner', 'aria-hidden': 'true' }));
      }
    }
    onChange();
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = null;
    const waiting = account?.state === 'pending' || verifying || waitingForAdobe();
    if (active && waiting) {
      // eslint-disable-next-line no-use-before-define
      timer = setTimeout(poll, interval);
    }
  };

  const refreshSite = async () => {
    if (site) {
      remember(await studio.request(repoPath()));
    }
  };

  const refreshContent = async () => {
    if (synced()) {
      content = await studio.request(`${repoPath()}/content`);
    }
  };

  let refreshed = false;
  async function poll() {
    if (!active || loading) {
      return;
    }
    const before = JSON.stringify([account, site, content, error, verifying]);
    try {
      account = await studio.request(`${studio.route}/github`);
      if (account.state === 'signed-in' && site && (verifying || !refreshed)) {
        await refreshSite();
        refreshed = true;
      }
      if (verifying && synced()) {
        verifying = false;
        verified = true;
      }
      if (synced() && (!content || waitingForAdobe())) {
        await refreshContent();
        if (!waitingForAdobe()) {
          authWindow?.close();
          authWindow = null;
        }
      }
      error = '';
    } catch (reason) {
      error = reason.message;
    }
    if (JSON.stringify([account, site, content, error, verifying]) !== before) {
      render();
    }
    schedule();
  }

  const run = async (id, task) => {
    if (loading) {
      return;
    }
    loading = id;
    error = '';
    render();
    try {
      await task();
    } catch (reason) {
      error = reason.message;
    } finally {
      loading = null;
      render();
      schedule();
    }
  };

  container.addEventListener('click', (event) => {
    const target = event.target.closest('button');
    if (!target || target.disabled) {
      return;
    }
    if (target.id === 'github-login') {
      run(target.id, async () => {
        account = await studio.mutate(`${studio.route}/github/login`, 'POST', {});
      });
    } else if (target.id === 'github-open') {
      // Open synchronously so the browser treats it as a user-initiated window.
      window.open(account?.verificationUri || 'https://github.com/login/device', '_blank', 'noopener');
      navigator.clipboard?.writeText(account?.userCode || '').catch(() => {});
    } else if (target.id === 'github-cancel') {
      run(target.id, async () => {
        account = await studio.mutate(`${studio.route}/github/cancel`, 'POST', {});
      });
    } else if (target.id === 'github-logout') {
      run(target.id, async () => {
        account = await studio.mutate(`${studio.route}/github/logout`, 'POST', {});
        forget();
      });
    } else if (target.id === 'github-create') {
      const name = container.querySelector('#github-name').value.trim();
      if (!NAME.test(name)) {
        error = 'Name the site with lowercase letters, numbers and single hyphens.';
        render();
        container.querySelector('#github-name')?.focus();
        return;
      }
      const owner = container.querySelector('#github-owner').value.trim();
      const isPrivate = container.querySelector('#github-private').checked;
      run(target.id, async () => {
        remember(await studio.mutate(`${studio.route}/github/repos`, 'POST', { owner, name, private: isPrivate }));
        content = null;
        await refreshSite().catch(() => {});
      });
    } else if (target.id === 'github-check') {
      verifying = true;
      verified = false;
      error = '';
      render();
      clearTimeout(timer);
      poll();
    } else if (target.id === 'github-check-stop') {
      verifying = false;
      render();
      schedule();
    } else if (target.id === 'adobe-login') {
      // Open the sign-in window now, while the click still allows pop-ups.
      authWindow = window.open('about:blank', '_blank', 'popup,width=600,height=760');
      if (authWindow) {
        authWindow.document.title = 'Adobe sign-in';
        authWindow.document.body.textContent = 'Preparing your site and opening Adobe sign-in…';
      }
      run(target.id, async () => {
        try {
          content = await studio.mutate(`${repoPath()}/content/auth`, 'POST', { openBrowser: !authWindow });
        } catch (reason) {
          authWindow?.close();
          authWindow = null;
          throw reason;
        }
        if (authWindow && waitingForAdobe() && content.authentication.loginUrl) {
          authWindow.location.replace(content.authentication.loginUrl);
        } else {
          authWindow?.close();
          authWindow = null;
        }
      });
    } else if (target.id === 'adobe-cancel') {
      authWindow?.close();
      authWindow = null;
      run(target.id, async () => {
        content = await studio.mutate(`${repoPath()}/content/auth/cancel`, 'POST', {});
      });
    } else if (target.id === 'github-pull') {
      run(target.id, async () => {
        content = await studio.mutate(`${repoPath()}/content/pull`, 'POST', {});
      });
    } else if (target.id === 'github-skip-content') {
      skipped = true;
      error = '';
      render();
    } else if (target.id === 'github-another') {
      forget();
      render();
    }
  });

  return {
    get site() {
      return site;
    },
    get busy() {
      return !!loading;
    },
    // The site can be opened once Code Sync is connected and its content is ready.
    get ready() {
      return !!site && synced() && contentReady() && !loading;
    },
    // Forgets the site once it has been opened, so the next setup starts fresh.
    reset() {
      forget();
    },
    start() {
      if (!active) {
        active = true;
        render();
        poll();
      }
    },
    stop() {
      active = false;
      clearTimeout(timer);
      timer = null;
    },
  };
}
