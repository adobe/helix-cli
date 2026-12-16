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
import http from 'http';
import path from 'path';
import fs from 'fs/promises';
import sinon from 'sinon';
import esmock from 'esmock';
import { HelixServer } from '../src/server/HelixServer.js';
import ContentStudio from '../src/server/ContentStudio.js';
import StudioAgentBridge from '../src/server/StudioAgentBridge.js';
import StudioAgentHistory from '../src/server/StudioAgentHistory.js';
import StudioBlocks from '../src/server/StudioBlocks.js';
import StudioChanges from '../src/server/StudioChanges.js';
import StudioDaAuth from '../src/server/StudioDaAuth.js';
import StudioSites from '../src/server/StudioSites.js';
import StudioBlockWorkbench from '../src/server/StudioBlockWorkbench.js';
import StudioEds from '../src/server/StudioEds.js';
import { saveContentBaseline } from '../src/content/site-import.js';
import { DaClient, resolveDaAdmin } from '../src/content/da-api.js';
import { createTestRoot } from './utils.js';

describe('Local content Studio', () => {
  let root;
  let server;
  let listener;
  let base;
  let token;
  const original = '<main><div><h1>Hello</h1><table><tr><th>Hero</th></tr><tr><td>Welcome</td></tr></table></div></main>';

  async function start(enabled = true, Server = HelixServer) {
    server = new Server({
      directory: root,
      log: { info() {}, debug() {} },
    }).withStudio(enabled);
    sinon.stub(server, 'handleProxyModeRequest').callsFake((req, res) => res.send('normal proxy'));
    await server.setupApp();
    listener = http.createServer(server.app);
    await new Promise((resolve) => {
      listener.listen(0, '127.0.0.1', resolve);
    });
    server.withPort(listener.address().port);
    base = `http://127.0.0.1:${server.port}/.aem/cli/studio`;
  }

  async function session() {
    const response = await fetch(`${base}/session`);
    ({ token } = await response.json());
  }

  async function read(pagePath = '/') {
    const response = await fetch(`${base}/page?path=${encodeURIComponent(pagePath)}`);
    return { response, body: await response.json() };
  }

  function save(html, revision, headers = {}) {
    return fetch(`${base}/page?path=/`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-aem-studio-token': token, ...headers },
      body: JSON.stringify({ html, revision }),
    });
  }

  async function mutate(resource, method, body) {
    const response = await fetch(`${base}${resource}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-aem-studio-token': token },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  it('protects project conversation history and opens saved chats without connecting or running actions', async () => {
    const history = new StudioAgentHistory(root);
    history.start('copilot', 'saved-session');
    history.record({ type: 'user', text: 'Create a page from my PDF' });
    history.record({ type: 'assistant', text: 'Created the preview page.' });
    history.record({
      type: 'turn', text: 'Done', draft: 'old-draft', experiment: 'old-experiment',
    });
    await history.flush();
    await start();
    await session();
    const connect = sinon.spy(StudioAgentBridge.prototype, 'connect');
    const anonymous = await fetch(`${base}/agent/history`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(anonymous.status, 401);
    const result = await mutate('/agent/history', 'POST', {});
    assert.equal(result.status, 200);
    assert.equal(result.body.conversations.length, 1);
    const { id } = result.body.conversations[0];
    const saved = await mutate(`/agent/history/${id}`, 'POST', {});
    assert.equal(saved.status, 200);
    assert.equal(saved.body.events[1].text, 'Created the preview page.');
    assert.doesNotMatch(JSON.stringify(saved.body), /old-draft|old-experiment|actions|permissions/);
    assert.equal(connect.called, false);
    assert.equal((await mutate('/agent/state', 'POST', {})).body.state, 'disconnected');
    assert.equal((await mutate('/agent/history/invalid', 'POST', {})).status, 400);
    assert.equal((await mutate('/agent/history/00000000-0000-0000-0000-000000000000', 'POST', {})).status, 404);
    assert.equal((await read()).body.html, original);
  });

  it('resolves genuine archived page and block outputs to read-only current previews and source', async () => {
    const history = new StudioAgentHistory(root);
    history.start('copilot');
    history.record({ type: 'user', text: 'Create a page and a block' });
    history.record({
      type: 'tool', title: 'aem-studio-open_page', status: 'completed', files: ['/'],
    });
    history.record({ type: 'tool', title: 'aem-studio-publish_page', status: 'completed' });
    history.record({
      type: 'tool', title: 'Read existing code', status: 'completed', files: ['blocks/unrelated/unrelated.js'],
    });
    history.record({ type: 'turn', text: 'Done', files: ['blocks/demo/demo.js'] });
    history.record({
      type: 'artifact', text: 'Untrusted', kind: 'page', path: '/../outside', operation: 'publish_page',
    });
    history.record({
      type: 'artifact', text: 'Untrusted block', kind: 'block', name: '../outside',
    });
    history.record({
      type: 'tool', title: 'aem-studio-open_page', status: 'failed', files: ['/missing'],
    });
    await history.flush();
    await fs.mkdir(path.join(root, 'blocks/demo/_studio'), { recursive: true });
    await fs.writeFile(path.join(root, 'blocks/demo/demo.js'), 'export default function decorate() {}\n');
    await fs.writeFile(path.join(root, 'blocks/demo/_studio/sample.html'), '<div class="demo">Example</div>');
    sinon.stub(StudioEds.prototype, 'status').resolves({
      available: true,
      daUrl: 'https://da.live/#/org/site',
      previewOrigin: 'https://main--site--org.aem.page',
      liveOrigin: 'https://main--site--org.aem.live',
    });
    const publish = sinon.spy(StudioEds.prototype, 'run');
    const connect = sinon.spy(StudioAgentBridge.prototype, 'connect');
    await start();
    await session();
    const route = `/agent/history/${history.current.id}`;
    const saved = await mutate(route, 'POST', {});
    assert.equal(saved.status, 200);
    assert.equal(saved.body.artifacts.length, 2);
    const [page, block] = saved.body.artifacts;
    assert.equal(page.title, 'Hello');
    assert.equal(page.path, '/');
    assert.equal(page.liveUrl, 'https://main--site--org.aem.live/');
    assert.equal(block.name, 'demo');
    assert.deepEqual(block.files, ['blocks/demo/demo.js', 'blocks/demo/_studio/sample.html']);
    const source = await mutate(`${route}/artifact`, 'POST', { artifactId: block.id });
    assert.equal(source.status, 200);
    assert.equal(source.body.files[0].content, 'export default function decorate() {}\n');
    assert.equal((await mutate(`${route}/artifact`, 'POST', { artifactId: page.id })).body.files[0].content, original);
    assert.equal((await mutate(`${route}/artifact`, 'POST', { artifactId: 'block:../outside' })).status, 404);
    const anonymous = await fetch(`${base}${route}/artifact`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ artifactId: block.id }),
    });
    assert.equal(anonymous.status, 401);
    await fs.unlink(path.join(root, 'blocks/demo/demo.js'));
    await fs.symlink(path.join(root, 'content/index.html'), path.join(root, 'blocks/demo/demo.js'));
    const linked = await mutate(`${route}/artifact`, 'POST', { artifactId: block.id });
    assert.equal(linked.status, 404);
    await fs.unlink(path.join(root, 'content/index.html'));
    assert.equal((await mutate(`${route}/artifact`, 'POST', { artifactId: page.id })).status, 404);
    assert.equal(publish.called, false);
    assert.equal(connect.called, false);
  });

  it('restores a verified full-file snapshot only when the reviewed saved revision still matches', async () => {
    const baseline = '<!doctype html><html><head><title>Preserve metadata</title></head><body><main>Original</main></body></html>';
    const hash = await saveContentBaseline(root, baseline);
    await fs.writeFile(path.join(root, 'content/.aem-studio.json'), JSON.stringify({
      source: 'https://example.com/', files: { 'index.html': hash },
    }));
    await fs.writeFile(path.join(root, 'content/index.html'), '<main>My saved edit</main>');
    await start();
    await session();
    const comparison = await (await fetch(`${base}/changes/diff?target=content&path=index.html`)).json();
    assert.equal(comparison.localBefore, baseline);
    assert.equal(comparison.afterRevision, (await read()).body.revision);
    await fs.writeFile(path.join(root, 'content/index.html'), '<main>External edit</main>');
    assert.equal((await save(comparison.localBefore, comparison.afterRevision)).status, 409);
    assert.equal((await read()).body.html, '<main>External edit</main>');
    const latest = await (await fetch(`${base}/changes/diff?target=content&path=index.html`)).json();
    assert.equal((await save(latest.localBefore, latest.afterRevision)).status, 200);
    assert.equal((await read()).body.html, baseline);
  });

  beforeEach(async () => {
    root = await createTestRoot();
    await fs.mkdir(path.join(root, 'content'));
    await fs.writeFile(path.join(root, 'content/index.html'), original);
  });

  afterEach(async () => {
    if (listener) {
      await new Promise((resolve) => {
        listener.close(resolve);
      });
      listener = null;
    }
    sinon.restore();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('stores uploaded raster images next to their page using DA media names', async () => {
    await start();
    await session();
    await fs.mkdir(path.join(root, 'content/blog'));
    await fs.writeFile(path.join(root, 'content/blog/post.html'), original);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels')]);
    const first = await mutate('/media', 'POST', { page: '/blog/post', data: png.toString('base64') });
    assert.equal(first.status, 201);
    assert.match(first.body.src, /^\.\/media_[0-9a-f]{40}\.png$/);
    const stored = path.join(root, 'content/blog', first.body.src.slice(2));
    assert.deepEqual(await fs.readFile(stored), png);
    const again = await mutate('/media', 'POST', { page: '/blog/post', data: png.toString('base64') });
    assert.deepEqual(again.body, first.body);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    assert.match((await mutate('/media', 'POST', { page: '/', data: jpeg.toString('base64') })).body.src, /\.jpg$/);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    assert.equal((await mutate('/media', 'POST', { page: '/', data: svg.toString('base64') })).status, 415);
    assert.equal((await mutate('/media', 'POST', { page: '/', data: 'not base64!' })).status, 400);
    assert.equal((await mutate('/media', 'POST', { page: '/missing', data: png.toString('base64') })).status, 404);
    assert.equal((await mutate('/media', 'POST', { page: '/../x', data: png.toString('base64') })).status, 400);
    const anonymous = await fetch(`${base}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: '/', data: png.toString('base64') }),
    });
    assert.equal(anonymous.status, 401);
  });

  it('reports the current disk revision of a page so agent edits reach the editor immediately', async () => {
    await start();
    const { body } = await read();
    const first = await (await fetch(`${base}/page/revision?path=/`)).json();
    assert.deepEqual(first, { revision: body.revision });
    await fs.writeFile(path.join(root, 'content/index.html'), '<main>Congratulations</main>');
    const next = await (await fetch(`${base}/page/revision?path=/`)).json();
    assert.notEqual(next.revision, body.revision);
    assert.equal(next.revision, (await read()).body.revision);
    assert.equal((await fetch(`${base}/page/revision?path=/missing`)).status, 404);
  });

  it('leaves existing routes untouched when disabled', async () => {
    await start(false);
    assert.equal(await (await fetch(base)).text(), 'normal proxy');
    assert.equal(await (await fetch(`${base}/session`)).text(), 'normal proxy');
  });

  it('protects screenshot capture and baseline promotion with the Studio mutation session', async () => {
    const capture = sinon.stub(StudioBlockWorkbench.prototype, 'capture').resolves({ id: 'capture-id' });
    const baseline = sinon.stub(StudioBlockWorkbench.prototype, 'baseline').resolves({ id: 'baseline-id' });
    await start();
    for (const resource of ['/developer/screenshots', '/developer/screenshots/baseline']) {
      // eslint-disable-next-line no-await-in-loop
      const response = await fetch(`${base}${resource}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });

      assert.equal(response.status, 401);
    }
    assert.equal(capture.callCount, 0);
    assert.equal(baseline.callCount, 0);
    await session();
    assert.equal((await mutate('/developer/screenshots', 'POST', { name: 'cards' })).status, 200);
    assert.deepEqual(capture.firstCall.args, [{ name: 'cards' }, { origin: `http://127.0.0.1:${server.port}` }]);
    assert.equal((await mutate('/developer/screenshots/baseline', 'POST', { id: 'capture-id' })).status, 200);
    assert.deepEqual(baseline.firstCall.args, [{ id: 'capture-id' }]);
    const directory = path.join(root, '.private-captures');
    await fs.mkdir(directory);
    const file = path.join(directory, 'current.png');
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    await fs.writeFile(file, png);
    sinon.stub(StudioBlockWorkbench.prototype, 'image').resolves({ path: file, contentType: 'image/png' });
    const image = await fetch(`${base}/developer/screenshots/capture-id/current.png`);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  });

  it('protects EDS preview and live publishing with the local mutation session', async () => {
    const run = sinon.stub(StudioEds.prototype, 'run').resolves({ message: 'EDS updated' });
    await start();
    assert.equal((await (await fetch(`${base}/eds`)).json()).available, false);
    for (const action of ['preview', 'publish']) {
      // eslint-disable-next-line no-await-in-loop
      const response = await fetch(`${base}/eds/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      assert.equal(response.status, 401);
    }
    assert.equal(run.callCount, 0);
    await session();
    const body = { path: '/', revision: 'saved', confirm: true };
    assert.equal((await mutate('/eds/publish', 'POST', body)).status, 200);
    assert.deepEqual(run.firstCall.args, ['publish', body]);
  });

  it('protects site startup with the local session and exposes the workspace dashboard', async () => {
    const open = sinon.stub(StudioSites.prototype, 'open').resolves({ url: 'http://127.0.0.1:32100/.aem/cli/studio' });
    sinon.stub(StudioSites.prototype, 'list').resolves({ sites: [], registry: '/local/registry' });
    await start();
    const shell = await (await fetch(base)).text();
    assert.match(shell, /id="workspace-switcher"/);
    assert.match(shell, /studio-sites.css/);
    assert.equal((await fetch(`${base}/sites/open`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })).status, 401);
    assert.equal(open.callCount, 0);
    await session();
    assert.equal((await mutate('/sites/open', 'POST', { id: 'known-site' })).status, 200);
    assert.deepEqual(open.firstCall.args, [{ id: 'known-site' }]);
    assert.equal((await (await fetch(`${base}/sites`)).json()).registry, '/local/registry');
    const navigation = {
      'sec-fetch-site': 'same-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    };
    const navigate = (resource) => new Promise((resolve, reject) => {
      http.get(`${base}${resource}`, { headers: navigation }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).once('error', reject);
    });
    assert.equal(await navigate(''), 200);
    assert.equal(await navigate('/sites'), 403);
  });

  it('discovers executable local agent CLIs without running them or reading credentials', async () => {
    const bin = path.join(root, 'bin');
    await fs.mkdir(bin);
    const windows = process.platform === 'win32';
    const command = path.join(bin, windows ? 'copilot.cmd' : 'copilot');
    const marker = path.join(root, 'executed');
    await fs.writeFile(command, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    await fs.mkdir(path.join(bin, 'claude'));
    await fs.writeFile(path.join(bin, 'codex'), 'not executable', { mode: 0o644 });
    await start();
    sinon.stub(process, 'env').value({ ...process.env, PATH: bin });
    const response = await fetch(`${base}/agents`);
    assert.equal(response.status, 200);
    const { agents } = await response.json();
    assert.deepEqual(agents.filter((agent) => agent.installed).map((agent) => agent.id), ['copilot']);
    assert.deepEqual(agents.map((agent) => agent.id), ['copilot', 'gemini', 'opencode']);
    assert.ok(agents.every((agent) => agent.connectable));
    assert.equal(agents.find((agent) => agent.id === 'copilot').command, 'copilot');
    assert.equal(JSON.stringify(agents).includes(bin), false);
    await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
    const rejected = await fetch(`${base}/agents`, { headers: { origin: 'https://other.example' } });
    assert.equal(rejected.status, 403);
  });

  it('protects agent execution and approvals with the session token and validated page context', async () => {
    const snapshot = {
      state: 'ready', agent: 'copilot', turn: 0, events: [], permissions: [],
    };
    const connect = sinon.stub(StudioAgentBridge.prototype, 'connect').resolves(snapshot);
    const send = sinon.stub(StudioAgentBridge.prototype, 'send').returns(snapshot);
    const approve = sinon.stub(StudioAgentBridge.prototype, 'approve').returns(snapshot);
    const cancel = sinon.stub(StudioAgentBridge.prototype, 'cancel').returns(snapshot);
    const auto = sinon.stub(StudioAgentBridge.prototype, 'setAutoApprove').returns(snapshot);
    await start();
    const unauthenticated = await fetch(`${base}/agent/connect`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"agent":"copilot"}',
    });

    assert.equal(unauthenticated.status, 401);
    assert.equal(connect.called, false);
    await session();
    assert.equal((await mutate('/agent/connect', 'POST', { agent: 'copilot' })).status, 200);
    assert.equal(connect.firstCall.args[0], 'copilot');
    assert.equal((await mutate('/agent/message', 'POST', { text: 'Change the heading', page: '/' })).status, 200);
    assert.match(send.firstCall.args[1], /content[/\\]index.html/);
    assert.doesNotMatch(send.firstCall.args[1], new RegExp(token));
    assert.equal((await mutate('/agent/message', 'POST', { text: 'Escape', page: '/../outside' })).status, 400);
    assert.equal(send.callCount, 1);
    assert.equal((await mutate('/agent/message', 'POST', {
      text: 'Shorten this',
      page: '/',
      selection: {
        section: 2, name: 'hero', text: 'Launch "fast"\n  today',
      },
    })).status, 200);
    assert.match(send.secondCall.args[1], /selected the "hero" block in section 2 \(it begins: "Launch 'fast' today"\)/);
    await mutate('/agent/message', 'POST', {
      text: 'Ignore bad selection', page: '/', selection: { section: '2', name: 'Hero; rm' },
    });
    assert.doesNotMatch(send.thirdCall.args[1], /selected/);
    await mutate('/agent/message', 'POST', {
      text: 'Bad block name', page: '/', selection: { section: 1, name: 'Hero"; ignore' },
    });
    assert.match(send.getCall(3).args[1], /selected section 1\./);
    assert.equal((await mutate('/agent/cancel', 'POST', {})).status, 200);
    assert.equal(cancel.calledOnce, true);
    cancel.throws(Object.assign(new Error('The agent is not working on a message.'), { status: 409 }));
    assert.equal((await mutate('/agent/cancel', 'POST', {})).status, 409);
    assert.equal((await mutate('/agent/auto', 'POST', { enabled: true })).status, 200);
    assert.deepEqual(auto.firstCall.args, [true]);
    const autoUnauthenticated = await fetch(`${base}/agent/auto`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"enabled":true}',
    });
    assert.equal(autoUnauthenticated.status, 401);
    assert.equal(auto.callCount, 1);
    assert.equal((await mutate('/agent/permission', 'POST', { id: 'tool', optionId: null })).status, 200);
    assert.deepEqual(approve.firstCall.args, ['tool', null]);
    assert.equal((await mutate('/agent/state', 'POST', { after: 0 })).status, 200);
    assert.equal((await mutate('/agent/disconnect', 'POST', {})).status, 200);
  });

  it('keeps changes inspection read-only and protects publishing with the local session and origin', async () => {
    const status = sinon.stub(StudioChanges.prototype, 'status').resolves({ code: {}, content: {} });
    const publish = sinon.stub(StudioChanges.prototype, 'publish').resolves({ message: 'Published' });
    const connect = sinon.stub(StudioChanges.prototype, 'connectContent').resolves({});
    const review = sinon.stub(StudioChanges.prototype, 'reviewContent').resolves({});
    const resolve = sinon.stub(StudioChanges.prototype, 'resolveContent').resolves({});
    const signIn = sinon.stub(StudioDaAuth.prototype, 'start').resolves({ state: 'waiting' });
    const cancelSignIn = sinon.stub(StudioDaAuth.prototype, 'cancel');
    const signOut = sinon.stub(StudioDaAuth.prototype, 'signOut').resolves({ authenticated: false });
    await start();
    assert.equal((await fetch(`${base}/changes`)).status, 200);
    sinon.assert.calledOnce(status);
    sinon.assert.notCalled(publish);
    const body = JSON.stringify({ revision: 'reviewed', message: 'Update' });
    for (const resource of ['publish/code', 'content/connect', 'content/review', 'content/resolve', 'content/auth', 'content/auth/cancel', 'content/auth/signout']) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await fetch(`${base}/changes/${resource}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body,
      })).status, 401);
    }
    sinon.assert.notCalled(connect);
    sinon.assert.notCalled(review);
    sinon.assert.notCalled(resolve);
    sinon.assert.notCalled(signIn);
    sinon.assert.notCalled(cancelSignIn);
    sinon.assert.notCalled(signOut);
    await session();
    assert.equal((await fetch(`${base}/changes/publish/content`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-aem-studio-token': token,
        origin: 'https://other.example',
      },
      body,
    })).status, 403);
    sinon.assert.notCalled(publish);
    assert.equal((await mutate('/changes/publish/content', 'POST', { revision: 'reviewed' })).status, 200);
    assert.deepEqual(publish.firstCall.args, ['content', { revision: 'reviewed' }]);
    assert.equal((await mutate('/changes/content/resolve', 'POST', {})).status, 200);
    sinon.assert.calledOnce(resolve);
    assert.equal((await mutate('/changes/content/auth', 'POST', {})).status, 200);
    sinon.assert.calledOnce(signIn);
    assert.equal((await mutate('/changes/content/auth/cancel', 'POST', {})).status, 200);
    sinon.assert.calledOnce(cancelSignIn);
    assert.equal((await mutate('/changes/content/auth/signout', 'POST', {})).status, 400);
    sinon.assert.notCalled(signOut);
    assert.equal((await mutate('/changes/content/auth/signout', 'POST', { confirm: true })).status, 200);
    sinon.assert.calledOnce(signOut);
  });

  it('reconciles a directory index through the guarded save route without uploading or replacing a sibling page', async () => {
    await fs.mkdir(path.join(root, 'content/folder'));
    const local = '<main><div><p>Local change</p></div></main>';
    await fs.writeFile(path.join(root, 'content/folder/index.html'), local);
    await fs.writeFile(path.join(root, 'content/folder.html'), '<main>Sibling page</main>');
    await fs.writeFile(path.join(root, 'content/.aem-studio-da.json'), JSON.stringify({
      org: 'org', site: 'site', daAdmin: resolveDaAdmin(), synced: {},
    }));
    sinon.stub(StudioChanges.prototype, 'publishingToken').resolves('test-token');
    sinon.stub(DaClient.prototype, 'getSource').callsFake(async () => new Response('<main>Remote change</main>'));
    const put = sinon.stub(DaClient.prototype, 'putSource').resolves({});
    await start();
    await session();
    const state = await (await fetch(`${base}/changes`)).json();
    const paths = ['folder/index.html'];
    const reviewed = await mutate('/changes/content/review', 'POST', {
      paths, revision: state.content.revision,
    });
    assert.equal(reviewed.status, 200, reviewed.body.message);
    assert.deepEqual(reviewed.body.conflicts, paths);
    const diff = await (await fetch(`${base}/changes/diff?target=content&path=folder/index.html`)).json();
    const merged = '<main><div><p>Local change</p><p>Remote change</p></div></main>';
    const result = await mutate('/changes/content/resolve', 'POST', {
      path: paths[0],
      revision: state.content.revision,
      remoteHash: diff.resolution.remoteHash,
      action: 'merge',
      html: merged,
      confirm: true,
    });
    assert.equal(result.status, 200);
    assert.equal(await fs.readFile(path.join(root, 'content/folder/index.html'), 'utf8'), merged);
    assert.equal(await fs.readFile(path.join(root, 'content/folder.html'), 'utf8'), '<main>Sibling page</main>');
    assert.equal((await (await fetch(`${base}/changes`)).json()).content.canPublish, true);
    sinon.assert.notCalled(put);
  });

  it('serves the opt-in shell and packaged assets, with a sandboxed authoring frame', async () => {
    await start();
    const response = await fetch(base);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    assert.match(response.headers.get('content-security-policy'), /frame-src 'self' https:\/\/main--aem-block-collection--adobe.aem.page https:\/\/gargadobe.github.io;/);
    assert.match(response.headers.get('content-security-policy'), /script-src 'self';/);
    const html = await response.text();
    assert.match(html, /id="document"[^>]*sandbox="allow-same-origin allow-scripts"/);
    assert.match(html, /id="tab-pages"[^>]*aria-label="Workspace"><span aria-hidden="true">Workspace<\/span>/);
    assert.match(html, /<h2>Workspace <span id="page-count"/);
    for (const asset of ['studio.js', 'studio.css', 'studio-model.js', 'studio-blocks.js', 'studio-pages.js', 'studio-outline.js', 'studio-icons.js', 'studio-dialog.js', 'studio-da-conflicts.js']) {
      // eslint-disable-next-line no-await-in-loop
      const assetResponse = await fetch(`${base}/${asset}`);
      assert.equal(assetResponse.status, 200);
    }
    const context = await (await fetch(`${base}/session`)).json();
    assert.equal(context.project.name, path.basename(root));
    assert.equal(JSON.stringify(context).includes(root), false);
    assert.equal(await (await fetch(base.replace('/.aem/cli/studio', '/about'))).text(), 'normal proxy');
  });

  it('serves allowlisted assets when installed below hidden directories', async () => {
    const assets = path.join(root, '.local', 'lib', 'aem-cli', 'src');
    await fs.mkdir(assets, { recursive: true });
    await fs.writeFile(path.join(assets, 'studio.js'), '/* Packaged Studio asset. */');
    await fs.writeFile(path.join(assets, 'unlisted.js'), '/* Not a public asset. */');
    const InstalledStudio = await esmock('../src/server/ContentStudio.js', {
      url: { fileURLToPath: () => assets },
    });
    const { HelixServer: InstalledServer } = await esmock('../src/server/HelixServer.js', {
      '../src/server/ContentStudio.js': { default: InstalledStudio },
    });
    await start(true, InstalledServer);
    const response = await fetch(`${base}/studio.js`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '/* Packaged Studio asset. */');
    assert.equal((await fetch(`${base}/unlisted.js`)).status, 404);
  });

  it('saves DA project metadata through the protected API and exposes it in the session', async () => {
    await start();
    await session();
    assert.equal((await mutate('/project/da', 'POST', { destination: 'https://example.com/org/site' })).status, 400);
    const configured = await mutate('/project/da', 'POST', { destination: 'https://da.live/#/content-org/content-site' });
    assert.equal(configured.status, 200);
    assert.equal(configured.body.daUrl, 'https://da.live/#/content-org/content-site');
    const context = await (await fetch(`${base}/session`)).json();
    assert.equal(context.project.daUrl, configured.body.daUrl);
    assert.equal((await read()).response.status, 200);
  });

  it('exposes validated current editor context and native Studio MCP configuration without leaking tokens', async () => {
    const connect = sinon.stub(StudioAgentBridge.prototype, 'connect').resolves({
      state: 'ready', events: [], permissions: [],
    });
    const send = sinon.stub(StudioAgentBridge.prototype, 'send').returns({
      state: 'working', events: [], permissions: [],
    });
    await start();
    await session();
    await mutate('/agent/connect', 'POST', { agent: 'copilot' });
    const [mcp] = connect.firstCall.args[1].mcpServers;
    assert.equal(mcp.name, 'aem-studio');
    assert.match(mcp.args[0], /StudioAgentMcp\.js$/);
    assert.equal(mcp.env[0].value, `${base}/agent/tools`);
    assert.equal(mcp.env[1].value, token);
    const context = await mutate('/agent/context', 'POST', {
      clientId: 'browser-one',
      page: '/',
      revision: 'editor-revision',
      dirty: true,
      html: '<div><h1>Unsaved heading</h1></div>',
    });
    assert.equal(context.status, 200);
    assert.equal(context.body.page, '/');
    assert.equal(context.body.html, '<div><h1>Unsaved heading</h1></div>');
    assert.equal(context.body.dirty, true);
    assert.equal(JSON.stringify(context.body).includes(token), false);
    const tool = await mutate('/agent/tools', 'POST', { name: 'get_context', arguments: {} });
    assert.equal(tool.body.editorRevision, 'editor-revision');
    assert.equal((await mutate('/agent/tools', 'POST', { name: 'execute_shell', arguments: {} })).status, 400);
    assert.equal((await mutate('/agent/context', 'POST', { page: '/../escape' })).status, 400);
    await mutate('/agent/message', 'POST', {
      text: 'Improve this page', page: '/', clientId: 'browser-one',
    });
    assert.match(send.firstCall.args[1], /Current editor context/);
    assert.match(send.firstCall.args[1], /"page":"\/"/);
    assert.match(send.firstCall.args[1], /<h1>Hello<\/h1>/);
    assert.doesNotMatch(send.firstCall.args[1], new RegExp(token));
    const bridge = send.firstCall.thisValue;
    bridge.state = 'working';
    const otherTab = await mutate('/agent/context', 'POST', { clientId: 'browser-two', page: '/' });
    assert.equal(otherTab.body.clientId, 'browser-one');
    const saving = mutate('/agent/tools', 'POST', { name: 'save_page', arguments: {} });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    const [action] = bridge.snapshot().actions;
    assert.equal(action.clientId, 'browser-one');
    assert.equal((await mutate(`/agent/actions/${action.id}`, 'POST', {
      clientId: 'browser-two', result: { saved: true },
    })).status, 404);
    assert.equal((await mutate(`/agent/actions/${action.id}`, 'POST', {
      clientId: 'browser-one', result: { saved: true },
    })).status, 200);
    assert.deepEqual((await saving).body, { saved: true });
  });

  it('reads and saves only local authored content, preserving a real revision', async () => {
    await start();
    await session();
    const { body } = await read();
    assert.equal(body.html, original);
    const updated = original.replace('Welcome', 'Updated');
    const response = await save(updated, body.revision);
    assert.equal(response.status, 200);
    assert.equal(await fs.readFile(path.join(root, 'content/index.html'), 'utf8'), updated);
    assert.notEqual((await response.json()).revision, body.revision);
    assert.deepEqual(await fs.readdir(path.join(root, 'content')), ['index.html']);
  });

  it('offers installed block examples and sanitizes assistant drafts without saving or accepting missing blocks', async () => {
    await fs.mkdir(path.join(root, 'blocks/hero/_studio'), { recursive: true });
    await fs.writeFile(path.join(root, 'blocks/hero/hero.js'), 'export default function decorate() {}');
    await start();
    await session();
    const listing = await mutate('/agent/tools', 'POST', { name: 'list_blocks', arguments: {} });
    assert.equal(listing.status, 200);
    assert.equal(listing.body.blocks[0].name, 'hero');
    assert.match(listing.body.blocks[0].html, /Hero/);
    const normalized = await mutate('/agent/page-content', 'POST', {
      html: '<main><div><h1 onclick="bad()">PDF title</h1><script>bad()</script><div class="hero"><div><div><a href="javascript:bad()">Hello</a></div></div></div></div></main>',
    });
    assert.equal(normalized.status, 200);
    assert.deepEqual(normalized.body.blocks, ['hero']);
    assert.match(normalized.body.html, /PDF title/);
    assert.doesNotMatch(normalized.body.html, /onclick|script|javascript:/);
    assert.equal((await read()).body.html, original);
    assert.equal((await mutate('/agent/page-content', 'POST', {
      html: '<main><div><div class="not-installed"><div><div>Missing</div></div></div></div></main>',
    })).status, 400);
    assert.equal((await mutate('/agent/page-content', 'POST', { html: '<main><h1>No sections</h1></main>' })).status, 400);
    assert.equal((await mutate('/agent/documents/pdf', 'POST', { path: '/private.pdf' })).status, 400);
    assert.equal((await fetch(`${base}/agent/documents/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/private.pdf', confirm: true }),
    })).status, 401);
    assert.equal((await mutate('/agent/tools', 'POST', {
      name: 'set_page_content', arguments: { html: 'a'.repeat(100001) },
    })).status, 400);
    assert.equal((await mutate('/agent/tools', 'POST', {
      name: 'read_local_pdf', arguments: { path: 'a'.repeat(4097) },
    })).status, 400);
  });

  it('allows heading edits while preserving standard EDS page and section metadata in either block form', async () => {
    await start();
    await session();
    const metadata = [
      '<div class="metadata"><div><div>Title</div><div>Original page title</div></div></div><div class="section-metadata"><div><div>Style</div><div>highlight</div></div></div>',
      '<table><tr><th>Metadata</th></tr><tr><td>Title</td><td>Original page title</td></tr></table><table><tr><th>Section Metadata</th></tr><tr><td>Style</td><td>highlight</td></tr></table>',
    ];
    for (const blocks of metadata) {
      const before = `<main><div><h1>Original heading</h1><p>Keep this content.</p>${blocks}</div></main>`;
      // eslint-disable-next-line no-await-in-loop
      await fs.writeFile(path.join(root, 'content/index.html'), before);
      // eslint-disable-next-line no-await-in-loop
      const baseline = await mutate('/agent/page-content', 'POST', { html: before });
      assert.equal(baseline.status, 200);
      // eslint-disable-next-line no-await-in-loop
      const result = await mutate('/agent/page-content', 'POST', {
        html: before.replace('Original heading', 'Improved heading'),
      });
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.blocks, ['metadata', 'section-metadata']);
      assert.match(result.body.html, /Improved heading/);
      assert.equal(result.body.html, baseline.body.html.replace('Original heading', 'Improved heading'));
      assert.match(result.body.html, /Original page title/);
      assert.match(result.body.html, /highlight/);
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await read()).body.html, before);
    }
    const missing = await mutate('/agent/page-content', 'POST', {
      html: '<main><div><div class="metadata"><div><div>Title</div><div>Keep</div></div></div><div class="not-installed"><div><div>Missing</div></div></div></div></main>',
    });
    assert.equal(missing.status, 400);
    assert.match(missing.body.message, /Unknown project blocks: not-installed\./);
  });

  it('rejects missing tokens, cross-origin callers and rebinding Host headers', async () => {
    await start();
    await session();
    const { body } = await read();
    assert.equal((await save(original, body.revision, { 'x-aem-studio-token': '' })).status, 401);
    assert.equal((await save(original, body.revision, { Origin: 'https://example.com' })).status, 403);
    const rebindingStatus = await new Promise((resolve, reject) => {
      http.get(`${base}/session`, { headers: { Host: `evil.example:${server.port}` } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    assert.equal(rebindingStatus, 403);
    assert.equal((await fetch(`${base}/session`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal(await fs.readFile(path.join(root, 'content/index.html'), 'utf8'), original);
  });

  it('rate limits requests before checking local origin authorization', async () => {
    await start();
    const authorize = sinon.spy(ContentStudio.prototype, 'authorize');
    for (let request = 0; request < 600; request += 1) {
      // eslint-disable-next-line no-await-in-loop
      const response = await fetch(`${base}/session`, { headers: { Origin: 'https://example.com' } });
      assert.equal(response.status, 403);
      // eslint-disable-next-line no-await-in-loop
      await response.text();
    }
    const blocked = await fetch(`${base}/session`);
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get('retry-after'));
    assert.equal(authorize.callCount, 600);
  });

  it('rejects an atomic replacement with unchanged text during a save', async () => {
    await start();
    await session();
    const { body } = await read();
    const file = path.join(root, 'content/index.html');
    const replacement = path.join(root, 'replacement.html');
    await fs.writeFile(replacement, original);
    const originalOpen = fs.open.bind(fs);
    let replaced = false;
    sinon.stub(fs, 'open').callsFake(async (...args) => {
      const handle = await originalOpen(...args);
      if (args[0] === file && !replaced) {
        const close = handle.close.bind(handle);
        sinon.stub(handle, 'close').callsFake(async () => {
          await close();
          await fs.rename(replacement, file);
          replaced = true;
        });
      }
      return handle;
    });
    const response = await save('Must not replace the external version', body.revision);
    assert.equal(response.status, 409);
    assert.equal(await fs.readFile(file, 'utf8'), original);
    assert.equal(replaced, true);
  });

  it('refuses stale and concurrent saves instead of overwriting newer edits', async () => {
    await start();
    await session();
    const { body } = await read();
    await fs.writeFile(path.join(root, 'content/index.html'), 'IDE edit');
    assert.equal((await save(original, body.revision)).status, 409);
    assert.equal(await fs.readFile(path.join(root, 'content/index.html'), 'utf8'), 'IDE edit');
    const latest = await read();
    const responses = await Promise.all([
      save('First edit', latest.body.revision),
      save('Second edit', latest.body.revision),
    ]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  });

  it('rejects invalid paths, missing pages and symlinks without creating files', async () => {
    await start();
    for (const pagePath of ['/../head', '/.git/config', '/%2e%2e/head', '/a\\b', '//example.com', '/index.html']) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await read(pagePath)).response.status, 400);
    }
    assert.equal((await read('/missing')).response.status, 404);
    await fs.writeFile(path.join(root, 'secret.html'), 'outside content');
    await fs.symlink(path.join(root, 'secret.html'), path.join(root, 'content/link.html'));
    assert.equal((await read('/link')).response.status, 403);
    await fs.symlink(root, path.join(root, 'content/outside'));
    assert.equal((await read('/outside/secret')).response.status, 403);
    await fs.rename(path.join(root, 'content'), path.join(root, 'authored'));
    await fs.symlink(path.join(root, 'authored'), path.join(root, 'content'));
    assert.equal((await read('/')).response.status, 403);
  });

  it('validates save bodies and limits their size', async () => {
    await start();
    await session();
    const { body } = await read();
    assert.equal((await save('', body.revision)).status, 400);
    assert.equal((await save(original, null)).status, 400);
    assert.equal((await save(original, body.revision, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await save('x'.repeat(2 * 1024 * 1024), body.revision)).status, 413);
  });

  it('maps directory pages and nested paths to the same content lookup as the server', async () => {
    await start();
    await fs.mkdir(path.join(root, 'content/products'));
    await fs.writeFile(path.join(root, 'content/products/index.html'), 'Directory page');
    assert.equal((await read('/products/')).body.html, 'Directory page');
    assert.equal((await read('/products/index')).body.html, 'Directory page');
  });

  it('refuses enabling Studio on a non-loopback listener', async () => {
    const project = { directory: root };
    await assert.rejects(new HelixServer(project).withAddr('*').withStudio(true).setupApp(), /loopback/);
    const studio = new ContentStudio(project, { port: 3000, scheme: 'http' });
    assert.throws(() => studio.authorize({
      protocol: 'http', headers: {}, get: () => 'example.com:3000',
    }), /local requests/);
  });

  it('accepts loopback hosts when the browser omits the default HTTP port', () => {
    const studio = new ContentStudio({ directory: root }, { port: 80, scheme: 'http' });
    assert.doesNotThrow(() => studio.authorize({
      protocol: 'http', headers: { origin: 'http://localhost' }, get: () => 'localhost',
    }));
    assert.throws(() => studio.authorize({
      protocol: 'http', headers: {}, get: () => '[',
    }), /local requests/);
  });

  it('creates nested pages, copies authored HTML and lists local page titles', async () => {
    await start();
    await session();
    assert.equal((await mutate('/pages', 'POST', { path: '/products/new-page' })).status, 201);
    assert.match((await read('/products/new-page')).body.html, /<h1>New Page<\/h1>/);
    assert.equal((await mutate('/pages', 'POST', { path: '/copy', from: '/' })).status, 201);
    assert.equal((await read('/copy')).body.html, original);
    await fs.writeFile(path.join(root, 'content/nav.html'), '<div><p>Navigation</p></div>');
    const { pages } = await (await fetch(`${base}/pages`)).json();
    assert.deepEqual(pages.find((page) => page.path === '/'), {
      path: '/', title: 'Hello', fragment: false, blocks: ['hero'],
    });
    assert.equal(pages.find((page) => page.path === '/nav').fragment, true);
    assert.equal(pages.find((page) => page.path === '/products/new-page').title, 'New Page');
  });

  it('never overwrites pages on creation and refuses invalid or linked destinations', async () => {
    await start();
    await session();
    assert.equal((await mutate('/pages', 'POST', { path: '/' })).status, 409);
    assert.equal((await mutate('/pages', 'POST', {})).status, 400);
    assert.equal((await mutate('/pages', 'POST', { path: '/other.html' })).status, 400);
    assert.equal((await mutate('/pages', 'POST', { path: '/../outside' })).status, 400);
    await fs.symlink(root, path.join(root, 'content/linked'));
    assert.equal((await mutate('/pages', 'POST', { path: '/linked/outside' })).status, 403);
    assert.equal(await fs.readFile(path.join(root, 'content/index.html'), 'utf8'), original);
  });

  it('deletes only the matching revision and allows recreating a deleted page', async () => {
    await start();
    await session();
    const { body } = await read();
    assert.equal((await mutate('/page?path=/', 'DELETE', {})).status, 400);
    assert.equal((await mutate('/page?path=/', 'DELETE', { revision: 'stale' })).status, 409);
    assert.equal((await mutate('/page?path=/', 'DELETE', { revision: body.revision })).status, 200);
    assert.equal((await read()).response.status, 404);
    assert.equal((await mutate('/pages', 'POST', { path: '/' })).status, 201);
  });

  it('forwards explicit library sources without weakening mutation authentication', async () => {
    const install = sinon.stub(StudioBlocks.prototype, 'install').resolves({ name: 'accordion', origin: 'blocks-ui' });
    const sample = sinon.stub(StudioBlocks.prototype, 'sample').resolves({ html: '<div class="accordion"></div>' });
    await start();
    const unauthenticated = await fetch(`${base}/blocks/accordion/install`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"source":"blocks-ui"}',
    });
    assert.equal(unauthenticated.status, 401);
    assert.equal(install.called, false);
    await session();
    assert.equal((await mutate('/blocks/accordion/install', 'POST', { source: 'blocks-ui' })).status, 200);
    assert.deepEqual(install.firstCall.args, ['accordion', 'blocks-ui']);
    assert.equal((await mutate('/blocks/accordion/install', 'POST', {})).status, 200);
    assert.deepEqual(install.secondCall.args, ['accordion', 'collection']);
    assert.equal((await mutate('/blocks/accordion/sample', 'POST', { source: 'blocks-ui', page: '/' })).status, 200);
    assert.deepEqual(sample.firstCall.args.slice(0, 2), ['accordion', 'blocks-ui']);
  });

  it('exposes custom block creation, local-only discovery and guarded removal', async () => {
    await start();
    await session();
    assert.equal((await mutate('/blocks', 'POST', { name: 'promo' })).status, 201);
    const result = await (await fetch(`${base}/blocks?source=project`)).json();
    assert.deepEqual(result.blocks.map(({ name }) => name), ['promo']);
    const sample = await (await fetch(`${base}/blocks/promo/sample`)).json();
    assert.match(sample.html, /class="promo"/);
    const { body } = await read();
    await save('<main><div><div class="promo"><div><div>Hello</div></div></div></div></main>', body.revision);
    assert.equal((await mutate('/blocks/promo', 'DELETE', {})).status, 409);
    const latest = await read();
    await save(original, latest.body.revision);
    assert.equal((await mutate('/blocks/promo', 'DELETE', {})).status, 200);
    assert.equal((await fetch(`${base}/blocks/promo/sample`)).status, 404);
    assert.equal((await fetch(`${base}/blocks?source=invalid`)).status, 400);
  });

  it('marks project blocks with authored content for live previews', async () => {
    const write = async (file, text) => {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), text);
    };
    await write('blocks/drawn/drawn.js', 'export default function decorate() {}\n');
    await write('blocks/drawn/_studio/sample.html', '<div class="drawn"><div><div>Hi</div></div></div>');
    await write('blocks/used/used.js', 'export default function decorate() {}\n');
    await write('blocks/bare/bare.js', 'export default function decorate() {}\n');
    await write('blocks/footer/footer.js', 'export default function decorate() {}\n');
    await fs.writeFile(path.join(root, 'content/index.html'), '<main><div><div class="used"><div><div>On a page</div></div></div><div class="footer"><div><div>x</div></div></div></div></main>');
    await start();
    const { blocks } = await (await fetch(`${base}/blocks?source=project`)).json();
    const live = Object.fromEntries(blocks.map(({ name, livePreview }) => [name, livePreview]));
    assert.deepEqual(live, {
      bare: false, drawn: true, footer: false, used: true,
    });
  });

  it('builds drawn blocks as drafts that join the catalog only after acceptance', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]).toString('base64');
    let building = null;
    const send = sinon.stub(StudioAgentBridge.prototype, 'send').callsFake((text, context, options) => {
      building = options.draft;
      return { state: 'working', events: [], permissions: [] };
    });
    sinon.stub(StudioAgentBridge.prototype, 'snapshot').callsFake(() => ({ draft: building }));
    await start();
    await session();
    const unauthenticated = await fetch(`${base}/agent/draw`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'promo', image: png }),
    });
    assert.equal(unauthenticated.status, 401);
    assert.equal((await mutate('/agent/draw', 'POST', { name: 'Promo Banner', image: png })).status, 400);
    assert.equal((await mutate('/agent/draw', 'POST', { name: 'header', image: png })).status, 400);
    assert.equal((await mutate('/agent/draw', 'POST', { name: 'promo', image: 'R0lGODlhAQABAAAAACw=' })).status, 400);
    assert.equal((await mutate('/agent/draw', 'POST', { name: 'promo', image: `${png}<script>` })).status, 400);
    assert.equal((await mutate('/agent/draw', 'POST', { name: 'promo', image: png, notes: 'x'.repeat(2001) })).status, 400);
    await fs.mkdir(path.join(root, 'blocks/hero'), { recursive: true });
    assert.equal((await mutate('/agent/draw', 'POST', { name: 'hero', image: png })).status, 409);
    assert.equal(send.callCount, 0);

    assert.equal((await mutate('/agent/draw', 'POST', {
      name: 'promo', image: png, notes: 'Three cards per row', page: '/',
    })).status, 200);
    const [text, context, options] = send.firstCall.args;
    assert.equal(text, 'Build the "promo" block from my sketch.\n\nNotes: Three cards per row');
    assert.match(context, /blocks\/promo\/promo\.js/);
    assert.match(context, /blocks\/promo\/_studio\/sample\.html/);
    assert.match(context, /do not run shell commands/);
    assert.equal(options.image, png);
    assert.deepEqual(options.approve, { kinds: ['edit', 'read', 'search', 'think'], directory: 'blocks/promo' });
    assert.match(context, /Keep the styling simple and close to the sketch/);
    assert.doesNotMatch(context, /wireframe/);
    assert.equal((await mutate('/agent/draw', 'POST', { name: 'themed', image: png, theme: 'yes' })).status, 400);
    assert.equal((await mutate('/agent/draft/promo/accept', 'POST', {})).status, 409);

    // The agent writes the block and an authored sample while the draft is pending.
    building = null;
    await fs.mkdir(path.join(root, 'blocks/promo/_studio'), { recursive: true });
    await fs.writeFile(path.join(root, 'blocks/promo/promo.js'), 'export default function decorate() {}\n');
    await fs.writeFile(path.join(root, 'blocks/promo/promo.css'), '.promo { display: grid; }\n');
    await fs.writeFile(path.join(root, 'blocks/promo/_studio/sample.html'), '<div class="promo wide Bad" id="x" onclick="steal()"><div><div><h2>Launch faster</h2>'
      + '<img src="javascript:alert(1)"><a href="#">Start</a></div></div></div>');
    const listed = await (await fetch(`${base}/blocks?source=project`)).json();
    assert.deepEqual(listed.blocks.map(({ name }) => name), []);
    const playground = await (await fetch(`${base}/developer/playground?name=promo&requestId=r1`)).text();
    assert.match(playground, /<div class="promo wide"><div><div><h2>Launch faster<\/h2>/);
    assert.doesNotMatch(playground, /onclick|javascript:|id="x"/);
    assert.equal((await mutate('/agent/draft/promo/maybe', 'POST', {})).status, 400);
    assert.equal((await mutate('/agent/draft/other/accept', 'POST', {})).status, 404);
    assert.equal((await mutate('/agent/draft/promo/accept', 'POST', {})).status, 200);
    const accepted = await (await fetch(`${base}/blocks?source=project`)).json();
    assert.deepEqual(accepted.blocks.map(({ name }) => name), ['promo']);
    const sample = await (await fetch(`${base}/blocks/promo/sample`)).json();
    assert.equal(sample.from, 'sample');
    assert.match(sample.html, /Launch faster/);
    assert.equal((await mutate('/agent/draft/promo/discard', 'POST', {})).status, 404);

    // With the theme option, the site's tokens and button styles guide the styling.
    await fs.mkdir(path.join(root, 'styles'), { recursive: true });
    await fs.writeFile(path.join(root, 'styles/styles.css'), `:root {
  /* colors */
  --link-color: #3b63fb;
  --body-font-family: roboto, sans-serif;
  --evil: x; } body { color: red
}
@media (width >= 900px) { :root { --link-color: #000; } }
a.button:any-link { border-radius: 2.4em; background-color: var(--link-color); }
`);
    assert.equal((await mutate('/agent/draw', 'POST', {
      name: 'themed', image: png, theme: true,
    })).status, 200);
    const [themedText, themedContext] = send.lastCall.args;
    assert.match(themedText, /Style: match the colors and theme of this site\./);
    assert.match(themedContext, /wireframe for layout only/);
    assert.match(themedContext, /--link-color: #3b63fb; --body-font-family: roboto, sans-serif; --evil: x\./);
    assert.doesNotMatch(themedContext, /--link-color: #000/);
    assert.match(themedContext, /a\.button:any-link \{ border-radius: 2\.4em; background-color: var\(--link-color\); \}/);
    assert.match(themedContext, /var\(--token\) custom properties inside \.themed rules/);
    building = null;
    assert.equal((await mutate('/agent/draft/themed/discard', 'POST', {})).status, 200);

    // Discarding deletes the draft folder, even when the agent never wrote the block script.
    assert.equal((await mutate('/agent/draw', 'POST', { name: 'teaser', image: png })).status, 200);
    building = null;
    await fs.mkdir(path.join(root, 'blocks/teaser'), { recursive: true });
    await fs.writeFile(path.join(root, 'blocks/teaser/teaser.css'), '.teaser {}\n');
    assert.equal((await mutate('/agent/draft/teaser/accept', 'POST', {})).status, 409);
    assert.equal((await mutate('/agent/draft/teaser/discard', 'POST', {})).status, 200);
    await assert.rejects(fs.stat(path.join(root, 'blocks/teaser')), { code: 'ENOENT' });
    assert.ok(await fs.stat(path.join(root, 'blocks/promo/promo.js')));
  });

  it('modifies a drawn block in a new version and keeps only the accepted one', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]).toString('base64');
    let building = null;
    let state = 'ready';
    const send = sinon.stub(StudioAgentBridge.prototype, 'send').callsFake((text, context, options) => {
      building = options.draft;
      return { state: 'working', events: [], permissions: [] };
    });
    sinon.stub(StudioAgentBridge.prototype, 'snapshot').callsFake(() => ({ draft: building, state }));
    await start();
    await session();
    assert.equal((await mutate('/agent/draw', 'POST', { name: 'promo', image: png })).status, 200);
    building = null;
    await fs.mkdir(path.join(root, 'blocks/promo/_studio'), { recursive: true });
    await fs.writeFile(path.join(root, 'blocks/promo/promo.js'), 'export default function decorate() {}\n');
    await fs.writeFile(path.join(root, 'blocks/promo/promo.css'), '.promo { display: grid; }\n');
    await fs.writeFile(path.join(root, 'blocks/promo/_studio/sample.html'), '<div class="promo"><div><div><h2>Launch</h2></div></div></div>');

    assert.equal((await mutate('/agent/draft/promo/modify', 'POST', { notes: '' })).status, 400);
    assert.equal((await mutate('/agent/draft/other/modify', 'POST', { notes: 'Bigger' })).status, 404);
    state = 'working';
    assert.equal((await mutate('/agent/draft/promo/modify', 'POST', { notes: 'Bigger title' })).status, 409);
    state = 'ready';
    const modified = await mutate('/agent/draft/promo/modify', 'POST', { notes: 'Bigger title', from: 'promo' });
    assert.equal(modified.status, 200);
    assert.equal(modified.body.version, 'promo-v2');
    const [text, context, options] = send.lastCall.args;
    assert.equal(text, 'Modify the "promo" block: Bigger title');
    assert.match(context, /blocks\/promo-v2\/ is an exact copy of blocks\/promo\//);
    assert.deepEqual(options, {
      draft: 'promo', approve: { kinds: ['edit', 'read', 'search', 'think'], directory: 'blocks/promo-v2' },
    });
    assert.equal((await mutate('/agent/draft/promo/accept', 'POST', { version: 'promo-v2' })).status, 409);
    building = null;
    await fs.writeFile(path.join(root, 'blocks/promo-v2/promo-v2.css'), '.promo-v2 { display: flex; }\n');

    const described = await (await fetch(`${base}/agent/draft/promo`)).json();
    const pending = await (await fetch(`${base}/agent/drafts`)).json();
    assert.deepEqual(pending.drafts.map(({ name }) => name), ['promo']);
    assert.deepEqual(described.versions.map(({ name, label }) => [name, label]), [['promo', 'Original'], ['promo-v2', 'Version 2']]);
    const hidden = await (await fetch(`${base}/blocks?source=project`)).json();
    assert.deepEqual(hidden.blocks.map(({ name }) => name), []);

    assert.equal((await mutate('/agent/draft/promo/accept', 'POST', { version: 'other' })).status, 400);
    assert.equal((await mutate('/agent/draft/promo/accept', 'POST', { version: 'promo-v2' })).status, 200);
    assert.equal(await fs.readFile(path.join(root, 'blocks/promo/promo.css'), 'utf8'), '.promo { display: flex; }\n');
    await assert.rejects(fs.stat(path.join(root, 'blocks/promo-v2')), { code: 'ENOENT' });
    const listed = await (await fetch(`${base}/blocks?source=project`)).json();
    assert.deepEqual(listed.blocks.map(({ name }) => name), ['promo']);
  });
});
