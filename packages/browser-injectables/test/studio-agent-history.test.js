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
import { createAgentHistory } from '../src/studio-agent-history.js';

describe('Saved assistant conversations', () => {
  let root;
  let history;
  let studio;
  let record;
  let calls;
  let toggles;
  let fresh;
  const $ = (selector) => root.querySelector(selector);
  const tick = () => new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  async function openRecord() {
    $('#agent-history-toggle').click();
    await tick();
    $('[data-conversation]').click();
    await tick();
  }
  beforeEach(() => {
    root = document.createElement('main');
    root.innerHTML = '<div id="agent-workspace"></div>';
    document.body.append(root);
    calls = [];
    toggles = [];
    fresh = 0;
    record = {
      id: 'chat-one',
      title: 'Build <hero>',
      agent: 'copilot',
      updatedAt: '2026-01-02T10:00:00Z',
      messages: 2,
      events: [],
      artifacts: [],
    };
    studio = {
      route: '/studio',
      mutate: async (...args) => {
        calls.push(args);
        if (args[0].endsWith('/artifact')) {
          return { files: [{ path: 'blocks/hero/hero.js', content: '<script>source</script>' }] };
        }
        if (args[0].endsWith('/chat-one')) {
          return record;
        }
        return { conversations: [record] };
      },
      open: (path) => calls.push(['open', path]),
    };
    history = createAgentHistory(studio, {
      nameOf: (id) => (id === 'copilot' ? 'Copilot' : id),
      onToggle: (value) => toggles.push(value),
      onNew: () => {
        fresh += 1;
      },
    });
  });
  afterEach(() => root.remove());

  it('browses, searches by agent or title, restores focus and starts a fresh chat', async () => {
    $('#agent-history-toggle').click();
    await tick();
    assert.isTrue(history.isOpen);
    assert.equal($('#agent-history-toggle').getAttribute('aria-expanded'), 'true');
    assert.include($('.agent-history-list').textContent, 'Build <hero>');
    assert.isNull($('hero'));
    const search = $('input');
    search.value = 'missing';
    search.dispatchEvent(new Event('input'));
    assert.include($('[role="status"]').textContent, 'No conversations match');
    search.value = 'COPILOT';
    search.dispatchEvent(new Event('input'));
    $('[data-conversation]').click();
    await tick();
    assert.isFalse($('.agent-history-detail').hidden);
    assert.include($('.agent-history-readonly').textContent, 'No edits or publishing actions are replayed');
    assert.equal(document.activeElement, $('.agent-history-detail h3'));
    $('.agent-history-detail button').click();
    assert.equal(document.activeElement, $('[data-conversation]'));
    $('#agent-history-toggle').click();
    assert.isFalse(history.isOpen);
    assert.deepEqual(toggles, [true, false]);
    $('#agent-new-chat').click();
    assert.equal(fresh, 1);
    assert.lengthOf(calls, 2);
  });

  it('disables browsing and new-chat controls during active turns, including loaded records', async () => {
    history.update('working');
    assert.isTrue($('#agent-history-toggle').disabled);
    assert.isTrue($('#agent-new-chat').disabled);
    $('#agent-history-toggle').dispatchEvent(new Event('click'));
    assert.isFalse(history.isOpen);
    history.update('ready');
    $('#agent-history-toggle').click();
    await tick();
    history.update('loading');
    assert.isFalse($('#agent-history-toggle').disabled);
    assert.isTrue($('[data-conversation]').disabled);
    $('[data-conversation]').dispatchEvent(new Event('click'));
    assert.lengthOf(calls, 1);
    history.update('ready');
    assert.isFalse($('[data-conversation]').disabled);
  });

  it('reports empty lists, warnings and request failures without replaying anything', async () => {
    studio.mutate = async () => ({ conversations: [] });
    $('#agent-history-toggle').click();
    await tick();
    assert.include($('[role="status"]').textContent, 'No saved conversations yet');
    history.close();
    studio.mutate = async () => ({ conversations: [record], warning: 'Archive is read-only' });
    $('#agent-history-toggle').click();
    await tick();
    assert.equal($('[role="status"]').textContent, 'Archive is read-only');
    studio.mutate = async () => {
      throw Error('Offline');
    };
    $('[data-conversation]').click();
    await tick();
    assert.include($('[role="status"]').textContent, 'Could not open this conversation: Offline');
    history.close();
    $('#agent-history-toggle').click();
    await tick();
    assert.include($('[role="status"]').textContent, 'Close and reopen');
  });

  it('ignores late responses after closing either the list or conversation', async () => {
    let finish;
    studio.mutate = () => new Promise((resolve) => {
      finish = resolve;
    });
    $('#agent-history-toggle').click();
    history.close();
    finish({ conversations: [record] });
    await tick();
    assert.isEmpty($('.agent-history-list').children);
    studio.mutate = async () => ({ conversations: [record] });
    $('#agent-history-toggle').click();
    await tick();
    studio.mutate = () => new Promise((resolve) => {
      finish = resolve;
    });
    $('[data-conversation]').click();
    history.close();
    finish(record);
    await tick();
    assert.isEmpty($('.agent-history-detail').children);
  });

  it('renders streaming text, sketches, grouped tools, plans and notes safely', async () => {
    record.updatedAt = 'invalid date';
    record.events = [
      { type: 'user', text: '<img src=x>', image: 'aGVsbG8=' },
      { type: 'assistant', text: '**Hello' },
      { type: 'assistant', text: ' world**' },
      {
        type: 'tool', title: 'Read files', status: 'completed', files: ['one.js'],
      },
      { type: 'tool', text: 'Write files', status: 'failed' },
      { type: 'plan', entries: [{ content: 'Make a page' }] },
      { type: 'plan' },
      { type: 'tool', text: 'Stop', status: 'cancelled' },
      { type: 'tool', text: 'Waiting' },
      { type: 'error', text: 'Failure', files: ['file.html'] },
      { type: 'artifact', text: 'Never render this' },
    ];
    await openRecord();
    const log = $('.agent-history-log');
    assert.equal(log.querySelectorAll('.msg-agent').length, 1);
    assert.equal(log.querySelector('.msg-agent strong:last-child').textContent, 'Hello world');
    assert.include(log.querySelector('.msg-user').textContent, '<img src=x>');
    assert.equal(log.querySelector('.msg-sketch').alt, 'Your block sketch');
    assert.deepEqual([...log.querySelectorAll('.agent-history-tools summary')].map((node) => node.textContent), ['2 tool steps', '2 tool steps']);
    assert.include(log.textContent, 'Not completed');
    assert.include(log.textContent, 'Stopped');
    assert.include(log.textContent, 'file.html');
    assert.notInclude(log.textContent, 'Never render this');
    assert.equal(log.querySelector('li').textContent, 'Make a page');
  });

  it('validates artifact previews and external links and preserves archived block output', async () => {
    record.artifacts = [
      {
        id: 'page',
        kind: 'page',
        path: '/test/preview',
        title: 'Page',
        files: ['test.html'],
        daUrl: 'https://da.live/#/org/site',
        previewUrl: 'https://preview.example/test',
        liveUrl: 'http://unsafe.example',
      },
      { kind: 'page', path: '//evil.example/page', title: 'Off origin' },
      { kind: 'page', path: '/%2fprivate', title: 'Encoded' },
      { kind: 'block', name: '../bad', title: 'Traversal' },
      { kind: 'block', name: 'hero', title: 'Hero' },
      {
        kind: 'block',
        name: 'archived',
        title: 'Archived',
        localAvailable: false,
        archivedSources: true,
        files: ['old.js'],
      },
      {
        kind: 'block', name: 'image', title: 'Image', localAvailable: false, image: 'aGVsbG8=',
      },
      {
        kind: 'block', name: 'gone', title: 'Gone', localAvailable: false,
      },
      {
        kind: 'page', path: '/safe', title: 'Unsafe link', previewUrl: 'https://user:pass@example.com',
      },
    ];
    await openRecord();
    assert.lengthOf(root.querySelectorAll('.agent-history-artifact'), 5);
    const page = $('.agent-history-artifact');
    assert.include(page.textContent, 'Files may have changed');
    assert.isNull(page.querySelector('[aria-label="Live"]'));
    assert.equal(page.querySelector('[aria-label="DA"]').href, 'https://da.live/edit#/org/site/test/preview');
    page.querySelector('button').click();
    assert.deepEqual(calls.at(-1), ['open', '/test/preview']);
    assert.equal($('.agent-history-artifact-image').alt, 'Recorded output of Image');
    assert.include($('.agent-history-log').textContent, 'Recorded source from this conversation');
    assert.include($('.agent-history-log').textContent, 'local block is no longer present');
    assert.equal(page.querySelector('iframe').getAttribute('sandbox'), 'allow-scripts allow-same-origin');
  });

  it('lazily loads source exactly once and renders it as text, with retry after failures', async () => {
    record.artifacts = [{
      id: 'block', kind: 'block', name: 'hero', title: 'Hero', files: ['hero.js'],
    }];
    await openRecord();
    const sources = $('.agent-history-artifact-source');
    let attempts = 0;
    studio.mutate = async (...args) => {
      calls.push(args);
      attempts += 1;
      if (attempts === 1) {
        throw Error('Read failed');
      }
      return { files: [{ path: 'hero.js', content: '<script>not executable</script>' }] };
    };
    sources.open = true;
    await tick();
    assert.include(sources.textContent, 'Close and reopen to retry');
    sources.open = false;
    await tick();
    sources.open = true;
    await tick();
    assert.equal(sources.querySelector('pre code').textContent, '<script>not executable</script>');
    assert.isNull(sources.querySelector('script'));
    sources.dispatchEvent(new Event('toggle'));
    sources.open = false;
    await tick();
    sources.open = true;
    await tick();
    assert.equal(attempts, 2);
    assert.deepEqual(calls.at(-1), ['/studio/agent/history/chat-one/artifact', 'POST', { artifactId: 'block' }]);
  });
});
