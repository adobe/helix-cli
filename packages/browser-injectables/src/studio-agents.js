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
import { renderMarkdown, lineDiff } from './studio-markdown.js';
import { createDrawDialog } from './studio-draw.js';
import { createSessionDialog } from './studio-session.js';
import { executeStudioAction } from './studio-agent-tools.js';
import { createAgentHistory } from './studio-agent-history.js';
import {
  isBlock, isSection, blockInfo, excerpt,
} from './studio-model.js';

const LAST_AGENT = 'aem-studio-agent';
const LAST_SESSION = 'aem-studio-agent-session';
const AUTO_APPROVE = 'aem-studio-ai-auto';

const TOOL_ICONS = {
  edit: 'file',
  read: 'read',
  execute: 'terminal',
  fetch: 'globe',
  search: 'search',
  delete: 'delete',
  move: 'external',
  think: 'sparkles',
};
const TOOL_STATUS = {
  pending: 'Queued',
  in_progress: 'Running',
  completed: 'Done',
  failed: 'Failed',
  cancelled: 'Stopped',
};
const APPROVAL_TITLES = {
  edit: 'Allow this file edit?',
  delete: 'Allow this file deletion?',
  move: 'Allow this file move?',
  execute: 'Allow this command?',
  fetch: 'Allow this web request?',
};

export const SUGGESTIONS = [
  {
    icon: 'file',
    label: 'Create page from PDF',
    prompt: () => 'Create a polished new page from this local PDF using suitable existing project blocks. Save locally and show me the preview; do not publish yet. PDF path: ',
  },
  {
    icon: 'blocks',
    label: 'Create a block',
    prompt: () => 'Create a new block for this project called ',
  },
  {
    icon: 'wand',
    label: "Improve this section's copy",
    prompt: (selection) => (selection
      ? 'Improve the copy in the selected content. Make it clearer, more concise and more engaging. Keep the meaning, the block structure and all links.'
      : 'Improve the copy in the first section of this page. Make it clearer, more concise and more engaging. Keep the meaning, the block structure and all links.'),
    send: true,
  },
  {
    icon: 'image',
    label: 'Generate alt text',
    prompt: () => 'Add concise, descriptive alt text to every image on this page that is missing it or uses a generic description. Leave everything else unchanged.',
    send: true,
  },
  {
    icon: 'accessibility',
    label: 'Check accessibility',
    prompt: () => 'Review this page for accessibility issues such as heading order, vague link text, missing alt text and unclear labels. List what you find, then fix the content issues you can.',
    send: true,
  },
  {
    icon: 'translate',
    label: 'Translate page',
    prompt: () => 'Translate the text on this page into ',
  },
];

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
};

const monogram = (id, name) => {
  const initials = (name || id || 'AI').split(/\s+/).map((word) => word[0]).join('');
  const mark = element('span', 'agent-monogram', initials.slice(0, 2).toUpperCase());
  mark.dataset.agent = id || '';
  mark.setAttribute('aria-hidden', 'true');
  return mark;
};

const storage = {
  get(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Private browsing may disable persistent storage.
    }
  },
};

// WebKit needs explicit horizontal keyboard scrolling for preformatted regions.
function scrollable(node, label) {
  const region = node;
  region.tabIndex = 0;
  region.setAttribute('role', 'region');
  region.setAttribute('aria-label', label);
  region.addEventListener('keydown', (event) => {
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (direction && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      region.scrollLeft += direction * 40;
    }
  });
  return region;
}

function diffView(lines) {
  const view = scrollable(element('div', 'agent-diff'), 'Proposed file changes');
  for (const { kind, text } of lines) {
    const line = element('span', 'diff-line', text || ' ');
    line.dataset.kind = kind;
    view.append(line);
  }
  return view;
}

function unifiedDiff(text) {
  return text.split('\n').map((line) => {
    let kind = 'same';
    if (/^(\+\+\+|---)\s/.test(line) || line.startsWith('@@')) {
      kind = 'meta';
    } else if (line.startsWith('+')) {
      kind = 'added';
    } else if (line.startsWith('-')) {
      kind = 'removed';
    }
    return { kind, text: line };
  });
}

// eslint-disable-next-line import/prefer-default-export
export function initAgentWorkspace(studio) {
  const $ = (selector) => document.querySelector(selector);
  const dock = $('#panel-ai');
  const list = $('#agent-list');
  if (!dock || !list) {
    return;
  }
  const badge = $('#agent-status');
  const refresh = $('#agent-refresh');
  const setup = $('#agent-workspace');
  const conversation = $('#agent-conversation');
  const log = $('#agent-log');
  const permissions = $('#agent-permissions');
  const form = $('#agent-form');
  const prompt = $('#agent-prompt');
  const send = $('#agent-send');
  const stop = $('#agent-stop');
  const auto = $('#agent-auto');
  const terminalButtons = [$('#agent-terminal'), $('#agent-terminal-ended')].filter(Boolean);
  const drawButton = $('#agent-draw');
  const disconnect = $('#agent-disconnect');
  const connection = $('#agent-connection');
  const suggestions = $('#agent-suggestions');
  const ended = $('#agent-ended');
  const selectionChip = $('#agent-selection');
  const pageChip = dock.querySelector('[data-chip="page"]');
  const launcher = $('#tab-ai');
  const typing = element('div', 'agent-typing');
  typing.setAttribute('aria-hidden', 'true');
  typing.append(element('span', 'agent-dots'), element('span', 'agent-typing-label'));
  typing.firstChild.append(element('span'), element('span'), element('span'));
  typing.hidden = true;
  log.after(typing);

  let state = 'disconnected';
  let activity = null;
  let cancelling = false;
  let autoApprove = false;
  let handoff = null;
  let canDraw = false;
  let building = null;
  const drafts = new Map();
  let sequence = 0;
  let completedTurn = 0;
  let primed = false;
  let loading = false;
  let timer;
  let permissionKey = '';
  let activeAgent = storage.get(LAST_AGENT);
  let pendingApprovals = 0;
  let resuming = false;
  let epoch = 0;
  let messages = 0;
  let selection = null;
  let includeSelection = true;
  let current = null;
  let pageSync = Promise.resolve();
  let pageSyncQueued = false;
  const clientId = window.crypto.randomUUID();
  const handledActions = new Set();
  let activeActions = new Set();
  let contextTimer;
  let historyError = '';
  let savedChats;
  const contextBody = () => ({
    clientId,
    page: studio.pagePath || null,
    revision: studio.revision,
    dirty: studio.dirty,
    ...(studio.dirty ? { html: (studio.html || '').slice(0, 128000) } : {}),
    ...(selection && includeSelection ? {
      selection: { section: selection.section, name: selection.name, text: selection.text },
    } : {}),
  });
  let contextRequest = Promise.resolve();
  const publishContext = () => {
    clearTimeout(contextTimer);
    const context = contextBody();
    contextRequest = contextRequest.then(() => studio.mutate(`${studio.route}/agent/context`, 'POST', context))
      .catch(() => {
        // Message submission validates the context again and reports any failure.
      });
    return contextRequest;
  };

  // Reloads the open page as soon as the agent changes it on disk, rather than at turn end.
  const reloadChangedPage = async () => {
    const page = studio.pagePath;
    const { revision } = studio;
    if (!page || studio.dirty || studio.busy) {
      return;
    }
    let latest;
    try {
      latest = await studio.request(`${studio.route}/page/revision?path=${encodeURIComponent(page)}`);
    } catch {
      // The file may be mid-write or removed; the turn-end reload reports problems.
      return;
    }
    if (latest.revision === revision || studio.pagePath !== page || studio.revision !== revision
      || studio.dirty || studio.busy) {
      return;
    }
    const view = studio.editor?.ownerDocument.defaultView;
    const scroll = view ? [view.scrollX, view.scrollY] : null;
    if (await studio.open(page, { force: true }) && scroll) {
      studio.editor?.ownerDocument.defaultView.scrollTo(...scroll);
    }
  };
  const syncOpenPage = () => {
    if (!pageSyncQueued) {
      pageSyncQueued = true;
      pageSync = pageSync.then(() => {
        pageSyncQueued = false;
        return reloadChangedPage();
      });
    }
    return pageSync;
  };
  const names = new Map();
  const keyed = new Map();

  const action = (resource, body = {}) => studio.mutate(`${studio.route}/agent/${resource}`, 'POST', body);
  const showError = (error) => studio.message(error.message, true);
  const agentName = (id = activeAgent) => names.get(id) || id || 'Agent';

  const syncView = () => {
    const browsing = savedChats.isOpen;
    savedChats.update(state);
    const connected = state !== 'disconnected';
    const history = log.children.length > 0;
    setup.hidden = browsing || connected || history;
    conversation.hidden = browsing || (!connected && !history);
    if ($('#agent-current-page')) {
      $('#agent-current-page').hidden = browsing;
    }
    ended.hidden = connected || !history;
    form.hidden = !connected;
    disconnect.hidden = browsing || !connected;
    terminalButtons.forEach((button) => {
      const inHeader = button.id === 'agent-terminal';
      // eslint-disable-next-line no-param-reassign
      button.hidden = browsing || !handoff || state === 'connecting' || inHeader !== connected;
    });
    const working = state === 'working';
    send.hidden = working;
    send.disabled = state !== 'ready' || pendingApprovals > 0;
    stop.hidden = !working;
    stop.disabled = cancelling;
    if (auto) {
      auto.checked = autoApprove;
      auto.disabled = !['ready', 'working'].includes(state);
      form.dataset.auto = String(autoApprove);
    }
    suggestions.hidden = state !== 'ready' || messages > 0 || pendingApprovals > 0;
    if (drawButton) {
      drawButton.hidden = !connected || !canDraw;
      drawButton.disabled = state !== 'ready' || pendingApprovals > 0;
    }
    suggestions.querySelectorAll('[data-action="draw"]').forEach((button) => {
      // eslint-disable-next-line no-param-reassign
      button.hidden = !canDraw;
    });
    for (const button of list.querySelectorAll('button')) {
      button.disabled = connected;
    }
    let label = 'Not connected';
    let indicator = state;
    if (connected) {
      label = {
        connecting: resuming ? `Resuming ${agentName()} session…` : `Connecting to ${agentName()}…`,
        loading: `Resuming ${agentName()} session…`,
        ready: `${agentName()} · Ready`,
        working: `${agentName()} · ${cancelling ? 'Stopping…' : 'Working…'}`,
      }[state] || state;
      if (pendingApprovals) {
        label = `${agentName()} · Awaiting your approval`;
        indicator = 'approval';
      } else if (autoApprove && state !== 'connecting') {
        label += ' · Auto-approve on';
      }
    }
    connection.textContent = label;
    connection.dataset.state = indicator;
    launcher?.setAttribute('data-agent-state', indicator);
    typing.hidden = !working || pendingApprovals > 0;
    let typingLabel = {
      thinking: 'Thinking…', writing: 'Writing…', tool: 'Working on your project…',
    }[activity] || 'Working…';
    if (building) {
      typingLabel = `Building the ${building} block from your sketch…`;
    }
    if (cancelling) {
      typingLabel = 'Stopping…';
    }
    typing.lastChild.textContent = typingLabel;
  };

  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const scrollToEnd = () => {
    log.scrollTop = log.scrollHeight;
  };

  const message = (role) => {
    const wrapper = element('div', `msg msg-${role}`);
    wrapper.dataset.type = role === 'user' ? 'user' : 'assistant';
    wrapper.setAttribute('aria-label', role === 'user' ? 'You' : agentName());
    if (role !== 'user') {
      wrapper.append(monogram(activeAgent, agentName()));
    }
    const body = element('div', 'msg-body');
    wrapper.append(body);
    log.append(wrapper);
    return { wrapper, body, text: '' };
  };

  const toolGroup = () => {
    const last = log.lastElementChild;
    if (last?.classList.contains('tool-group')) {
      return last;
    }
    const group = element('details', 'tool-group');
    group.open = true;
    const summary = element('summary');
    summary.append(icon('tool'), element('span', 'tool-group-label'), element('span', 'tool-group-files'));
    group.append(summary, element('ul', 'tool-list'));
    log.append(group);
    return group;
  };

  const updateGroup = (group) => {
    const tools = [...group.querySelectorAll('.tool')];
    const running = tools.some((tool) => ['pending', 'in_progress'].includes(tool.dataset.status));
    const files = new Set(tools.flatMap((tool) => (tool.dataset.files ? tool.dataset.files.split('\n') : [])));
    const label = group.querySelector('.tool-group-label');
    const count = group.querySelector('.tool-group-files');
    group.setAttribute('data-running', String(running));
    label.textContent = `${running ? 'Working' : 'Used'} · ${tools.length} step${tools.length === 1 ? '' : 's'}`;
    count.textContent = files.size ? `${files.size} file${files.size === 1 ? '' : 's'}` : '';
  };

  const renderTool = (event) => {
    let node = keyed.get(event.id);
    if (!node) {
      const group = toolGroup();
      node = element('li', 'tool');
      node.append(icon(TOOL_ICONS[event.kind] || 'tool'), element('span', 'tool-title'), element('span', 'tool-files'), element('span', 'tool-status'));
      group.querySelector('.tool-list').append(node);
      keyed.set(event.id, node);
    }
    node.dataset.status = event.status || 'pending';
    node.dataset.kind = event.kind || 'other';
    node.querySelector('.tool-title').textContent = event.title || event.text || 'Tool';
    const files = event.files || [];
    node.dataset.files = files.join('\n');
    node.querySelector('.tool-files').replaceChildren(...files.slice(0, 3).map((file) => {
      const code = element('code', '', file.split('/').pop());
      code.title = file;
      return code;
    }), ...(files.length > 3 ? [element('span', 'hint', `+${files.length - 3}`)] : []));
    const status = node.querySelector('.tool-status');
    status.textContent = TOOL_STATUS[node.dataset.status] || node.dataset.status;
    if (event.autoApproved && !node.querySelector('.tool-auto')) {
      const marker = element('span', 'tool-auto', 'Auto');
      marker.title = 'Approved automatically';
      status.before(marker);
    }
    updateGroup(node.closest('.tool-group'));
  };

  const renderPlan = (event) => {
    let card = keyed.get(event.id);
    if (!card) {
      card = element('section', 'plan-card');
      card.setAttribute('aria-label', 'Agent plan');
      const head = element('div', 'plan-head');
      head.append(element('strong', '', 'Plan'), element('span', 'plan-progress'));
      card.append(head, element('ol', 'plan-list'));
      log.append(card);
      keyed.set(event.id, card);
    }
    const entries = event.entries || [];
    const done = entries.filter((entry) => entry.status === 'completed').length;
    card.querySelector('.plan-progress').textContent = `${done} of ${entries.length} done`;
    card.querySelector('.plan-list').replaceChildren(...entries.map((entry) => {
      const item = element('li', '', entry.content);
      item.dataset.status = entry.status;
      item.prepend(element('span', 'plan-check'));
      return item;
    }));
  };

  const renderTurn = (event) => {
    log.querySelectorAll('.tool-group').forEach((group) => {
      if (group.querySelectorAll('.tool').length > 3) {
        group.removeAttribute('open');
      }
    });
    const stopped = event.stopReason === 'cancelled';
    const card = element('section', 'turn-card');
    card.dataset.type = 'turn';
    card.dataset.stopped = String(stopped);
    const head = element('div', 'turn-head');
    head.append(icon(stopped ? 'stop' : 'check'), element('strong', '', stopped ? 'Stopped' : 'Done'), element('span', 'hint', event.text));
    card.append(head);
    const files = event.files || [];
    if (files.length) {
      const changed = element('ul', 'turn-files');
      changed.setAttribute('aria-label', 'Files changed in this turn');
      changed.append(...files.map((file) => {
        const item = element('li');
        item.append(icon('file'), element('code', '', file));
        return item;
      }));
      card.append(changed);
    }
    if (event.draft) {
      // eslint-disable-next-line no-use-before-define
      card.append(draftControls(event.draft));
    }
    if (event.experiment) {
      const compare = element('button', 'small primary', 'Compare variants');
      compare.type = 'button';
      compare.prepend(icon('eye'));
      compare.addEventListener('click', () => studio.emit('block-variants', { id: event.experiment }));
      card.append(compare);
    }
    const tools = element('div', 'tools');
    const review = element('button', 'small', 'Review changes');
    review.type = 'button';
    review.prepend(icon('changes'));
    review.addEventListener('click', () => {
      studio.showTab('changes');
      document.querySelector('#tab-changes')?.focus();
    });
    tools.append(review);
    if (studio.pagePath) {
      const reload = element('button', 'small quiet', 'Reload page');
      reload.type = 'button';
      reload.prepend(icon('refresh'));
      reload.addEventListener('click', () => studio.open(studio.pagePath));
      tools.append(reload);
    }
    card.append(tools);
    log.append(card);
  };

  const renderNote = (event) => {
    const note = element('p', `agent-note agent-note-${event.type}`);
    note.dataset.type = event.type;
    if (event.type === 'error') {
      note.setAttribute('role', 'alert');
      note.append(icon('alert'));
    }
    note.append(element('span', '', event.text));
    log.append(note);
  };

  const renderPermission = (permission) => {
    const tool = permission.tool || {};
    const input = tool.rawInput || {};
    const card = element('section', 'approval-card');
    const head = element('div', 'approval-head');
    head.append(icon(TOOL_ICONS[tool.kind] || 'tool'));
    const titles = element('div');
    titles.append(element('h3', '', APPROVAL_TITLES[tool.kind] || 'Allow this tool request?'), element('p', 'agent-tool-title', tool.title || tool.kind || 'Review this tool request'));
    head.append(titles);
    card.append(head);
    const contentDiff = (tool.content || []).find((entry) => entry?.type === 'diff');
    const file = element('code', 'approval-file', input.fileName || input.path || contentDiff?.path || tool.locations?.[0]?.path || '');
    file.hidden = !file.textContent;
    card.append(file);
    let detail;
    if (tool.kind === 'edit' && typeof input.diff === 'string') {
      detail = diffView(unifiedDiff(input.diff));
    } else if (contentDiff) {
      detail = diffView(lineDiff(contentDiff.oldText, contentDiff.newText));
    } else if (typeof input.command === 'string') {
      detail = scrollable(element('pre', 'approval-command', `$ ${input.command}`), 'Command to run');
    } else {
      detail = scrollable(element('pre', 'approval-json', JSON.stringify(tool, null, 2)), 'Tool request details');
    }
    card.append(detail);
    const buttons = element('div', 'approval-actions');
    const choose = (optionId) => {
      const expected = epoch;
      buttons.querySelectorAll('button').forEach((button) => button.setAttribute('disabled', ''));
      action('permission', { id: permission.id, optionId })
        // eslint-disable-next-line no-use-before-define
        .then((result) => render(result, expected)).catch((error) => {
          if (expected !== epoch) {
            return;
          }
          permissionKey = '';
          showError(error);
        });
    };
    const allow = permission.options.find((option) => option.kind === 'allow_once');
    const reject = permission.options.find((option) => option.kind === 'reject_once');
    if (allow) {
      const button = element('button', 'primary', 'Allow');
      button.type = 'button';
      button.dataset.approval = 'allow';
      button.dataset.tip = 'Allow once (Ctrl / ⌘ Enter)';
      button.prepend(icon('check'));
      button.addEventListener('click', () => choose(allow.optionId));
      const all = element('button', '', 'Allow all');
      all.type = 'button';
      all.dataset.approval = 'all';
      all.dataset.tip = 'Allow this and every later request in this conversation';
      all.prepend(icon('check'));
      all.addEventListener('click', () => {
        buttons.querySelectorAll('button').forEach((other) => other.setAttribute('disabled', ''));
        // eslint-disable-next-line no-use-before-define
        setAuto(true);
      });
      buttons.append(button, all);
    }
    const deny = element('button', '', 'Deny');
    deny.type = 'button';
    deny.dataset.approval = 'deny';
    deny.prepend(icon('close'));
    deny.addEventListener('click', () => choose(reject ? reject.optionId : null));
    buttons.append(deny);
    card.append(buttons);
    const full = element('details', 'approval-raw');
    full.hidden = detail.classList.contains('approval-json');
    const raw = scrollable(element('pre', '', JSON.stringify(tool, null, 2)), 'Full tool request JSON');
    full.append(element('summary', '', 'Full request'), raw);
    card.append(full);
    return card;
  };

  const render = async (snapshot, expected = epoch) => {
    if (expected !== epoch) {
      return;
    }
    if (snapshot.historyError && snapshot.historyError !== historyError) {
      showError(new Error(snapshot.historyError));
    }
    historyError = snapshot.historyError || '';
    state = snapshot.state;
    activeAgent = snapshot.agent || activeAgent;
    activity = snapshot.activity || null;
    cancelling = Boolean(snapshot.cancelling);
    autoApprove = Boolean(snapshot.autoApprove);
    if ('handoff' in snapshot) {
      handoff = snapshot.handoff || null;
    }
    canDraw = Boolean(snapshot.images);
    activeActions = new Set((snapshot.actions || []).map(({ id }) => id));
    const isActionActive = (id) => expected === epoch && state === 'working'
      && !cancelling && activeActions.has(id);
    for (const requested of snapshot.actions || []) {
      if (requested.clientId === clientId && !handledActions.has(requested.id)) {
        handledActions.add(requested.id);
        if (handledActions.size > 512) {
          handledActions.delete(handledActions.values().next().value);
        }
        const isCurrent = isActionActive.bind(null, requested.id);
        executeStudioAction(studio, requested, isCurrent).then(async (result) => {
          await publishContext();
          await action(`actions/${requested.id}`, { clientId, result });
        }).catch(async (error) => {
          showError(error);
          await action(`actions/${requested.id}`, { clientId, error: error.message }).catch(() => {});
        });
      }
    }
    building = snapshot.draft || null;
    const reviews = [];
    pendingApprovals = snapshot.permissions.length;
    const follow = nearBottom();
    const touched = new Set();
    const after = sequence;
    for (const event of snapshot.events.filter((entry) => entry.sequence > after)) {
      sequence = Math.max(sequence, event.sequence);
      if (event.id && event.type === 'tool') {
        renderTool(event);
      } else if (event.id && event.type === 'plan') {
        renderPlan(event);
      } else if (event.type === 'assistant') {
        if (!current || log.lastElementChild !== current.wrapper) {
          current = message('agent');
        }
        current.text += event.text;
        touched.add(current);
      } else if (event.type === 'user') {
        messages += 1;
        current = null;
        const sent = message('user');
        sent.body.textContent = event.text;
        if (typeof event.image === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(event.image)) {
          const sketch = element('img', 'msg-sketch');
          sketch.src = `data:image/png;base64,${event.image}`;
          sketch.alt = 'Your block sketch';
          sent.body.prepend(sketch);
        }
      } else if (event.type === 'turn') {
        current = null;
        renderTurn(event);
        if (event.draft && primed) {
          reviews.push(event.draft);
        }
      } else if (event.type !== 'artifact') {
        current = null;
        renderNote(event);
      }
    }
    touched.forEach((entry) => entry.body.replaceChildren(renderMarkdown(entry.text)));
    const nextPermissionKey = JSON.stringify(snapshot.permissions);
    if (permissionKey !== nextPermissionKey) {
      permissionKey = nextPermissionKey;
      const focused = dock.contains(document.activeElement);
      permissions.replaceChildren(...snapshot.permissions.map(renderPermission));
      if (focused && snapshot.permissions.length) {
        permissions.querySelector('[data-approval]')?.focus();
      }
    }
    syncView();
    if (follow || snapshot.events.some((event) => event.type === 'user')) {
      scrollToEnd();
    }
    if (!primed) {
      primed = true;
      completedTurn = snapshot.turn;
    }
    if (snapshot.turn > completedTurn) {
      completedTurn = snapshot.turn;
      studio.emit('project-changed');
      studio.refreshPreview();
      if (studio.dirty) {
        studio.message('Agent finished. Your unsaved edits are preserved; review the disk changes before reloading.', true);
      } else if (studio.pagePath && !studio.busy) {
        await syncOpenPage();
      }
    } else if (state === 'working') {
      syncOpenPage();
    }
    if (reviews.length && expected === epoch) {
      // eslint-disable-next-line no-use-before-define
      reviewDraft(reviews.at(-1));
    }
  };

  const poll = async () => {
    clearTimeout(timer);
    const expected = epoch;
    try {
      await render(await action('state', { after: sequence }), expected);
    } catch (error) {
      if (expected !== epoch) {
        return;
      }
      showError(error);
      state = 'disconnected';
      syncView();
    }
    if (expected === epoch && state !== 'disconnected') {
      timer = setTimeout(poll, state === 'working' ? 500 : 1200);
    }
  };

  const setAuto = async (enabled) => {
    const expected = epoch;
    storage.set(AUTO_APPROVE, String(enabled));
    autoApprove = enabled;
    syncView();
    try {
      await render(await action('auto', { enabled }), expected);
    } catch (error) {
      if (expected === epoch) {
        permissionKey = '';
        showError(error);
        poll();
      }
    }
  };

  async function disconnectAgent() {
    epoch += 1;
    const expected = epoch;
    clearTimeout(timer);
    disconnect.disabled = true;
    send.disabled = true;
    try {
      await render(await action('disconnect'), expected);
      studio.emit('project-changed');
      studio.refreshPreview();
      return true;
    } catch (error) {
      showError(error);
      syncView();
      poll();
      return false;
    } finally {
      disconnect.disabled = false;
    }
  }

  const handoffDialog = element('dialog', 'studio-dialog handoff-dialog');
  handoffDialog.setAttribute('aria-labelledby', 'handoff-title');
  document.body.append(handoffDialog);
  handoffDialog.addEventListener('click', (event) => {
    if (event.target === handoffDialog) {
      const bounds = handoffDialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right
        || event.clientY < bounds.top || event.clientY > bounds.bottom) {
        handoffDialog.close();
      }
    }
  });

  const copyField = (label, value, multiline) => {
    const field = element('div', 'handoff-field');
    const heading = element('span', 'handoff-label', label);
    const row = element('div', 'handoff-copy');
    const text = element(multiline ? 'pre' : 'code', 'handoff-value', value);
    scrollable(text, label);
    const button = element('button', 'small', 'Copy');
    button.type = 'button';
    button.setAttribute('aria-label', `Copy ${label.toLowerCase()}`);
    button.prepend(icon('duplicate'));
    button.addEventListener('click', async () => {
      // eslint-disable-next-line no-use-before-define
      if (await copyText(value)) {
        button.replaceChildren(icon('check'), document.createTextNode('Copied'));
        button.dataset.copied = 'true';
        setTimeout(() => {
          button.replaceChildren(icon('duplicate'), document.createTextNode('Copy'));
          delete button.dataset.copied;
        }, 1600);
      } else {
        window.getSelection()?.selectAllChildren(text);
        studio.message('Copying is blocked in this browser. The text is selected; press Ctrl / ⌘ C.', true);
      }
    });
    row.append(text, button);
    field.append(heading, row);
    return field;
  };

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const area = element('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      let copied = false;
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      area.remove();
      return copied;
    }
  }

  function openHandoff(opener) {
    if (!handoff || handoffDialog.open) {
      return;
    }
    const session = handoff;
    const connected = state !== 'disconnected';
    const name = agentName(session.agent);
    const title = element('h2', '', 'Continue in your terminal');
    title.id = 'handoff-title';
    const head = element('div', 'handoff-head');
    head.append(monogram(session.agent, name), title);
    const intro = element('p', '', `Pick up this ${name} conversation in a terminal, with its history and the project files it changed.`);
    const steps = element('ol', 'handoff-steps');
    steps.append(element('li', '', 'Copy the command.'), element('li', '', 'Paste it into a terminal and press Enter.'));
    const body = [head, intro, steps,
      copyField('Command', session.command, true),
      copyField('Session ID', session.sessionId)];
    if (connected) {
      const note = element('p', 'handoff-note');
      note.append(icon('alert'), element('span', '', state === 'working'
        ? 'The agent is still working. Handing off stops the current turn; files it already changed stay.'
        : 'Use the conversation in one place at a time. Handing off disconnects Studio; you can still read this chat here.'));
      body.push(note);
    }
    const actions = element('div', 'dialog-actions');
    const close = element('button', '', 'Close');
    close.type = 'button';
    close.addEventListener('click', () => handoffDialog.close());
    const primary = element('button', 'primary', connected ? 'Copy and hand off' : 'Copy command');
    primary.type = 'button';
    primary.prepend(icon('terminal'));
    primary.addEventListener('click', async () => {
      primary.disabled = true;
      const copied = await copyText(session.command);
      if (!copied) {
        primary.disabled = false;
        window.getSelection()?.selectAllChildren(handoffDialog.querySelector('pre'));
        studio.message('Copying is blocked in this browser. The command is selected; press Ctrl / ⌘ C.', true);
        return;
      }
      if (connected && !(await disconnectAgent())) {
        primary.disabled = false;
        return;
      }
      handoffDialog.close();
      studio.message(`Command copied. Paste it into a terminal to continue with ${name}.`);
    });
    actions.append(close, primary);
    handoffDialog.replaceChildren(...body, actions);
    handoffDialog.addEventListener('close', () => {
      if (opener?.isConnected && !opener.hidden) {
        opener.focus({ preventScroll: true });
      } else {
        $('#agent-reconnect')?.focus({ preventScroll: true });
      }
    }, { once: true });
    handoffDialog.showModal();
    primary.focus();
  }

  const sessions = createSessionDialog();
  const chooseSession = async (agent) => {
    const choice = await sessions.choose({
      name: agentName(agent), sessionId: storage.get(`${LAST_SESSION}:${agent}`) || '',
    });
    if (choice) {
      // eslint-disable-next-line no-use-before-define
      connect(agent, choice);
    }
  };

  const resetConversation = () => {
    log.replaceChildren();
    permissions.replaceChildren();
    keyed.clear();
    current = null;
    messages = 0;
    sequence = 0;
    permissionKey = '';
  };

  const connect = async (agent, { sessionId } = {}) => {
    epoch += 1;
    resuming = !!sessionId;
    const expected = epoch;
    clearTimeout(timer);
    resetConversation();
    state = 'connecting';
    activeAgent = agent;
    storage.set(LAST_AGENT, agent);
    pendingApprovals = 0;
    completedTurn = 0;
    primed = true;
    conversation.hidden = false;
    syncView();
    setup.hidden = true;
    conversation.hidden = false;
    try {
      const connected = await action('connect', sessionId ? { agent, sessionId } : { agent });
      if (connected.sessionId) {
        storage.set(`${LAST_SESSION}:${agent}`, connected.sessionId);
      }
      await render(connected, expected);
      if (expected === epoch) {
        // eslint-disable-next-line no-use-before-define
        await showPendingDrafts(expected);
      }
      if (expected === epoch && storage.get(AUTO_APPROVE) === 'true') {
        await render(await action('auto', { enabled: true }), expected);
      }
      if (expected === epoch) {
        poll();
        prompt.focus();
      }
    } catch (error) {
      if (expected !== epoch) {
        return;
      }
      state = 'disconnected';
      syncView();
      showError(error);
    }
  };

  const load = async () => {
    if (loading) {
      return;
    }
    loading = true;
    badge.textContent = 'Checking…';
    refresh.disabled = true;
    list.setAttribute('aria-busy', 'true');
    try {
      const { agents } = await studio.request(`${studio.route}/agents`);
      agents.forEach((agent) => names.set(agent.id, agent.name));
      const installed = agents.filter((agent) => agent.installed && agent.connectable !== false);
      const last = storage.get(LAST_AGENT);
      const ordered = [...agents].sort((a, b) => (Number(b.id === last) - Number(a.id === last))
        || (Number(Boolean(b.installed)) - Number(Boolean(a.installed))));
      const recommended = installed.find((agent) => agent.id === last) || installed[0];
      list.replaceChildren(...ordered.map((agent) => {
        const usable = agent.installed && agent.connectable !== false;
        const item = element('li', 'agent-card');
        item.dataset.installed = String(usable);
        const text = element('div', 'agent-card-text');
        const title = element('strong', '', agent.name);
        if (agent.id === last && usable) {
          title.append(element('span', 'agent-tag', 'Last used'));
        }
        const detail = element('span', 'hint');
        if (usable) {
          detail.append(element('code', '', agent.command), document.createTextNode(' · Ready'));
        } else {
          detail.append(document.createTextNode('Install '), element('code', '', agent.command), document.createTextNode(', then restart aem up'));
        }
        text.append(title, detail);
        item.append(monogram(agent.id, agent.name), text);
        if (usable) {
          const button = element('button', agent === recommended ? 'primary small' : 'small', 'Connect');
          button.type = 'button';
          button.setAttribute('aria-label', `Connect ${agent.name}`);
          button.addEventListener('click', () => chooseSession(agent.id));
          item.append(button);
        }
        return item;
      }));
      badge.textContent = `${installed.length} local agent${installed.length === 1 ? '' : 's'} found`;
      if (!installed.length) {
        const empty = element('li', 'agent-empty', 'No supported CLI found. Install GitHub Copilot, Gemini CLI or OpenCode, then restart aem up so it is on PATH.');
        list.prepend(empty);
      }
      syncView();
    } catch (error) {
      badge.textContent = 'Discovery unavailable';
      list.replaceChildren(element('li', 'agent-empty', `${error.message || 'Unable to discover local agents.'} Use Refresh agents to try again.`));
    } finally {
      loading = false;
      refresh.disabled = false;
      list.setAttribute('aria-busy', 'false');
    }
  };

  const describeSelection = (node) => {
    let target = node;
    while (target && !isBlock(target) && !isSection(target)) {
      target = target.parentElement;
    }
    if (!target) {
      return null;
    }
    const section = isSection(target) ? target : target.parentElement;
    const index = [...section.parentElement.children].filter(isSection).indexOf(section) + 1;
    const name = isBlock(target) ? blockInfo(target).name : null;
    return {
      section: index,
      ...(name ? { name } : {}),
      text: excerpt(target, 300),
      label: name ? `${name.replace(/-/g, ' ')} · section ${index}` : `Section ${index}`,
    };
  };

  const syncContext = () => {
    const pageLabel = $('#agent-current-page');
    if (pageLabel) {
      pageLabel.textContent = studio.pagePath
        ? `Editing ${studio.pagePath} · ${studio.dirty ? 'Unsaved draft' : 'Saved locally'}`
        : 'No page open in the editor';
      pageLabel.title = pageLabel.textContent;
    }
    if ($('#agent-page')) {
      $('#agent-page').textContent = studio.pagePath || 'No page open';
    }
    pageChip.hidden = !studio.pagePath;
    selectionChip.hidden = !selection || !studio.pagePath;
    if (selection) {
      selectionChip.replaceChildren(icon(selection.name ? 'block' : 'section'), element('span', '', selection.label), icon(includeSelection ? 'close' : 'add'));
      selectionChip.setAttribute('aria-pressed', String(includeSelection));
      selectionChip.setAttribute('aria-label', `${includeSelection ? 'Exclude' : 'Include'} selection: ${selection.label}`);
      selectionChip.dataset.tip = includeSelection ? 'Sent with your message. Click to exclude.' : 'Not sent. Click to include.';
    }
  };

  const draw = createDrawDialog();
  let drawing = false;
  async function openDraw() {
    if (drawing || state !== 'ready' || pendingApprovals || !canDraw) {
      return;
    }
    drawing = true;
    try {
      const result = await draw.open();
      if (!result) {
        return;
      }
      const expected = epoch;
      state = 'working';
      activity = 'thinking';
      syncView();
      try {
        await render(await action('draw', { ...result, page: studio.pagePath || undefined }), expected);
        draw.reset();
        scrollToEnd();
        poll();
      } catch (error) {
        if (expected !== epoch) {
          return;
        }
        state = 'ready';
        syncView();
        showError(error);
        // Keep the sketch so the author can fix the name and resubmit.
        drawing = false;
        openDraw();
      }
    } finally {
      drawing = false;
    }
  }

  const draftState = (name) => {
    if (!drafts.has(name)) {
      drafts.set(name, { status: 'pending', nodes: new Set() });
    }
    return drafts.get(name);
  };
  const syncDraft = (name) => {
    const entry = draftState(name);
    entry.nodes.forEach((controls) => {
      const label = controls.querySelector('.draft-status');
      const button = controls.querySelector('button');
      // eslint-disable-next-line no-param-reassign
      controls.dataset.status = entry.status;
      label.textContent = {
        pending: 'Waiting for your review. Not in Blocks yet.',
        accepted: 'Accepted and added to Blocks.',
        discarded: 'Discarded. Its files were deleted.',
      }[entry.status];
      button.hidden = entry.status === 'discarded';
      button.replaceChildren(icon(entry.status === 'accepted' ? 'blocks' : 'eye'), document.createTextNode(entry.status === 'accepted' ? 'Open Blocks' : 'Review block'));
    });
  };
  function draftControls(name) {
    const controls = element('div', 'draft-controls');
    const head = element('div', 'draft-head');
    head.append(icon('pen'), element('strong', '', name), element('span', 'draft-status'));
    const button = element('button', 'small primary');
    button.type = 'button';
    button.addEventListener('click', () => {
      if (draftState(name).status === 'accepted') {
        studio.showTab('blocks');
        document.querySelector('#block-search')?.focus();
      } else {
        // eslint-disable-next-line no-use-before-define
        reviewDraft(name, button);
      }
    });
    controls.append(head, button);
    draftState(name).nodes.add(controls);
    syncDraft(name);
    return controls;
  }

  /**
   * Shows drawn blocks still waiting for review. Their review cards belong to Studio, not to
   * the agent's history, so a resumed or new conversation would otherwise not show them.
   */
  async function showPendingDrafts(expected = epoch) {
    let pending;
    try {
      ({ drafts: pending } = await studio.request(`${studio.route}/agent/drafts`));
    } catch {
      return;
    }
    const missing = pending.filter(({ name }) => ![...draftState(name).nodes]
      .some((node) => node.isConnected && draftState(name).status === 'pending'));
    if (expected !== epoch || !missing.length) {
      return;
    }
    const card = element('section', 'turn-card');
    card.dataset.type = 'drafts';
    const head = element('div', 'turn-head');
    head.append(icon('pen'), element('strong', '', 'Waiting for your review'), element('span', 'hint', `Block${missing.length === 1 ? '' : 's'} drawn earlier. Review, modify, accept or discard ${missing.length === 1 ? 'it' : 'them'}.`));
    card.append(head, ...missing.map(({ name }) => {
      draftState(name).status = 'pending';
      return draftControls(name);
    }));
    log.append(card);
    current = null;
    syncView();
    scrollToEnd();
  }

  const review = element('dialog', 'studio-dialog draft-review');
  review.setAttribute('aria-labelledby', 'draft-title');
  document.body.append(review);
  let reviewing = null;
  let reviewRequest = null;
  let reviewFrame = null;
  let reviewTimer;
  const reviewStatus = element('p', 'draft-review-status');
  reviewStatus.setAttribute('role', 'status');
  window.addEventListener('message', (event) => {
    if (!review.open || event.source !== reviewFrame?.contentWindow
      || event.origin !== window.location.origin
      || event.data?.type !== 'aem-studio-playground' || event.data.requestId !== reviewRequest) {
      return;
    }
    clearTimeout(reviewTimer);
    reviewStatus.textContent = event.data.status === 'ready'
      ? 'Rendered with your project styles and the sample content the agent wrote.'
      : event.data.message || 'The block could not be rendered. Ask the agent to fix it, or discard it.';
    reviewStatus.dataset.error = String(event.data.status !== 'ready');
  });
  review.addEventListener('close', () => {
    clearTimeout(reviewTimer);
    reviewFrame = null;
    const opener = reviewing?.opener;
    reviewing = null;
    if (opener?.isConnected) {
      opener.focus({ preventScroll: true });
    }
  });

  async function reviewDraft(name, opener) {
    if (review.open || reviewing) {
      return;
    }
    reviewing = { name, opener };
    let versions;
    try {
      ({ versions } = await studio.request(`${studio.route}/agent/draft/${encodeURIComponent(name)}`));
    } catch (error) {
      reviewing = null;
      showError(error);
      return;
    }
    if (review.open) {
      reviewing = null;
      return;
    }
    let selected = versions.at(-1);
    const title = name.split('-').map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
    const head = element('div', 'draft-review-head');
    const mark = element('span', 'draw-mark');
    mark.append(icon('pen'));
    const titles = element('div', 'draw-titles');
    const heading = element('h2', '', `Review the ${title} block`);
    heading.id = 'draft-title';
    const subtitle = element('p');
    titles.append(heading, subtitle);
    const close = element('button', 'icon-button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.append(icon('close'));
    close.addEventListener('click', () => review.close());
    head.append(mark, titles, close);

    const choices = element('div', 'segmented draft-versions');
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'Block version');
    choices.hidden = versions.length < 2;
    const widths = element('div', 'segmented icons');
    widths.setAttribute('role', 'group');
    widths.setAttribute('aria-label', 'Preview width');
    const stage = element('div', 'draft-stage');
    [['desktop', 'Desktop', ''], ['mobile', 'Mobile', '390']].forEach(([iconName, label, width], index) => {
      const button = element('button');
      button.type = 'button';
      button.setAttribute('aria-label', label);
      button.dataset.tip = label;
      button.setAttribute('aria-pressed', String(index === 0));
      button.append(icon(iconName));
      button.addEventListener('click', () => {
        widths.querySelectorAll('button').forEach((other) => other.setAttribute('aria-pressed', String(other === button)));
        stage.dataset.width = width;
      });
      widths.append(button);
    });
    const reload = element('button', 'icon-button');
    reload.type = 'button';
    reload.setAttribute('aria-label', 'Reload preview');
    reload.dataset.tip = 'Reload preview';
    reload.append(icon('refresh'));
    const toolbar = element('div', 'draft-toolbar');
    toolbar.append(choices, widths, reload, reviewStatus);

    const loadPreview = () => {
      clearTimeout(reviewTimer);
      reviewRequest = window.crypto.randomUUID();
      const url = new URL(`${studio.route}/developer/playground`, window.location.origin);
      url.searchParams.set('name', selected.name);
      url.searchParams.set('requestId', reviewRequest);
      reviewFrame = element('iframe');
      reviewFrame.title = `${title} block preview, ${selected.label}`;
      reviewFrame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      reviewFrame.src = url.href;
      stage.replaceChildren(reviewFrame);
      reviewStatus.dataset.error = 'false';
      reviewStatus.textContent = 'Loading the block…';
      reviewTimer = setTimeout(() => {
        reviewStatus.textContent = 'The preview is taking longer than expected. Reload it, or ask the agent to check the block code.';
      }, 15000);
    };
    reload.addEventListener('click', loadPreview);

    const changes = element('form', 'draft-modify');
    changes.hidden = true;
    const changesLabel = element('label', 'draw-label');
    const notes = element('textarea');
    notes.id = 'draft-modify-notes';
    notes.rows = 3;
    notes.maxLength = 2000;
    notes.required = true;
    notes.placeholder = 'Make the title larger and stack the cards on mobile';
    changesLabel.htmlFor = notes.id;
    const changesHint = element('p', 'hint', 'The agent edits a copy. This version stays as it is, so you can compare and pick any version.');
    const changesActions = element('div', 'tools');
    const cancelChanges = element('button', 'quiet small', 'Cancel');
    cancelChanges.type = 'button';
    const createVersion = element('button', 'primary small');
    createVersion.type = 'submit';
    createVersion.prepend(icon('sparkles'));
    changesActions.append(cancelChanges, createVersion);
    changes.append(changesLabel, notes, changesHint, changesActions);

    const actions = element('div', 'dialog-actions');
    const discard = element('button', 'quiet draft-discard');
    discard.type = 'button';
    const later = element('button', '', 'Decide later');
    later.type = 'button';
    later.addEventListener('click', () => review.close());
    const modify = element('button');
    modify.type = 'button';
    modify.setAttribute('aria-expanded', 'false');
    modify.prepend(icon('pen'), document.createTextNode('Modify'));
    const accept = element('button', 'primary');
    accept.type = 'button';

    const sync = () => {
      const busy = building === name;
      subtitle.textContent = versions.length > 1
        ? `${versions.length} versions from your sketch. Accept one to add it to Blocks; the others are deleted.`
        : `Built from your sketch in blocks/${name}/. It joins Blocks only when you accept it.`;
      choices.hidden = versions.length < 2;
      choices.replaceChildren(...versions.map((version) => {
        const button = element('button', '', version.label);
        button.type = 'button';
        button.setAttribute('aria-pressed', String(version === selected));
        button.addEventListener('click', () => {
          if (selected !== version) {
            selected = version;
            sync();
            loadPreview();
          }
        });
        return button;
      }));
      discard.replaceChildren(icon('delete'), document.createTextNode(versions.length > 1 ? 'Discard all' : 'Discard'));
      accept.replaceChildren(icon('check'), document.createTextNode(versions.length > 1 ? `Accept ${selected.label}` : 'Accept block'));
      changesLabel.textContent = `What should change in ${versions.length > 1 ? selected.label : 'this block'}?`;
      createVersion.replaceChildren(icon('sparkles'), document.createTextNode(`Create version ${versions.length + 1}`));
      accept.disabled = busy || !selected.ready;
      modify.disabled = busy || !selected.ready || state !== 'ready';
      if (modify.disabled && !changes.hidden) {
        changes.hidden = true;
        modify.setAttribute('aria-expanded', 'false');
      }
      modify.title = state !== 'ready' && !busy ? 'Connect the agent and wait until it is ready to make a new version.' : '';
      if (busy) {
        reviewStatus.textContent = 'The agent is still building this block. Wait for it to finish before deciding.';
      }
    };

    const showChanges = (show) => {
      changes.hidden = !show;
      modify.setAttribute('aria-expanded', String(show));
      if (show) {
        notes.focus();
      }
    };
    modify.addEventListener('click', () => showChanges(changes.hidden));
    cancelChanges.addEventListener('click', () => {
      showChanges(false);
      modify.focus();
    });
    changes.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = notes.value.trim();
      if (!text || modify.disabled) {
        return;
      }
      const expected = epoch;
      createVersion.disabled = true;
      try {
        const result = await action(`draft/${encodeURIComponent(name)}/modify`, { from: selected.name, notes: text });
        review.close();
        studio.showTab('ai');
        state = 'working';
        activity = 'thinking';
        syncView();
        await render(result, expected);
        scrollToEnd();
        poll();
      } catch (error) {
        createVersion.disabled = false;
        reviewStatus.dataset.error = 'true';
        reviewStatus.textContent = error.message;
      }
    });

    const decide = async (decision) => {
      const version = selected;
      const others = versions.length - 1;
      actions.querySelectorAll('button').forEach((button) => button.setAttribute('disabled', ''));
      try {
        await action(`draft/${encodeURIComponent(name)}/${decision}`, decision === 'accept' ? { version: version.name } : {});
        draftState(name).status = decision === 'accept' ? 'accepted' : 'discarded';
        syncDraft(name);
        studio.emit('project-changed');
        review.close();
        if (decision === 'accept') {
          studio.message(`Added ${title}${others ? ` (${version.label})` : ''} to Blocks.${others ? ` Deleted the other ${others === 1 ? 'version' : `${others} versions`}.` : ''} Insert it from the Blocks panel.`);
        } else {
          studio.message(`Discarded ${title} and deleted ${others ? `all ${versions.length} versions` : `blocks/${name}/`}.`);
        }
      } catch (error) {
        actions.querySelectorAll('button').forEach((button) => button.removeAttribute('disabled'));
        sync();
        reviewStatus.dataset.error = 'true';
        reviewStatus.textContent = error.message;
      }
    };
    accept.addEventListener('click', async () => {
      const others = versions.length - 1;
      if (!others || await studio.confirm({
        title: `Accept ${selected.label}?`,
        description: `${title} is added to Blocks using ${selected.label}. The other ${others === 1 ? 'version is' : `${others} versions are`} deleted. This cannot be undone.`,
        confirmLabel: `Accept ${selected.label}`,
      })) {
        decide('accept');
      }
    });
    discard.addEventListener('click', async () => {
      if (await studio.confirm({
        title: versions.length > 1 ? `Discard all ${versions.length} versions of ${title}?` : `Discard the ${title} block?`,
        description: versions.length > 1
          ? `This deletes blocks/${name}/ and every modified version the agent wrote. It cannot be undone.`
          : `This deletes blocks/${name}/ and everything the agent wrote there. It cannot be undone.`,
        confirmLabel: versions.length > 1 ? 'Discard all' : 'Discard block',
        danger: true,
      })) {
        decide('discard');
      }
    });
    actions.append(discard, element('span', 'draft-spacer'), later, modify, accept);
    review.replaceChildren(head, toolbar, stage, changes, actions);
    sync();
    review.showModal();
    loadPreview();
    (accept.disabled ? later : accept).focus();
  }

  const renderSuggestions = () => {
    const sketch = element('button', 'agent-suggestion', 'Draw a block');
    sketch.type = 'button';
    sketch.dataset.action = 'draw';
    sketch.hidden = !canDraw;
    sketch.prepend(icon('pen'));
    // eslint-disable-next-line no-use-before-define
    sketch.addEventListener('click', () => openDraw());
    suggestions.querySelector('.agent-suggestion-list').replaceChildren(sketch, ...SUGGESTIONS.map((suggestion) => {
      const button = element('button', 'agent-suggestion', suggestion.label);
      button.type = 'button';
      button.prepend(icon(suggestion.icon));
      button.addEventListener('click', () => {
        prompt.value = suggestion.prompt(includeSelection ? selection : null);
        prompt.dispatchEvent(new Event('input'));
        if (suggestion.send && state === 'ready') {
          form.requestSubmit();
        } else {
          prompt.focus();
          prompt.setSelectionRange(prompt.value.length, prompt.value.length);
        }
      });
      return button;
    }));
  };

  const submit = async () => {
    if (state !== 'ready' || pendingApprovals || !prompt.value.trim()) {
      return;
    }
    const text = prompt.value;
    const expected = epoch;
    state = 'working';
    activity = 'thinking';
    syncView();
    const body = { text, ...contextBody() };
    if (selection && includeSelection && studio.pagePath) {
      body.selection = { section: selection.section, name: selection.name, text: selection.text };
    }
    try {
      await render(await action('message', body), expected);
      if (expected === epoch) {
        prompt.value = '';
        prompt.dispatchEvent(new Event('input'));
        scrollToEnd();
        poll();
      }
    } catch (error) {
      if (expected !== epoch) {
        return;
      }
      state = 'ready';
      syncView();
      showError(error);
    }
  };

  studio.on('variant-generate', async ({ body, resolve, reject }) => {
    if (savedChats.isOpen || state !== 'ready' || pendingApprovals) {
      reject(new Error('Connect an idle AI assistant, then try creating the variant again.'));
      return;
    }
    const expected = epoch;
    state = 'working';
    activity = 'thinking';
    syncView();
    try {
      const snapshot = await action('variant', body);
      await render(snapshot, expected);
      resolve(snapshot.experiment);
      scrollToEnd();
      poll();
    } catch (error) {
      if (expected === epoch) {
        state = 'ready';
        syncView();
        poll();
      }
      reject(error);
    }
  });

  savedChats = createAgentHistory(studio, {
    nameOf: agentName,
    onToggle: syncView,
    onNew: async () => {
      if (['connecting', 'loading', 'working'].includes(state)) {
        return;
      }
      if (state !== 'disconnected' && !(await disconnectAgent())) {
        return;
      }
      savedChats.close();
      prompt.value = '';
      prompt.dispatchEvent(new Event('input'));
      if (activeAgent) {
        connect(activeAgent);
      } else {
        resetConversation();
        syncView();
        load();
      }
    },
  });

  renderSuggestions();
  syncContext();
  syncView();

  refresh.addEventListener('click', load);
  disconnect.addEventListener('click', disconnectAgent);
  terminalButtons.forEach((button) => button.addEventListener('click', () => openHandoff(button)));
  drawButton?.addEventListener('click', openDraw);
  stop.addEventListener('click', async () => {
    const expected = epoch;
    cancelling = true;
    syncView();
    try {
      await render(await action('cancel'), expected);
    } catch (error) {
      if (expected === epoch) {
        showError(error);
      }
    }
  });
  $('#agent-reconnect').addEventListener('click', () => {
    if (activeAgent) {
      connect(activeAgent);
    }
  });
  $('#agent-choose').addEventListener('click', () => {
    resetConversation();
    handoff = null;
    syncView();
    load();
  });
  auto?.addEventListener('change', () => setAuto(auto.checked));
  selectionChip.addEventListener('click', () => {
    includeSelection = !includeSelection;
    syncContext();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  prompt.addEventListener('input', () => {
    prompt.style.height = 'auto';
    prompt.style.height = `${Math.min(prompt.scrollHeight, 220)}px`;
  });
  prompt.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submit();
    }
  });
  dock.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && pendingApprovals) {
      event.preventDefault();
      permissions.querySelector('[data-approval="allow"]:not(:disabled)')?.click();
    } else if (event.key === 'Escape' && !event.defaultPrevented
      && !(event.target === prompt && prompt.value) && !event.target.closest('details[open] > summary')) {
      studio.closeAgent?.();
    }
  });
  studio.on('select', (node) => {
    selection = node ? describeSelection(node) : null;
    includeSelection = true;
    syncContext();
    if (!dock.hidden) {
      publishContext();
    }
  });
  studio.on('page', () => {
    selection = null;
    syncContext();
    if (!dock.hidden || state !== 'disconnected') {
      publishContext();
    }
  });
  const contextChanged = () => {
    syncContext();
    if (!dock.hidden || state !== 'disconnected') {
      clearTimeout(contextTimer);
      contextTimer = setTimeout(publishContext, 200);
    }
  };
  studio.on('change', contextChanged);
  studio.on('saved', contextChanged);
  studio.on('agent-open', () => {
    syncContext();
    publishContext();
    load();
    poll();
  });
  window.addEventListener('pagehide', () => {
    clearTimeout(timer);
    clearTimeout(contextTimer);
  });
}
