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
import assert from 'assert';
import path from 'path';
import fs from 'fs/promises';
import StudioAgentHistory from '../src/server/StudioAgentHistory.js';
import StudioAgentArtifacts from '../src/server/StudioAgentArtifacts.js';
import { workspaceDirectory } from '../src/content/studio-workspace.js';
import { createTestRoot } from './utils.js';

describe('Studio saved conversations', () => {
  let root;
  let history;

  beforeEach(async () => {
    root = await createTestRoot();
    history = new StudioAgentHistory(root);
  });

  afterEach(async () => {
    await history.flush();
    await fs.rm(workspaceDirectory(root), { recursive: true, force: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  it('keeps multiple full display transcripts across restarts without actions or private reasoning', async () => {
    assert.deepEqual((await history.list()).conversations, []);
    history.start('copilot', 'native-one');
    const first = history.current.id;
    history.record({ type: 'user', text: 'Create a page from /local/brief.pdf', rawContext: 'not persisted' });
    for (let i = 0; i < 1100; i += 1) {
      history.record({ type: 'assistant', text: 'a' });
    }
    history.record({ type: 'agent_thought_chunk', text: 'private reasoning' });
    history.record({
      type: 'tool',
      id: 'tool:1',
      title: 'Push to DA',
      status: 'in_progress',
      args: { token: 'not persisted' },
      rawInput: { secret: true },
    });
    history.record({
      type: 'tool', id: 'tool:1', title: 'Push to DA', status: 'completed', files: ['content/demo.html'],
    });
    history.record({
      type: 'turn', text: 'Done', draft: 'must-not-accept', experiment: 'must-not-run', files: ['content/demo.html'],
    });
    history.record({
      type: 'artifact',
      text: 'Page output',
      kind: 'page',
      path: '/demo',
      operation: 'publish_page',
      result: { access_token: 'not persisted' },
      args: { token: 'not persisted' },
    });
    await history.flush();
    history.start('copilot', 'native-two');
    const second = history.current.id;
    history.record({ type: 'user', text: 'Draw a product block' });
    history.record({ type: 'assistant', text: 'Created the block.' });
    await history.flush();
    const restored = new StudioAgentHistory(root);
    const { conversations } = await restored.list();
    assert.equal(conversations.length, 2);
    assert.equal(conversations[0].id, second);
    assert.equal(conversations.find((record) => record.id === first).title, 'Create a page from /local/brief.pdf');
    const saved = await restored.read(first);
    assert.equal(saved.sessionId, 'native-one');
    assert.equal(saved.events[0].text, 'Create a page from /local/brief.pdf');
    assert.equal(saved.events[1].text.length, 1100);
    assert.equal(saved.events.filter((event) => event.type === 'tool').length, 1);
    assert.equal(saved.events[2].status, 'completed');
    assert.equal(saved.events.find((event) => event.type === 'artifact').path, '/demo');
    assert.doesNotMatch(JSON.stringify(saved), /rawContext|rawInput|not persisted|private reasoning|must-not/);
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(path.join(history.directory, `${first}.json`))).mode % 512, 0o600);
    }
    assert.deepEqual(await fs.readdir(root), []);
    const other = new StudioAgentHistory(path.join(root, 'other-project'));
    assert.deepEqual((await other.list()).conversations, []);
  });

  it('archives bounded generated source that remains readable after reset without following links', async () => {
    await fs.mkdir(path.join(root, 'blocks/demo/_studio'), { recursive: true });
    await fs.writeFile(path.join(root, 'blocks/demo/demo.js'), 'export default function decorate() {}\n');
    await fs.writeFile(path.join(root, 'blocks/demo/_studio/sample.html'), '<div class="demo">Example</div>');
    await fs.writeFile(path.join(root, 'unrelated.txt'), 'Do not archive');
    await fs.symlink(path.join(root, 'unrelated.txt'), path.join(root, 'blocks/demo/demo.css'));
    history.start('copilot');
    history.record({ type: 'user', text: 'Draw a demo block' });
    history.record({
      type: 'artifact',
      kind: 'block',
      name: 'demo',
      sources: [{ path: '../unrelated.txt', content: 'Do not archive' }],
    });
    history.capture(['blocks/demo/demo.js', '../unrelated.txt']);
    await history.flush();
    await fs.rm(path.join(root, 'blocks/demo'), { recursive: true });
    const saved = await history.read(history.current.id);
    const helper = new StudioAgentArtifacts({
      blocks: { async safePath() { throw Error('Removed by reset'); } },
    });
    const [artifact] = await helper.describe(saved);
    assert.equal(artifact.localAvailable, false);
    assert.equal(artifact.archivedSources, true);
    assert.deepEqual(artifact.files, ['blocks/demo/demo.js', 'blocks/demo/_studio/sample.html']);
    const source = await helper.source(saved, artifact.id);
    assert.equal(source.files[0].content, 'export default function decorate() {}\n');
    assert.doesNotMatch(JSON.stringify(saved), /Do not archive/);
  });

  it('replaces loaded user chunks and ignores corrupt files without losing valid conversations', async () => {
    history.start('copilot');
    const { id } = history.current;
    history.record({ type: 'user', text: 'Create ' });
    history.record({ type: 'user', text: 'Create a page' }, true);
    await history.flush();
    const corrupt = '00000000-0000-0000-0000-000000000001.json';
    await fs.writeFile(path.join(history.directory, corrupt), '{broken json');
    assert.equal((await history.list()).conversations.length, 1);
    assert.equal((await history.read(id)).events.length, 1);
    assert.equal((await history.read(id)).events[0].text, 'Create a page');
    await assert.rejects(history.read('../project.json'), { status: 400 });
    await assert.rejects(history.read('00000000-0000-0000-0000-000000000002'), { status: 404 });
  });

  it('refuses symlink storage and reports a persistence failure instead of silently claiming it saved', async () => {
    history.start('copilot');
    history.record({ type: 'user', text: 'Keep my work' });
    await history.flush();
    const file = path.join(history.directory, `${history.current.id}.json`);
    const outside = path.join(root, 'outside.json');
    await fs.writeFile(outside, 'do not change');
    await fs.unlink(file);
    await fs.symlink(outside, file);
    history.record({ type: 'assistant', text: 'Reply' });
    await history.flush();
    assert.match(history.error, /could not be saved/);
    assert.equal(await fs.readFile(outside, 'utf8'), 'do not change');
    await assert.rejects(history.read(history.current.id), /Invalid conversation history/);
    await fs.unlink(file);
    await history.flush();
    assert.equal(history.error, null);
    assert.equal((await history.read(history.current.id)).events.length, 2);
    await fs.rm(history.directory, { recursive: true });
    await fs.symlink(root, history.directory);
    history.record({ type: 'assistant', text: 'Another reply' });
    await history.flush();
    assert.match(history.error, /real directories/);
    await assert.rejects(history.list(), /real directories/);
    assert.deepEqual(await fs.readdir(root), ['outside.json']);
    await fs.unlink(history.directory);
  });
});
