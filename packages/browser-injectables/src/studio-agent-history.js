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
import { renderMarkdown } from './studio-markdown.js';
import { daPageUrl } from './studio-sites.js';

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
};
const button = (label, glyph) => {
  const node = element('button', 'small quiet', label);
  node.type = 'button';
  if (glyph) {
    node.prepend(icon(glyph));
  }
  return node;
};
const dateLabel = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, {
    dateStyle: 'medium', timeStyle: 'short',
  });
};

function transcript(record, name) {
  const log = element('div', 'agent-log agent-history-log');
  log.setAttribute('role', 'region');
  log.setAttribute('aria-label', 'Saved conversation');
  log.tabIndex = 0;
  let current = null;
  let tools = null;
  for (const event of record.events.filter((entry) => entry.type !== 'artifact')) {
    if (event.type !== 'tool') {
      tools = null;
    }
    if (['user', 'assistant'].includes(event.type)) {
      if (event.type !== 'assistant' || !current) {
        const row = element('div', `msg msg-${event.type === 'user' ? 'user' : 'agent'}`);
        row.setAttribute('aria-label', event.type === 'user' ? 'You' : name);
        const body = element('div', 'msg-body');
        body.append(element('strong', 'agent-history-speaker', event.type === 'user' ? 'You' : name));
        row.append(body);
        log.append(row);
        current = event.type === 'assistant' ? { body, text: '' } : null;
        if (event.type === 'user') {
          body.append(element('div', '', event.text));
          if (event.image) {
            const sketch = element('img', 'msg-sketch');
            sketch.src = `data:image/png;base64,${event.image}`;
            sketch.alt = 'Your block sketch';
            body.prepend(sketch);
          }
        }
      }
      if (current) {
        current.text += event.text;
        current.body.replaceChildren(
          element('strong', 'agent-history-speaker', name),
          renderMarkdown(current.text),
        );
      }
    } else {
      current = null;
      if (event.type === 'tool') {
        if (!tools) {
          const group = element('details', 'agent-history-tools');
          const summary = element('summary', '');
          group.append(summary);
          log.append(group);
          tools = { group, summary, count: 0 };
        }
        tools.count += 1;
        tools.summary.textContent = `${tools.count} tool ${tools.count === 1 ? 'step' : 'steps'}`;
        const step = element('p', 'agent-history-step');
        step.append(
          icon('tool'),
          element('span', '', event.title || event.text),
          element('span', 'hint', {
            completed: 'Done', failed: 'Failed', cancelled: 'Stopped',
          }[event.status] || 'Not completed'),
        );
        if (event.files?.length) {
          step.append(element('code', '', event.files.join(', ')));
        }
        tools.group.append(step);
      } else if (event.type === 'plan') {
        const plan = element('details', 'agent-history-plan');
        const entries = element('ol', '');
        entries.append(...(event.entries || []).map((entry) => element('li', '', entry.content)));
        plan.append(element('summary', '', 'Plan'), entries);
        log.append(plan);
      } else {
        const note = element('p', `agent-note agent-note-${event.type}`, event.text);
        if (event.files?.length && !record.artifacts?.length) {
          note.append(element('code', '', ` ${event.files.join(', ')}`));
        }
        log.append(note);
      }
    }
  }
  return log;
}

function artifactCard(studio, record, artifact) {
  const card = element('section', 'agent-history-artifact');
  let preview;
  if (artifact.kind === 'page' && typeof artifact.path === 'string'
    && artifact.path.startsWith('/') && !/[\\?#%:]/.test(artifact.path)) {
    const url = new URL(artifact.path, window.location.origin);
    if (url.origin === window.location.origin) {
      preview = url.href;
    }
  } else if (artifact.kind === 'block' && artifact.localAvailable !== false && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(artifact.name)) {
    preview = `${studio.route}/developer/playground?name=${encodeURIComponent(artifact.name)}`;
  }
  if (!preview && !(artifact.kind === 'block' && artifact.localAvailable === false
    && (artifact.archivedSources || artifact.image))) {
    return null;
  }
  let description = 'Recorded source from this conversation.';
  if (artifact.image) {
    description = 'Recorded output from this conversation.';
  } else if (preview) {
    description = 'Current local preview · Files may have changed since this conversation.';
  }
  card.append(
    element('h4', '', artifact.title),
    element('code', 'agent-history-artifact-path', artifact.path || `blocks/${artifact.name}/`),
    element('p', 'hint', description),
  );
  if (artifact.image) {
    const image = element('img', 'agent-history-artifact-image');
    image.alt = `Recorded output of ${artifact.title}`;
    image.src = `data:image/png;base64,${artifact.image}`;
    card.append(image);
  } else if (preview) {
    const frame = element('iframe', 'agent-history-artifact-preview');
    frame.title = `Current preview of ${artifact.title}`;
    frame.loading = 'lazy';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.referrerPolicy = 'no-referrer';
    frame.src = preview;
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    const viewport = element('a', 'agent-history-artifact-viewport');
    viewport.href = preview;
    viewport.target = '_blank';
    viewport.rel = 'noopener noreferrer';
    viewport.setAttribute('aria-label', `Open current preview of ${artifact.title}`);
    viewport.append(frame);
    card.append(viewport);
  }
  if (artifact.localAvailable === false) {
    card.append(element('p', 'hint', 'The local block is no longer present. Recorded artifacts are preserved here.'));
  }
  const actions = element('div', 'agent-history-artifact-actions');
  if (artifact.kind === 'page') {
    const open = button('Open in editor', 'pages');
    open.addEventListener('click', () => studio.open(artifact.path));
    actions.append(open);
  }
  const links = [
    ['Local preview', preview, 'external'],
    ['DA', daPageUrl(artifact.daUrl, artifact.path), 'da'],
    ['EDS preview', artifact.previewUrl, 'eye'],
    ['Live', artifact.liveUrl, 'globe'],
  ];
  for (const [label, href, glyph] of links) {
    let url;
    try {
      url = new URL(href);
    } catch {
      url = null;
    }
    if (url && !url.username && !url.password
      && (url.origin === window.location.origin || url.protocol === 'https:')) {
      const link = element('a', 'icon-button agent-history-artifact-link');
      link.append(icon(glyph));
      link.title = label;
      link.setAttribute('aria-label', label);
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      actions.append(link);
    }
  }
  const sources = element('details', 'agent-history-artifact-source');
  const count = artifact.files?.length || 0;
  sources.append(element('summary', '', `View ${count} ${artifact.archivedSources ? 'recorded' : 'source'} ${count === 1 ? 'file' : 'files'}`));
  const files = element('div', '');
  sources.append(files);
  let loaded = false;
  let loading = false;
  sources.addEventListener('toggle', async () => {
    if (!sources.open || loaded || loading) {
      return;
    }
    loading = true;
    files.replaceChildren(element('p', 'hint', 'Loading current source…'));
    try {
      const result = await studio.mutate(`${studio.route}/agent/history/${encodeURIComponent(record.id)}/artifact`, 'POST', { artifactId: artifact.id });
      files.replaceChildren(...result.files.map((file) => {
        const section = element('details', '');
        section.append(element('summary', '', file.path));
        const code = element('pre', '');
        code.tabIndex = 0;
        code.append(element('code', '', file.content));
        section.append(code);
        return section;
      }));
      loaded = true;
    } catch (error) {
      files.replaceChildren(element('p', 'hint', `${error.message} Close and reopen to retry.`));
    } finally {
      loading = false;
    }
  });
  card.append(actions);
  if (count) {
    card.append(sources);
  }
  return card;
}

// eslint-disable-next-line import/prefer-default-export
export function createAgentHistory(studio, { nameOf, onToggle, onNew }) {
  const toolbar = element('div', 'agent-history-toolbar');
  const toggle = button('Conversations', 'read');
  toggle.id = 'agent-history-toggle';
  toggle.setAttribute('aria-controls', 'agent-history');
  toggle.setAttribute('aria-expanded', 'false');
  const fresh = button('New chat', 'add');
  fresh.id = 'agent-new-chat';
  fresh.addEventListener('click', onNew);
  toolbar.append(toggle, fresh);

  const panel = element('div', 'agent-history');
  panel.id = 'agent-history';
  panel.hidden = true;
  const browse = element('div', 'agent-history-browse');
  const title = element('h3', '', 'Conversations');
  title.tabIndex = -1;
  const hint = element('p', 'hint', 'Saved on this machine for this project. Open a chat to read it without running the agent.');
  const search = element('input', '');
  search.type = 'search';
  search.placeholder = 'Search conversations';
  search.setAttribute('aria-label', 'Search conversations');
  const status = element('p', 'hint');
  status.setAttribute('role', 'status');
  const list = element('ul', 'agent-history-list');
  list.setAttribute('aria-label', 'Saved conversations');
  const detail = element('div', 'agent-history-detail');
  detail.hidden = true;
  browse.append(title, hint, search, status, list);
  panel.append(browse, detail);
  document.querySelector('#agent-workspace').before(toolbar, panel);

  let open = false;
  let busy = false;
  let sequence = 0;
  let records = [];
  const request = (id = '') => studio.mutate(`${studio.route}/agent/history${id ? `/${encodeURIComponent(id)}` : ''}`, 'POST', {});

  const read = async (record) => {
    if (busy) {
      return;
    }
    sequence += 1;
    const expected = sequence;
    status.textContent = 'Opening conversation…';
    try {
      const saved = await request(record.id);
      if (!open || sequence !== expected) {
        return;
      }
      const back = button('All conversations', 'undo');
      back.addEventListener('click', () => {
        sequence += 1;
        detail.hidden = true;
        browse.hidden = false;
        list.querySelector(`[data-conversation="${record.id}"]`)?.focus();
      });
      const heading = element('h3', '', record.title);
      heading.tabIndex = -1;
      const info = element('p', 'hint', `${nameOf(saved.agent)} · ${dateLabel(saved.updatedAt)}`);
      const note = element('p', 'agent-history-readonly', 'Saved conversation · Read-only. No edits or publishing actions are replayed.');
      const log = transcript(saved, nameOf(saved.agent));
      const artifacts = (saved.artifacts || [])
        .map((artifact) => artifactCard(studio, saved, artifact)).filter(Boolean);
      if (artifacts.length) {
        log.append(element('h3', 'agent-history-artifacts-title', 'Conversation artifacts'), ...artifacts);
      }
      detail.replaceChildren(back, heading, info, note, log);
      browse.hidden = true;
      detail.hidden = false;
      status.textContent = '';
      heading.focus();
      if (artifacts.length) {
        log.scrollTop = log.scrollHeight;
      }
    } catch (error) {
      if (open && sequence === expected) {
        status.textContent = `Could not open this conversation: ${error.message}`;
      }
    }
  };

  const filter = () => {
    const query = search.value.trim().toLocaleLowerCase();
    const visible = records.filter((record) => `${record.title} ${nameOf(record.agent)}`.toLocaleLowerCase().includes(query));
    list.replaceChildren(...visible.map((record) => {
      const item = element('li', '');
      const choose = button(record.title);
      choose.dataset.conversation = record.id;
      choose.disabled = busy;
      choose.append(element('span', 'hint', `${nameOf(record.agent)} · ${dateLabel(record.updatedAt)} · ${record.messages} messages`));
      choose.addEventListener('click', () => read(record));
      item.append(choose);
      return item;
    }));
    status.textContent = '';
    if (!visible.length) {
      status.textContent = records.length ? 'No conversations match your search.'
        : 'No saved conversations yet. Start a chat; it will be saved here automatically.';
    }
  };
  search.addEventListener('input', filter);

  const close = () => {
    open = false;
    sequence += 1;
    panel.hidden = true;
    toggle.replaceChildren(icon('read'), document.createTextNode('Conversations'));
    toggle.setAttribute('aria-expanded', 'false');
    onToggle(false);
  };
  toggle.addEventListener('click', async () => {
    if (open) {
      close();
      return;
    }
    if (busy) {
      return;
    }
    open = true;
    sequence += 1;
    const expected = sequence;
    panel.hidden = false;
    browse.hidden = false;
    detail.hidden = true;
    records = [];
    list.replaceChildren();
    search.value = '';
    status.textContent = 'Loading conversations…';
    toggle.replaceChildren(icon('undo'), document.createTextNode('Back to chat'));
    toggle.setAttribute('aria-expanded', 'true');
    onToggle(true);
    title.focus();
    try {
      const result = await request();
      if (open && sequence === expected) {
        records = result.conversations;
        filter();
        if (result.warning) {
          status.textContent = result.warning;
        }
      }
    } catch (error) {
      if (open && sequence === expected) {
        status.textContent = `Could not load conversations: ${error.message} Close and reopen Conversations to retry.`;
      }
    }
  });

  return {
    get isOpen() { return open; },
    close,
    update(state) {
      busy = ['connecting', 'loading', 'working'].includes(state);
      toggle.disabled = busy && !open;
      toggle.title = busy ? 'Finish or stop the current turn before browsing conversations.' : '';
      fresh.disabled = busy;
      list.querySelectorAll('button').forEach((choose) => {
        choose.toggleAttribute('disabled', busy);
      });
    },
  };
}
