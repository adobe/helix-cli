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

async function waitFor(condition) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw Error('Assistant workspace did not update');
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

describe('Studio assistant workspace', () => {
  let frame;
  let win;
  let doc;
  let studio;
  let handlers;
  let calls;
  let notices;
  let snapshot;
  let agents;
  let drafts;
  let versions;
  let responses;
  let eventSequence;
  let fixture;
  const $ = (selector) => doc.querySelector(selector);
  const buttons = (selector) => [...doc.querySelectorAll(selector)];
  const clickText = (selector, text) => {
    const button = buttons(selector).find((node) => node.textContent.trim() === text);
    assert.exists(button, `Button ${text}`);
    button.click();
  };
  const event = (type, options = {}) => {
    eventSequence += 1;
    return { type, sequence: eventSequence, ...options };
  };
  async function update(changes) {
    Object.assign(snapshot, changes);
    const before = calls.length;
    handlers.get('agent-open')();
    await waitFor(() => calls.slice(before).some(([url]) => url.endsWith('/agent/state')));
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
  async function connect(resume = false) {
    handlers.get('agent-open')();
    await waitFor(() => $('[aria-label="Connect Copilot"]'));
    $('[aria-label="Connect Copilot"]').click();
    await waitFor(() => $('.session-dialog').open);
    if (resume) {
      $('.session-dialog [value="resume"]').click();
      $('.session-dialog #session-id').value = 'saved-session';
    }
    snapshot.state = 'ready';
    $('.session-dialog form').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => $('#agent-connection').dataset.state === snapshot.state && !$('.session-dialog').open);
    await waitFor(() => calls.some(([url]) => url.endsWith('/agent/connect')));
  }
  before(async () => {
    const source = await (await fetch(new URL('./studio-fixture.html', import.meta.url))).text();
    fixture = new window.DOMParser().parseFromString(source, 'text/html');
    fixture.querySelectorAll('script').forEach((script) => script.remove());
    frame = document.createElement('iframe');
    frame.src = new URL('./studio-preview.html', import.meta.url).href;
    document.body.append(frame);
    await new Promise((resolve) => {
      frame.addEventListener('load', resolve, { once: true });
    });
    win = frame.contentWindow;
    doc = frame.contentDocument;
    const script = doc.createElement('script');
    script.type = 'module';
    script.textContent = `import { initAgentWorkspace } from ${JSON.stringify(new URL('../src/studio-agents.js', import.meta.url).href)};
      window.initWorkspace = initAgentWorkspace;`;
    doc.body.append(script);
    await waitFor(() => win.initWorkspace);
  });
  after(() => frame.remove());
  beforeEach(() => {
    doc.body.replaceChildren(...[...fixture.body.childNodes].map((node) => node.cloneNode(true)));
    win.localStorage.removeItem('aem-studio-agent');
    win.localStorage.removeItem('aem-studio-ai-auto');
    win.localStorage.removeItem('aem-studio-agent-session:copilot');
    handlers = new Map();
    calls = [];
    notices = [];
    responses = new Map();
    eventSequence = 0;
    drafts = [];
    versions = [{ name: 'hero', label: 'Original', ready: true }];
    agents = [
      {
        id: 'copilot', name: 'Copilot', command: 'copilot', installed: true,
      },
      {
        id: 'gemini', name: 'Gemini CLI', command: 'gemini', installed: false,
      },
      {
        id: 'unsupported', name: 'Unsupported', command: 'other', installed: true, connectable: false,
      },
    ];
    snapshot = {
      state: 'disconnected',
      agent: 'copilot',
      permissions: [],
      events: [],
      turn: 0,
      sessionId: 'session-one',
      images: true,
    };
    studio = {
      route: '/studio',
      pagePath: '/news',
      revision: 'r1',
      html: '<p>Hello</p>',
      dirty: false,
      editor: $('#document').contentDocument.body,
      on: (name, callback) => handlers.set(name, callback),
      emit: (...args) => calls.push(args),
      message: (...args) => notices.push(args),
      showTab: (name) => calls.push(['tab', name]),
      closeAgent: () => calls.push(['close']),
      refreshPreview: () => calls.push(['preview']),
      confirm: async () => true,
      open: async (...args) => {
        calls.push(['open', ...args]);
        return true;
      },
      request: async (url) => {
        calls.push([url]);
        if (responses.has(url)) {
          return responses.get(url)();
        }
        if (url.endsWith('/agents')) {
          return { agents };
        }
        if (url.endsWith('/agent/drafts')) {
          return { drafts };
        }
        if (url.includes('/agent/draft/')) {
          return { versions };
        }
        return { revision: studio.revision };
      },
      mutate: async (...args) => {
        calls.push(args);
        const [url] = args;
        if (responses.has(url)) {
          return responses.get(url)(args[2]);
        }
        if (url.endsWith('/disconnect')) {
          return { ...snapshot, state: 'disconnected' };
        }
        if (url.endsWith('/history')) {
          return { conversations: [] };
        }
        if (url.endsWith('/auto')) {
          snapshot.autoApprove = args[2].enabled;
        }
        return { ...snapshot };
      },
    };
    $('#panel-ai').hidden = false;
    win.initWorkspace(studio);
  });
  afterEach(() => {
    win.dispatchEvent(new win.Event('pagehide'));
    doc.querySelectorAll('dialog[open]').forEach((dialog) => dialog.close());
    win.localStorage.removeItem('aem-studio-agent');
    win.localStorage.removeItem('aem-studio-ai-auto');
    win.localStorage.removeItem('aem-studio-agent-session:copilot');
  });

  it('discovers supported local agents and resumes a session through the session picker', async () => {
    await connect(true);
    assert.equal($('#agent-status').textContent, '1 local agent found');
    assert.lengthOf(buttons('#agent-list button'), 1);
    assert.include($('#agent-list').textContent, 'Install gemini');
    assert.deepEqual(calls.find(([url]) => url.endsWith('/agent/connect'))[2], {
      agent: 'copilot', sessionId: 'saved-session',
    });
    assert.equal(win.localStorage.getItem('aem-studio-agent-session:copilot'), 'session-one');
    assert.equal($('#agent-connection').textContent, 'Copilot · Ready');
    assert.isFalse($('#agent-draw').hidden);
    assert.isFalse($('#agent-suggestions').hidden);
    assert.isTrue($('#agent-list button').disabled);
    $('#agent-disconnect').click();
    await waitFor(() => $('#agent-connection').dataset.state === 'disconnected');
    assert.isFalse($('#agent-workspace').hidden);
  });

  it('reports discovery failures and empty installations, and refreshes the last-used recommendation', async () => {
    responses.set('/studio/agents', async () => {
      throw Error('Discovery failed');
    });
    $('#agent-refresh').click();
    await waitFor(() => $('#agent-status').textContent === 'Discovery unavailable');
    assert.include($('#agent-list').textContent, 'Discovery failed');
    responses.delete('/studio/agents');
    agents = [];
    $('#agent-refresh').click();
    await waitFor(() => $('#agent-status').textContent === '0 local agents found');
    assert.include($('#agent-list').textContent, 'No supported CLI found');
    win.localStorage.setItem('aem-studio-agent', 'second');
    agents = [
      {
        id: 'first', name: 'First', installed: true, command: 'first',
      },
      {
        id: 'second', name: 'Second', installed: true, command: 'second',
      },
    ];
    $('#agent-refresh').click();
    await waitFor(() => $('#agent-status').textContent === '2 local agents found');
    assert.include($('#agent-list li:first-child').textContent, 'SecondLast used');
    assert.isTrue($('#agent-list li:first-child button').classList.contains('primary'));
  });

  it('sends dirty editor and selected-block context, supports exclusion and keyboard submission', async () => {
    await connect();
    studio.editor.innerHTML = '<div><div class="hero"><p>Headline</p></div></div>';
    const block = studio.editor.firstElementChild.firstElementChild;
    handlers.get('select')(block);
    studio.dirty = true;
    handlers.get('change')();
    $('#agent-prompt').value = 'Improve it';
    $('#agent-prompt').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await waitFor(() => calls.some(([url]) => url.endsWith('/agent/message')));
    await waitFor(() => $('#agent-prompt').value === '');
    const body = calls.find(([url]) => url.endsWith('/agent/message'))[2];
    assert.equal(body.text, 'Improve it');
    assert.equal(body.html, studio.html);
    assert.equal(body.page, '/news');
    assert.equal(body.revision, 'r1');
    assert.deepEqual(body.selection, { section: 1, name: 'hero', text: 'Headline' });
    assert.include($('#agent-current-page').textContent, 'Unsaved draft');
    assert.isFalse($('#agent-selection').hidden);
    $('#agent-selection').click();
    assert.equal($('#agent-selection').getAttribute('aria-pressed'), 'false');
    await update({ state: 'ready' });
    $('#agent-prompt').value = 'Without selection';
    $('#agent-form').requestSubmit();
    await waitFor(() => calls.filter(([url]) => url.endsWith('/agent/message')).length === 2);
    assert.notProperty(calls.filter(([url]) => url.endsWith('/agent/message'))[1][2], 'selection');
    handlers.get('page')();
    assert.isTrue($('#agent-selection').hidden);
    studio.pagePath = null;
    handlers.get('saved')();
    assert.include($('#agent-current-page').textContent, 'No page open');
  });

  it('fills compose suggestions, preserves Shift+Enter and sends actionable suggestions', async () => {
    await connect();
    clickText('.agent-suggestion', 'Create page from PDF');
    assert.include($('#agent-prompt').value, 'PDF path: ');
    clickText('.agent-suggestion', 'Create a block');
    assert.include($('#agent-prompt').value, 'called ');
    clickText('.agent-suggestion', 'Translate page');
    assert.include($('#agent-prompt').value, 'into ');
    $('#agent-prompt').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    assert.isFalse(calls.some(([url]) => url.endsWith('/agent/message')));
    clickText('.agent-suggestion', "Improve this section's copy");
    await waitFor(() => calls.some(([url]) => url.endsWith('/agent/message')));
    assert.include(calls.find(([url]) => url.endsWith('/agent/message'))[2].text, 'first section');
    $('#agent-prompt').value = '';
    $('#panel-ai').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.deepInclude(calls, ['close']);
  });

  it('renders streamed text, tool updates, plans, sketches and turn actions without duplicates', async () => {
    await connect();
    const initial = [
      event('user', { text: '<safe>', image: 'aGVsbG8=' }),
      event('assistant', { text: '**Hello' }),
      event('assistant', { text: ' world**' }),
      event('tool', {
        id: 'read', kind: 'read', title: 'Read project', status: 'pending',
      }),
      event('tool', {
        id: 'read',
        kind: 'edit',
        title: 'Edited project',
        status: 'completed',
        autoApproved: true,
        files: ['blocks/a/a.js', 'b.js', 'c.css', 'd.html'],
      }),
      ...['second', 'third', 'fourth'].map((id) => event('tool', { id, status: 'completed' })),
      event('plan', { id: 'plan', entries: [{ content: 'Write page', status: 'completed' }, { content: 'Review', status: 'pending' }] }),
      event('error', { text: 'Recoverable failure' }),
      event('artifact', { text: 'Hidden artifact metadata' }),
      event('turn', { text: 'All done', files: ['news.html'], experiment: 'variants-one' }),
    ];
    await update({ events: initial, turn: 1 });
    assert.equal($('.msg-agent strong').textContent, 'Hello world');
    assert.equal($('.msg-user').textContent, '<safe>');
    assert.equal($('.msg-sketch').alt, 'Your block sketch');
    assert.lengthOf(buttons('.tool'), 4);
    assert.equal($('.tool-title').textContent, 'Edited project');
    assert.include($('.tool-files').textContent, '+1');
    assert.equal($('.tool-group-label').textContent, 'Used · 4 steps');
    assert.isFalse($('.tool-group').open);
    assert.equal($('.plan-progress').textContent, '1 of 2 done');
    assert.equal($('.agent-note-error').getAttribute('role'), 'alert');
    assert.notInclude($('#agent-log').textContent, 'Hidden artifact metadata');
    clickText('.turn-card button', 'Compare variants');
    clickText('.turn-card button', 'Review changes');
    clickText('.turn-card button', 'Reload page');
    assert.deepInclude(calls, ['block-variants', { id: 'variants-one' }]);
    assert.deepInclude(calls, ['tab', 'changes']);
    assert.deepInclude(calls, ['open', '/news']);
    await update({ events: initial });
    assert.lengthOf(buttons('.turn-card'), 1);
    assert.lengthOf(buttons('.msg-user'), 1);
  });

  function permission(id, tool, options = true) {
    return {
      id,
      tool,
      options: options ? [{ kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }] : [],
    };
  }

  it('reviews unified diffs and approves once using the keyboard without duplicate clicks', async () => {
    await connect();
    $('#agent-prompt').focus();
    await update({
      state: 'working',
      permissions: [permission('edit1', {
        kind: 'edit', title: 'Edit block', rawInput: { fileName: 'hero.js', diff: '--- a\n+++ b\n@@ changes\n-old\n+new\n same\n' },
      })],
    });
    assert.equal($('#agent-connection').dataset.state, 'approval');
    assert.isTrue($('#agent-send').disabled);
    assert.isTrue($('.agent-typing').hidden);
    assert.lengthOf(buttons('.diff-line[data-kind="meta"]'), 3);
    assert.equal($('.diff-line[data-kind="added"]').textContent, '+new');
    const diff = $('.agent-diff');
    const key = new win.KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
    diff.dispatchEvent(key);
    assert.isTrue(key.defaultPrevented);
    $('#panel-ai').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await waitFor(() => calls.some(([url]) => url.endsWith('/agent/permission')));
    assert.deepEqual(calls.find(([url]) => url.endsWith('/agent/permission'))[2], { id: 'edit1', optionId: 'yes' });
    assert.isTrue($('[data-approval="allow"]').disabled);
  });

  it('renders structured diffs, commands and unknown requests and supports deny or allow-all', async () => {
    await connect();
    await update({
      state: 'working',
      permissions: [
        permission('diff', {
          content: [{
            type: 'diff', path: 'a.js', oldText: 'old', newText: 'new',
          }],
        }),
        permission('command', { kind: 'execute', rawInput: { command: 'npm test' } }),
        permission('other', { title: 'Unknown request' }, false),
      ],
    });
    assert.include($('.approval-command').textContent, '$ npm test');
    assert.equal($('.approval-file').textContent, 'a.js');
    assert.isTrue($('.approval-json').parentElement.querySelector('.approval-raw').hidden);
    buttons('[data-approval="deny"]')[2].click();
    await waitFor(() => calls.some(([url]) => url.endsWith('/agent/permission')));
    assert.isNull(calls.find(([url]) => url.endsWith('/agent/permission'))[2].optionId);
    $('[data-approval="all"]').click();
    await waitFor(() => calls.some(([url]) => url.endsWith('/agent/auto')));
    assert.equal(win.localStorage.getItem('aem-studio-ai-auto'), 'true');
    assert.isTrue($('#agent-auto').checked);
    await update({ state: 'ready', permissions: [] });
    assert.include($('#agent-connection').textContent, 'Auto-approve on');
    $('#agent-auto').checked = false;
    $('#agent-auto').dispatchEvent(new win.Event('change'));
    await waitFor(() => calls.filter(([url]) => url.endsWith('/agent/auto')).length === 2);
    assert.equal(win.localStorage.getItem('aem-studio-ai-auto'), 'false');
  });

  it('stops work, preserves unsaved drafts at turn end and reports transport failures', async () => {
    await connect();
    await update({ state: 'working', activity: 'writing' });
    assert.include($('.agent-typing').textContent, 'Writing');
    responses.set('/studio/agent/cancel', async () => {
      throw Error('Cancel failed');
    });
    $('#agent-stop').click();
    await waitFor(() => notices.some(([text]) => text === 'Cancel failed'));
    assert.isTrue($('#agent-stop').disabled);
    assert.include($('#agent-connection').textContent, 'Stopping');
    studio.dirty = true;
    await update({ state: 'ready', events: [event('turn', { stopReason: 'cancelled', text: 'Stopped safely' })], turn: 1 });
    assert.equal($('.turn-card').dataset.stopped, 'true');
    assert.isTrue(notices.some(([text]) => text.includes('unsaved edits are preserved')));
    responses.set('/studio/agent/message', async () => {
      throw Error('Send failed');
    });
    $('#agent-prompt').value = 'Keep this draft';
    $('#agent-form').requestSubmit();
    await waitFor(() => notices.some(([text]) => text === 'Send failed'));
    assert.equal($('#agent-prompt').value, 'Keep this draft');
    assert.equal($('#agent-connection').dataset.state, 'ready');
    responses.set('/studio/agent/state', async () => {
      throw Error('Connection lost');
    });
    handlers.get('agent-open')();
    await waitFor(() => $('#agent-connection').dataset.state === 'disconnected');
    assert.isFalse($('#agent-ended').hidden);
  });

  it('reloads only changed saved pages and publishes browser action results for this client', async () => {
    await connect();
    responses.set('/studio/page/revision?path=%2Fnews', async () => ({ revision: 'r2' }));
    await update({ state: 'working' });
    await waitFor(() => calls.some(([url, , options]) => url === 'open' && options?.force));
    const context = calls.find(([url]) => url.endsWith('/agent/context'))[2];
    await update({
      actions: [
        {
          id: 'mine', clientId: context.clientId, name: 'show_panel', page: '/news', revision: 'r1', args: { panel: 'workspace' },
        },
        {
          id: 'other', clientId: 'other-client', name: 'show_panel', args: { panel: 'blocks' },
        },
      ],
    });
    await waitFor(() => calls.some(([url]) => url.endsWith('/actions/mine')));
    assert.deepEqual(calls.find(([url]) => url.endsWith('/actions/mine'))[2], {
      clientId: context.clientId, result: { panel: 'workspace' },
    });
    await update({});
    assert.lengthOf(calls.filter(([url]) => url.endsWith('/actions/mine')), 1);
    assert.isFalse(calls.some(([url]) => url.endsWith('/actions/other')));
    await update({
      actions: [{
        id: 'invalid', clientId: context.clientId, name: 'save_page', page: '/old',
      }],
      historyError: 'History could not be saved',
    });
    await waitFor(() => calls.some(([url]) => url.endsWith('/actions/invalid')));
    assert.include(calls.find(([url]) => url.endsWith('/actions/invalid'))[2].error, 'editor changed');
    assert.isTrue(notices.some(([text]) => text === 'History could not be saved'));
  });

  it('hands off the connected session after copying the command and restores focus', async () => {
    snapshot.handoff = { agent: 'copilot', sessionId: 'session-one', command: 'copilot --resume session-one' };
    await connect();
    let copied;
    Object.defineProperty(win.navigator, 'clipboard', {
      configurable: true, value: { writeText: async (text) => { copied = text; } },
    });
    $('#agent-terminal').click();
    const dialog = $('.handoff-dialog');
    assert.isTrue(dialog.open);
    assert.include(dialog.textContent, 'Use the conversation in one place');
    $('[aria-label="Copy session id"]').click();
    await waitFor(() => $('[aria-label="Copy session id"]').dataset.copied === 'true');
    assert.equal(copied, 'session-one');
    assert.equal($('[aria-label="Copy session id"]').dataset.copied, 'true');
    clickText('.handoff-dialog button', 'Copy and hand off');
    await waitFor(() => !dialog.open);
    assert.equal(copied, 'copilot --resume session-one');
    assert.equal($('#agent-connection').dataset.state, 'disconnected');
    assert.isTrue(notices.some(([text]) => text.includes('Command copied')));
    $('#agent-reconnect').click();
    await waitFor(() => calls.filter(([url]) => url.endsWith('/agent/connect')).length === 2);
  });

  it('falls back to selecting terminal text when clipboard access is unavailable', async () => {
    snapshot.handoff = { agent: 'copilot', sessionId: 'session-one', command: 'resume' };
    await connect();
    Object.defineProperty(win.navigator, 'clipboard', {
      configurable: true, value: { writeText: async () => { throw Error('Blocked'); } },
    });
    doc.execCommand = () => false;
    $('#agent-terminal').click();
    $('[aria-label="Copy command"]').click();
    await waitFor(() => notices.length);
    assert.include(notices.at(-1)[0], 'text is selected');
    clickText('.handoff-dialog button', 'Copy and hand off');
    await waitFor(() => notices.length === 2);
    assert.isTrue($('.handoff-dialog').open);
    assert.isFalse($('.handoff-dialog .primary').disabled);
    clickText('.handoff-dialog button', 'Close');
    await waitFor(() => !$('.handoff-dialog').open && doc.activeElement === $('#agent-terminal'));
  });

  it('recovers pending block drafts and reviews responsive previews and version selection', async () => {
    drafts = [{ name: 'hero' }];
    versions.push({ name: 'hero-v2', label: 'Version 2', ready: true });
    await connect();
    assert.include($('.draft-status').textContent, 'Waiting for your review');
    clickText('.draft-controls button', 'Review block');
    await waitFor(() => $('.draft-review').open);
    assert.include($('#draft-title').textContent, 'Hero');
    $('[aria-label="Mobile"]').click();
    assert.equal($('.draft-stage').dataset.width, '390');
    $('[aria-label="Desktop"]').click();
    assert.equal($('.draft-stage').dataset.width, '');
    clickText('.draft-versions button', 'Original');
    let preview = $('.draft-stage iframe');
    assert.equal(new URL(preview.src).searchParams.get('name'), 'hero');
    const requestId = new URL(preview.src).searchParams.get('requestId');
    win.dispatchEvent(new win.MessageEvent('message', {
      source: preview.contentWindow,
      origin: win.location.origin,
      data: { type: 'aem-studio-playground', requestId, status: 'ready' },
    }));
    assert.include($('.draft-review-status').textContent, 'Rendered with your project styles');
    $('[aria-label="Reload preview"]').click();
    assert.notEqual($('.draft-stage iframe'), preview);
    preview = $('.draft-stage iframe');
    win.dispatchEvent(new win.MessageEvent('message', {
      source: preview.contentWindow,
      origin: win.location.origin,
      data: {
        type: 'aem-studio-playground', requestId: new URL(preview.src).searchParams.get('requestId'), status: 'error', message: 'Bad module',
      },
    }));
    assert.equal($('.draft-review-status').textContent, 'Bad module');
    clickText('.draft-review .dialog-actions button', 'Modify');
    assert.isFalse($('.draft-modify').hidden);
    clickText('.draft-modify button', 'Cancel');
    assert.isTrue($('.draft-modify').hidden);
    clickText('.draft-review .dialog-actions button', 'Accept Original');
    await waitFor(() => !$('.draft-review').open);
    assert.deepEqual(calls.find(([url]) => url.endsWith('/hero/accept'))[2], { version: 'hero' });
    assert.include($('.draft-status').textContent, 'Accepted and added');
    clickText('.draft-controls button', 'Open Blocks');
    assert.deepInclude(calls, ['tab', 'blocks']);
    assert.include(notices.at(-1)[0], 'Deleted the other version');
  });

  it('preserves a draft on decision errors and discards it only after confirmation', async () => {
    drafts = [{ name: 'hero' }];
    await connect();
    clickText('.draft-controls button', 'Review block');
    await waitFor(() => $('.draft-review').open);
    responses.set('/studio/agent/draft/hero/accept', async () => {
      throw Error('Files locked');
    });
    clickText('.draft-review .dialog-actions button', 'Accept block');
    await waitFor(() => $('.draft-review-status').textContent === 'Files locked');
    assert.isTrue($('.draft-review').open);
    studio.confirm = async () => false;
    clickText('.draft-review .dialog-actions button', 'Discard');
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    assert.isFalse(calls.some(([url]) => url.endsWith('/hero/discard')));
    studio.confirm = async () => true;
    clickText('.draft-review .dialog-actions button', 'Discard');
    await waitFor(() => !$('.draft-review').open);
    assert.include($('.draft-status').textContent, 'Discarded');
    assert.isTrue($('.draft-controls button').hidden);
  });

  it('creates a modified draft version without overwriting the reviewed version', async () => {
    drafts = [{ name: 'hero' }];
    await connect();
    clickText('.draft-controls button', 'Review block');
    await waitFor(() => $('.draft-review').open);
    clickText('.draft-review .dialog-actions button', 'Modify');
    $('#draft-modify-notes').value = '  Larger title  ';
    responses.set('/studio/agent/draft/hero/modify', async () => {
      throw Error('Try later');
    });
    $('.draft-modify').dispatchEvent(new win.Event('submit', { cancelable: true }));
    await waitFor(() => $('.draft-review-status').textContent === 'Try later');
    assert.isFalse($('.draft-modify button[type="submit"]').disabled);
    responses.set('/studio/agent/draft/hero/modify', async () => {
      Object.assign(snapshot, { state: 'working', draft: 'hero' });
      return { ...snapshot };
    });
    $('.draft-modify').dispatchEvent(new win.Event('submit', { cancelable: true }));
    await waitFor(() => !$('.draft-review').open);
    assert.deepEqual(calls.filter(([url]) => url.endsWith('/hero/modify')).at(-1)[2], { from: 'hero', notes: 'Larger title' });
    assert.deepInclude(calls, ['tab', 'ai']);
    assert.include($('.agent-typing').textContent, 'Building the hero block');
  });

  it('guards variant generation while disconnected, resolves experiment IDs and recovers failures', async () => {
    let rejected;
    let resolved;
    const request = {
      body: { name: 'hero', notes: 'More contrast' },
      resolve: (value) => { resolved = value; },
      reject: (error) => { rejected = error; },
    };
    await handlers.get('variant-generate')(request);
    assert.include(rejected.message, 'Connect an idle AI assistant');
    await connect();
    responses.set('/studio/agent/variant', async () => ({ ...snapshot, experiment: 'experiment-one' }));
    await handlers.get('variant-generate')(request);
    assert.equal(resolved, 'experiment-one');
    responses.set('/studio/agent/variant', async () => {
      throw Error('Generation failed');
    });
    await handlers.get('variant-generate')(request);
    assert.equal(rejected.message, 'Generation failed');
    assert.equal($('#agent-connection').dataset.state, 'ready');
    $('#agent-new-chat').click();
    await waitFor(() => calls.filter(([url]) => url.endsWith('/agent/connect')).length === 2);
    assert.equal($('#agent-prompt').value, '');
  });

  it('shares an actual canvas sketch, preserves it on submission failure and resets after success', async () => {
    await connect();
    $('#agent-draw').click();
    await waitFor(() => $('.draw-dialog').open);
    const closed = new Promise((resolve) => {
      $('.draw-dialog').addEventListener('close', resolve, { once: true });
    });
    clickText('.draw-dialog button', 'Cancel');
    await closed;
    $('#agent-draw').click();
    await waitFor(() => $('.draw-dialog').open);
    const canvas = $('.draw-dialog canvas');
    const bounds = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new win.PointerEvent('pointerdown', {
      button: 0, pointerId: 1, clientX: bounds.left + 10, clientY: bounds.top + 10,
    }));
    canvas.dispatchEvent(new win.PointerEvent('pointermove', {
      pointerId: 1, clientX: bounds.left + 60, clientY: bounds.top + 50,
    }));
    canvas.dispatchEvent(new win.PointerEvent('pointerup', { pointerId: 1 }));
    const name = $('.draw-dialog input[name="name"]');
    name.value = 'drawn-hero';
    name.dispatchEvent(new win.Event('input'));
    $('.draw-dialog textarea').value = 'Keep the title bold';
    responses.set('/studio/agent/draw', async () => {
      throw Error('Name already taken');
    });
    clickText('.draw-dialog button', 'Create block');
    await waitFor(() => notices.some(([text]) => text === 'Name already taken') && $('.draw-dialog').open);
    assert.equal(name.value, 'drawn-hero');
    assert.isFalse($('.draw-dialog button[type="submit"]').disabled);
    responses.set('/studio/agent/draw', async () => {
      Object.assign(snapshot, { state: 'working', draft: 'drawn-hero' });
      return { ...snapshot };
    });
    clickText('.draw-dialog button', 'Create block');
    await waitFor(() => !$('.draw-dialog').open && $('#agent-connection').dataset.state === 'working');
    const sent = calls.filter(([url]) => url.endsWith('/agent/draw')).at(-1)[2];
    assert.equal(sent.name, 'drawn-hero');
    assert.equal(sent.notes, 'Keep the title bold');
    assert.equal(sent.page, '/news');
    assert.match(sent.image, /^[A-Za-z0-9+/]+=*$/);
    await update({ state: 'ready', draft: null });
    $('#agent-draw').click();
    await waitFor(() => $('.draw-dialog').open);
    assert.equal(name.value, '');
    assert.isTrue($('.draw-dialog button[type="submit"]').disabled);
  });

  it('reports failed connection and can retry from the available agent list', async () => {
    responses.set('/studio/agent/connect', async () => {
      throw Error('CLI startup failed');
    });
    handlers.get('agent-open')();
    await waitFor(() => $('[aria-label="Connect Copilot"]'));
    $('[aria-label="Connect Copilot"]').click();
    await waitFor(() => $('.session-dialog').open);
    $('.session-dialog form').dispatchEvent(new win.Event('submit', { cancelable: true }));
    await waitFor(() => notices.some(([text]) => text === 'CLI startup failed'));
    assert.equal($('#agent-connection').dataset.state, 'disconnected');
    assert.isFalse($('[aria-label="Connect Copilot"]').disabled);
    responses.delete('/studio/agent/connect');
    await connect();
    assert.equal($('#agent-connection').dataset.state, 'ready');
  });

  it('restores saved auto-approval and recovers permission, setting and disconnect failures', async () => {
    win.localStorage.setItem('aem-studio-ai-auto', 'true');
    await connect();
    await waitFor(() => calls.some(([url]) => url.endsWith('/agent/auto')));
    assert.isTrue($('#agent-auto').checked);
    responses.set('/studio/agent/auto', async () => {
      throw Error('Settings unavailable');
    });
    $('#agent-auto').checked = false;
    $('#agent-auto').dispatchEvent(new win.Event('change'));
    await waitFor(() => notices.some(([text]) => text === 'Settings unavailable'));
    await update({
      permissions: [permission('retry', { kind: 'fetch', rawInput: { url: 'https://example.com' } })],
    });
    responses.set('/studio/agent/permission', async () => {
      throw Error('Permission response lost');
    });
    $('[data-approval="deny"]').click();
    await waitFor(() => notices.some(([text]) => text === 'Permission response lost'));
    await update({});
    assert.isFalse($('[data-approval="deny"]').disabled);
    responses.set('/studio/agent/disconnect', async () => {
      throw Error('Disconnect failed');
    });
    $('#agent-new-chat').click();
    await waitFor(() => notices.some(([text]) => text === 'Disconnect failed'));
    assert.equal($('#agent-connection').dataset.state, 'approval');
    assert.lengthOf(calls.filter(([url]) => url.endsWith('/agent/connect')), 1);
    responses.delete('/studio/agent/disconnect');
    $('#agent-disconnect').click();
    await waitFor(() => $('#agent-connection').dataset.state === 'disconnected' && !$('#agent-disconnect').disabled);
    $('#agent-choose').click();
    assert.isEmpty($('#agent-log').children);
  });

  it('reports unavailable draft sources without opening an empty review dialog', async () => {
    drafts = [{ name: 'hero' }];
    await connect();
    responses.set('/studio/agent/draft/hero', async () => {
      throw Error('Draft no longer exists');
    });
    clickText('.draft-controls button', 'Review block');
    await waitFor(() => notices.some(([text]) => text === 'Draft no longer exists'));
    assert.isFalse($('.draft-review').open);
    responses.delete('/studio/agent/draft/hero');
    clickText('.draft-controls button', 'Review block');
    await waitFor(() => $('.draft-review').open);
    clickText('.draft-review .dialog-actions button', 'Decide later');
    await waitFor(() => !$('.draft-review').open);
    assert.include($('.draft-status').textContent, 'Waiting for your review');
  });
});
