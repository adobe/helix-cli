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
import { daPageUrl } from './studio-sites.js';

export function toggleForm(toggle, panel, open = panel.hidden) {
  const form = panel;
  form.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  if (open) {
    form.querySelector('input')?.focus();
  }
}

export function normalizePath(value) {
  const trimmed = value.trim().toLowerCase().replace(/\s+/g, '-').replace(/\.html$/, '');
  return `/${trimmed.replace(/^\/+/, '')}`;
}

function treeOf(pages) {
  const root = { folders: new Map(), pages: [] };
  for (const page of pages) {
    const segments = page.path.split('/').filter(Boolean);
    const name = page.path.endsWith('/') ? 'index' : segments.pop();
    let parent = root;
    let path = '';
    for (const segment of segments) {
      path += `/${segment}`;
      if (!parent.folders.has(segment)) {
        parent.folders.set(segment, {
          name: segment, path, folders: new Map(), pages: [], count: 0,
        });
      }
      parent = parent.folders.get(segment);
      parent.count += 1;
    }
    parent.pages.push({ name: `${name || 'index'}.html`, page });
  }
  return root;
}

// eslint-disable-next-line import/prefer-default-export
export function initPages(studio) {
  const list = document.querySelector('#page-list');
  if (!list) {
    return;
  }
  const search = document.querySelector('#page-search');
  const form = document.querySelector('#new-page-form');
  const input = document.querySelector('#new-page-path');
  const copy = document.querySelector('#new-page-copy');
  const toggle = document.querySelector('#new-page-toggle');
  const summary = document.querySelector('#page-summary');
  const count = document.querySelector('#page-count');
  const refreshButton = document.querySelector('#page-refresh');
  let pages = [];
  let generation = 0;
  let focusedKey;
  let typed = '';
  let typedAt = 0;
  let lastQuery = '';
  const expanded = new Set();
  const searchExpansion = new Map();
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  list.classList.add('page-tree', 'studio-tree');
  form.querySelector('button').dataset.idle = '';
  toggle.addEventListener('click', () => toggleForm(toggle, form));

  const visibleItems = () => [...list.querySelectorAll('[role="treeitem"]')]
    .filter((item) => !item.closest('[hidden]'));
  const focusItem = (item, move = true) => {
    if (!item) {
      return;
    }
    list.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
    item.setAttribute('tabindex', '0');
    focusedKey = item.dataset.treeKey;
    if (move) {
      item.focus({ preventScroll: true });
      item.firstElementChild.scrollIntoView({ block: 'nearest' });
    }
  };

  const render = () => {
    const restoreFocus = list.contains(document.activeElement);
    const query = search.value.trim().toLowerCase();
    if (query !== lastQuery) {
      searchExpansion.clear();
      lastQuery = query;
    }
    const visible = pages.filter((page) => `${page.title} ${page.path}`.toLowerCase().includes(query));
    if (count) {
      count.textContent = pages.length;
    }
    if (summary) {
      summary.textContent = query ? `${visible.length} of ${pages.length} pages`
        : `${pages.length} local page${pages.length === 1 ? '' : 's'} in content/`;
    }
    list.setAttribute('role', visible.length ? 'tree' : 'list');
    const appendBranch = (branch, parent, level) => {
      const byName = (a, b) => collator.compare(a.name, b.name);
      const nodes = [...[...branch.folders.values()].sort(byName), ...branch.pages.sort(byName)];
      for (const node of nodes) {
        const { page } = node;
        const folder = !page;
        const open = folder
          && (query ? searchExpansion.get(node.path) ?? true : expanded.has(node.path));
        const current = !folder && page.path === studio.pagePath;
        const item = document.createElement('li');
        item.setAttribute('role', 'treeitem');
        item.setAttribute('aria-level', level);
        item.setAttribute('aria-label', node.name);
        item.setAttribute('aria-selected', String(current));
        item.tabIndex = -1;
        item.dataset.treeKey = folder ? `folder:${node.path}` : `page:${page.path}`;
        item.title = folder ? `content${node.path}/`
          : [page.title !== page.path ? page.title : '', page.path, page.fragment ? 'Shared on every page' : ''].filter(Boolean).join('\n');
        item.setAttribute('aria-description', item.title);
        if (folder) {
          item.dataset.folderPath = node.path;
          item.setAttribute('aria-expanded', String(!!open));
        } else {
          item.dataset.pagePath = page.path;
        }
        const row = document.createElement('div');
        row.className = 'select page-tree-row tree-row';
        const chevron = folder ? icon('chevron-right') : document.createElement('span');
        chevron.classList.add('page-tree-chevron', 'tree-chevron');
        chevron.setAttribute('aria-hidden', 'true');
        const text = document.createElement('span');
        text.className = 'label';
        const name = document.createElement('span');
        name.textContent = node.name;
        text.append(name);
        let symbol = page?.fragment ? 'section' : 'pages';
        if (folder) {
          symbol = open ? 'folder-open' : 'folder';
        }
        row.append(chevron, icon(symbol), text);
        const daUrl = page && daPageUrl(studio.project?.daUrl, page.path);
        if (daUrl) {
          const link = document.createElement('a');
          link.href = daUrl;
          link.className = 'icon-button page-da-link';
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.setAttribute('aria-label', `Open ${page.path} in DA`);
          link.dataset.tip = `Open ${page.path} in DA`;
          link.append(icon('da'));
          link.addEventListener('click', (event) => event.stopPropagation());
          row.append(link);
        }
        if (folder) {
          const total = document.createElement('small');
          total.className = 'page-tree-count tree-count';
          total.textContent = node.count;
          row.append(total);
        }
        row.addEventListener('click', () => {
          focusItem(item);
          if (folder) {
            if (query) {
              searchExpansion.set(node.path, !open);
            } else if (open) {
              expanded.delete(node.path);
            } else {
              expanded.add(node.path);
            }
            render();
          } else {
            studio.open(page.path);
          }
        });
        if (current) {
          row.setAttribute('aria-current', 'page');
          const del = iconButton('delete', `Delete ${page.path}`, { className: 'row-action' });
          del.dataset.idle = '';
          del.dataset.edit = '';
          del.disabled = studio.busy;
          del.tabIndex = -1;
          del.addEventListener('click', (event) => event.stopPropagation());
          // eslint-disable-next-line no-use-before-define
          del.addEventListener('click', remove);
          row.append(del);
        }
        item.append(row);
        if (folder) {
          const group = document.createElement('ul');
          group.className = 'tree-children';
          group.setAttribute('role', 'group');
          group.hidden = !open;
          appendBranch(node, group, level + 1);
          item.append(group);
        }
        parent.append(item);
      }
    };
    const fragment = document.createDocumentFragment();
    appendBranch(treeOf(visible), fragment, 1);
    list.replaceChildren(fragment);
    const items = visibleItems();
    focusItem(items.find((item) => item.dataset.treeKey === focusedKey)
      || items.find((item) => item.getAttribute('aria-selected') === 'true') || items[0], restoreFocus);
    if (!list.children.length) {
      const empty = document.createElement('li');
      empty.className = 'empty';
      const title = document.createElement('strong');
      title.textContent = pages.length ? 'No matching pages' : 'No local pages yet';
      const hint = document.createElement('span');
      hint.textContent = pages.length ? 'Try another title or path.' : 'Create a document to start editing this site.';
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'quiet';
      action.textContent = pages.length ? 'Clear search' : 'Create page';
      action.addEventListener('click', () => {
        if (pages.length) {
          search.value = '';
          render();
          search.focus();
        } else {
          toggleForm(toggle, form, true);
        }
      });
      empty.append(title, hint, action);
      list.append(empty);
    }
  };

  list.addEventListener('focusin', (event) => {
    focusItem(event.target.closest('[role="treeitem"]'), false);
  });
  list.addEventListener('keydown', (event) => {
    const item = event.target;
    if (!item.matches('[role="treeitem"]') || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const items = visibleItems();
    const index = items.indexOf(item);
    const folder = item.hasAttribute('aria-expanded');
    const open = item.getAttribute('aria-expanded') === 'true';
    const row = item.firstElementChild;
    const key = event.key;
    if (['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End', 'Enter', ' ', 'Delete'].includes(key)) {
      event.preventDefault();
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        focusItem(items[Math.max(0, Math.min(items.length - 1, index + (key === 'ArrowDown' ? 1 : -1)))]);
      } else if (key === 'Home' || key === 'End') {
        focusItem(items[key === 'Home' ? 0 : items.length - 1]);
      } else if (key === 'ArrowRight' && folder) {
        if (open) {
          focusItem(item.querySelector('[role="group"] > [role="treeitem"]'));
        } else {
          row.click();
        }
      } else if (key === 'ArrowLeft') {
        if (folder && open) {
          row.click();
        } else {
          focusItem(item.parentElement.closest('[role="treeitem"]'));
        }
      } else if (key === 'Enter' || key === ' ') {
        row.click();
      } else if (key === 'Delete') {
        row.querySelector('.row-action')?.click();
      }
    } else if (key.length === 1) {
      typed = Date.now() - typedAt < 700 ? `${typed}${key.toLowerCase()}` : key.toLowerCase();
      typedAt = Date.now();
      const following = [...items.slice(index + 1), ...items.slice(0, index + 1)];
      let match = following.find((node) => node.getAttribute('aria-label').toLowerCase().startsWith(typed));
      if (!match) {
        typed = key.toLowerCase();
        match = following.find((node) => node.getAttribute('aria-label').toLowerCase().startsWith(typed));
      }
      if (match) {
        event.preventDefault();
        focusItem(match);
      }
    }
  });

  const refresh = async () => {
    generation += 1;
    const current = generation;
    list.setAttribute('aria-busy', 'true');
    if (refreshButton) {
      refreshButton.disabled = true;
    }
    try {
      const result = await studio.request(`${studio.route}/pages`);
      if (current !== generation) {
        return;
      }
      ({ pages } = result);
      render();
    } catch (error) {
      if (current === generation) {
        if (summary) {
          summary.textContent = 'Pages unavailable. Use Refresh pages to try again.';
        }
        studio.message(error.message, true);
      }
    } finally {
      if (current === generation) {
        list.setAttribute('aria-busy', 'false');
        if (refreshButton) {
          refreshButton.disabled = studio.busy;
        }
      }
    }
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (studio.busy || !(await studio.confirmDiscard()) || studio.busy) {
      return;
    }
    const target = normalizePath(input.value);
    studio.setBusy(true);
    let created = false;
    try {
      await studio.mutate(`${studio.route}/pages`, 'POST', {
        path: target,
        ...(copy.checked && studio.pagePath ? { from: studio.pagePath } : {}),
      });
      created = true;
      input.value = '';
      copy.checked = false;
      toggleForm(toggle, form, false);
    } catch (error) {
      studio.message(error.message, true);
    } finally {
      studio.setBusy(false);
    }
    if (created) {
      await studio.open(target, { force: true });
      studio.showTab('outline');
      await refresh();
    }
  });

  async function remove() {
    const target = studio.pagePath;
    const { revision } = studio;
    if (studio.busy || !target || !(await studio.confirm({
      title: 'Delete this page?',
      description: `${target} will be deleted from content/, including any unsaved changes. This cannot be undone in Studio.`,
      confirmLabel: 'Delete page',
      danger: true,
    })) || studio.busy || studio.pagePath !== target) {
      return;
    }
    studio.setBusy(true);
    let removed = false;
    try {
      await studio.mutate(`${studio.route}/page?path=${encodeURIComponent(target)}`, 'DELETE', { revision });
      removed = true;
    } catch (error) {
      studio.message(error.message, true);
    } finally {
      studio.setBusy(false);
    }
    if (removed) {
      await refresh();
      const next = pages.find((page) => !page.fragment) || pages[0];
      studio.clear();
      if (!next || !(await studio.open(next.path, { force: true }))) {
        studio.message(`Deleted ${target}. Create a page to continue editing.`);
      } else {
        studio.message(`Deleted ${target}.`);
      }
    }
  }

  search.addEventListener('input', render);
  refreshButton?.addEventListener('click', refresh);
  studio.on('page', () => {
    const segments = (studio.pagePath || '').split('/').filter(Boolean);
    if (!studio.pagePath?.endsWith('/')) {
      segments.pop();
    }
    let path = '';
    for (const segment of segments) {
      path += `/${segment}`;
      expanded.add(path);
    }
    focusedKey = studio.pagePath ? `page:${studio.pagePath}` : null;
    render();
  });
  studio.on('saved', refresh);
  studio.on('project-changed', refresh);
  refresh();
}
