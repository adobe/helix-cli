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
import fs from 'fs-extra';
import { execFile } from 'child_process';
import { promisify } from 'util';
import sinon from 'sinon';
import crypto from 'crypto';
import http from 'http';
import { once } from 'events';
import StudioChanges from '../src/server/StudioChanges.js';
import { DaClient } from '../src/content/da-api.js';
import { createTestRoot } from './utils.js';

const execute = promisify(execFile);

describe('Studio saved changes and publishing', function tests() {
  this.timeout(30000);
  let root;
  let project;
  let content;
  let changes;
  let savedAdmin;
  let savedApiToken;

  async function command(directory, ...args) {
    const { stdout } = await execute('git', args, {
      cwd: directory,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Studio test',
        GIT_AUTHOR_EMAIL: 'studio@example.com',
        GIT_COMMITTER_NAME: 'Studio test',
        GIT_COMMITTER_EMAIL: 'studio@example.com',
      },
    });
    return stdout.trim();
  }

  async function commit(directory, message = 'Test baseline') {
    await command(directory, 'add', '.');
    await command(directory, 'commit', '-m', message);
    return command(directory, 'rev-parse', 'HEAD');
  }

  async function connectContent() {
    await fs.outputFile(path.join(content, 'index.html'), '<main>Original</main>');
    await fs.outputFile(path.join(content, '.gitignore'), '.da-config.json\n');
    await command(content, 'init', '-b', 'main');
    const baseline = await commit(content, 'clone: org/site');
    await command(content, 'update-ref', 'refs/da/synced', baseline);
    await fs.writeJson(path.join(content, '.da-config.json'), { org: 'org', site: 'site' });
    await fs.outputJson(path.join(project, '.hlx/.da-token.json'), {
      access_token: 'test-token', expires_at: Date.now() + 3600000,
    });
    return baseline;
  }

  beforeEach(async () => {
    savedAdmin = process.env.AEM_DA_ADMIN;
    savedApiToken = process.env.AEM_DA_TOKEN;
    delete process.env.AEM_DA_ADMIN;
    delete process.env.AEM_DA_TOKEN;
    root = await createTestRoot();
    project = path.join(root, 'project');
    content = path.join(project, 'content');
    await fs.ensureDir(project);
    await command(project, 'init', '-b', 'main');
    await fs.outputFile(path.join(project, '.gitignore'), 'content/\n.hlx/\n');
    await fs.outputFile(path.join(project, 'scripts/app.js'), 'export default 1;\n');
    await commit(project);
    await command(root, 'init', '--bare', 'remote.git');
    await command(project, 'remote', 'add', 'origin', path.join(root, 'remote.git'));
    await command(project, 'push', '-u', 'origin', 'main');
    changes = new StudioChanges({ directory: project, log: { info() {} } }, {
      async files() { return [{ file: path.join(content, 'index.html') }]; },
    });
  });

  afterEach(async () => {
    sinon.restore();
    if (savedAdmin === undefined) {
      delete process.env.AEM_DA_ADMIN;
    } else {
      process.env.AEM_DA_ADMIN = savedAdmin;
    }
    if (savedApiToken === undefined) {
      delete process.env.AEM_DA_TOKEN;
    } else {
      process.env.AEM_DA_TOKEN = savedApiToken;
    }
    await fs.remove(root);
  });

  it('separates saved code from content and credentials, and reviews only listed files', async () => {
    await fs.outputFile(path.join(project, 'scripts/app.js'), 'export default 2;\n');
    await fs.outputFile(path.join(project, '.env.local'), 'never-display');
    await fs.outputFile(path.join(content, 'index.html'), '<main>Local content</main>');
    const state = await changes.status();
    assert.deepEqual(state.code.files.map((file) => file.path), ['scripts/app.js']);
    assert.equal(state.content.canPublish, false);
    assert.equal(state.content.files[0].status, 'local');
    const diff = await changes.diff('code', 'scripts/app.js');
    assert.equal(diff.before, 'export default 1;\n');
    assert.equal(diff.after, 'export default 2;\n');
    const localContent = await changes.diff('content', 'index.html');
    assert.equal(localContent.beforeState, 'unreviewed');
    assert.equal(localContent.afterState, 'present');
    await assert.rejects(changes.diff('code', '.env.local'), { status: 404 });
    await assert.rejects(changes.diff('code', '../other'), { status: 404 });
    await assert.rejects(changes.publish('other', {}), { status: 400 });
  });

  it('rejects stale reviews and publishes exactly reviewed code to a local bare remote', async () => {
    const file = path.join(project, 'scripts/app.js');
    await fs.writeFile(file, 'export default 2;\n');
    const stale = await changes.code();
    await fs.writeFile(file, 'export default 3;\n');
    await assert.rejects(changes.publish('code', { revision: stale.revision, message: 'Update' }), { status: 409 });
    const reviewed = await changes.code();
    await changes.publish('code', { revision: reviewed.revision, message: 'Update code' });
    assert.equal(await command(root, `--git-dir=${path.join(root, 'remote.git')}`, 'show', 'main:scripts/app.js'), 'export default 3;');
    assert.equal((await changes.code()).canPublish, false);
  });

  it('retains the local code commit when the remote rejects the push', async () => {
    await fs.writeFile(path.join(project, 'scripts/app.js'), 'export default 2;\n');
    await fs.outputFile(path.join(root, 'remote.git/hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const state = await changes.code();
    await assert.rejects(changes.publish('code', { revision: state.revision, message: 'Retain me' }), { status: 502 });
    assert.equal(await command(project, 'log', '-1', '--format=%s'), 'Retain me');
    const retained = await changes.code();
    assert.equal(retained.ahead, 1);
    assert.deepEqual(retained.files, []);
    assert.deepEqual(retained.pendingFiles, [{ path: 'scripts/app.js', status: 'modified' }]);
    const diff = await changes.diff('code', 'scripts/app.js');
    assert.equal(diff.baseline, 'Tracked remote branch');
    assert.equal(diff.before, 'export default 1;\n');
    assert.equal(diff.after, 'export default 2;\n');
    assert.equal(changes.publishing, false);
    await fs.remove(path.join(root, 'remote.git/hooks/pre-receive'));
    await changes.publish('code', { revision: retained.revision });
    assert.equal(await command(project, 'rev-parse', 'HEAD'), retained.head);
    assert.deepEqual((await changes.code()).pendingFiles, []);
  });

  it('reviews committed additions and deletions alongside newer saved edits', async () => {
    await fs.remove(path.join(project, 'scripts/app.js'));
    await fs.outputFile(path.join(project, 'scripts/new.js'), 'committed\n');
    await commit(project, 'Pending code');
    await fs.writeFile(path.join(project, 'scripts/new.js'), 'newer edit\n');
    const state = await changes.code();
    assert.deepEqual(state.pendingFiles, [
      { path: 'scripts/app.js', status: 'deleted' },
      { path: 'scripts/new.js', status: 'added' },
    ]);
    assert.equal(state.files.length, 1);
    const added = await changes.diff('code', 'scripts/new.js');
    assert.equal(added.before, '');
    assert.equal(added.after, 'newer edit\n');
    const deleted = await changes.diff('code', 'scripts/app.js');
    assert.equal(deleted.before, 'export default 1;\n');
    assert.equal(deleted.after, '');
  });

  it('passes the reviewed push destination and current Studio authentication only to the push', async () => {
    await fs.writeFile(path.join(project, 'scripts/app.js'), 'committed\n');
    await commit(project);
    const state = await changes.code();
    const environment = { STUDIO_TEST_AUTH: 'selected-account' };
    const auth = sinon.stub(changes.github, 'gitEnvironment').resolves(environment);
    const commands = sinon.spy(changes, 'command');
    await changes.publish('code', { revision: state.revision });
    assert.equal(auth.firstCall.args[0], state.destination);
    const push = commands.getCalls().find((call) => call.args[1][0] === 'push');
    assert.equal(push.args[3], environment);
    assert.ok(commands.getCalls().filter((call) => call.args[1][0] !== 'push')
      .every((call) => call.args[3] === undefined));
  });

  it('sets the upstream after publishing a new feature branch', async () => {
    await command(project, 'switch', '-c', 'studio-proof');
    const untracked = await changes.code();
    assert.ok(untracked.pendingFiles.some((file) => file.path === 'scripts/app.js'));
    const diff = await changes.diff('code', 'scripts/app.js');
    assert.equal(diff.baseline, 'No tracked remote branch');
    assert.equal(diff.before, '');
    assert.equal(diff.after, 'export default 1;\n');
    await fs.writeFile(path.join(project, 'scripts/app.js'), 'export default 2;\n');
    const state = await changes.code();
    await changes.publish('code', { revision: state.revision, message: 'Feature proof' });
    assert.equal(await command(project, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/studio-proof');
    assert.equal((await changes.code()).canPublish, false);
  });

  it('blocks separately staged edits and secrets even if removed by a later ahead commit', async () => {
    await fs.writeFile(path.join(project, 'scripts/app.js'), 'staged');
    await command(project, 'add', 'scripts/app.js');
    await fs.writeFile(path.join(project, 'scripts/app.js'), 'unstaged');
    assert.match((await changes.code()).reason, /separately staged/);
    await commit(project);
    await fs.writeFile(path.join(project, '.env'), 'fake-test-value');
    await commit(project);
    await fs.remove(path.join(project, '.env'));
    await commit(project);
    assert.match((await changes.code()).reason, /credential files/);
  });

  it('rejects symbolic links and enclosing repositories', async () => {
    await fs.symlink(path.join(project, 'scripts/app.js'), path.join(project, 'link.js'));
    await assert.rejects(changes.code(), { status: 409 });
    await fs.remove(path.join(project, 'link.js'));
    const nested = new StudioChanges({ directory: path.join(project, 'scripts') });
    assert.equal((await nested.code()).canPublish, false);
  });

  it('does not trust an arbitrary content HEAD or symlinked configuration as a sync baseline', async () => {
    await connectContent();
    await command(content, 'update-ref', '-d', 'refs/da/synced');
    await command(content, 'commit', '--amend', '-m', 'Not a verified clone');
    await assert.rejects(changes.content(), { status: 409 });
    await fs.move(path.join(content, '.da-config.json'), path.join(root, 'config.json'));
    await fs.symlink(path.join(root, 'config.json'), path.join(content, '.da-config.json'));
    assert.equal((await changes.content()).canPublish, false);
  });

  it('uploads modified, added and deleted documents and advances the full sync only after success', async () => {
    await connectContent();
    await fs.writeFile(path.join(content, 'index.html'), '<main>Changed</main>');
    await fs.writeFile(path.join(content, 'new.html'), '<main>New</main>');
    const get = sinon.stub(DaClient.prototype, 'getSource').callsFake(async (org, site, file) => (
      file === '/index.html' ? new Response('<main>Original</main>') : null
    ));
    const put = sinon.stub(DaClient.prototype, 'putSource').resolves({});
    const remove = sinon.stub(DaClient.prototype, 'deleteSource').resolves(true);
    const state = await changes.content();
    await changes.publish('content', { revision: state.revision });
    assert.equal(get.callCount, 2);
    assert.equal(put.callCount, 2);
    assert.equal(put.firstCall.args[3].toString(), '<main>Changed</main>');
    assert.equal((await changes.content()).files.length, 0);
    await fs.remove(path.join(content, 'index.html'));
    get.callsFake(async () => new Response('<main>Changed</main>'));
    await changes.publish('content', { revision: (await changes.content()).revision });
    assert.equal(remove.firstCall.args[2], '/index.html');
    assert.equal((await changes.content()).files.length, 0);
  });

  it('uploads already committed additions without attempting an empty commit', async () => {
    await connectContent();
    await fs.writeFile(path.join(content, 'new.html'), '<main>New</main>');
    const head = await commit(content, 'An already committed addition');
    sinon.stub(DaClient.prototype, 'getSource').resolves(null);
    const put = sinon.stub(DaClient.prototype, 'putSource').resolves({});
    await changes.publish('content', { revision: (await changes.content()).revision });
    assert.equal(put.callCount, 1);
    assert.equal(await command(content, 'rev-parse', 'HEAD'), head);
  });

  it('preflights all remote conflicts before uploading any file', async () => {
    const baseline = await connectContent();
    await fs.writeFile(path.join(content, 'aaa.html'), '<main>New</main>');
    await fs.writeFile(path.join(content, 'index.html'), '<main>Changed locally</main>');
    sinon.stub(DaClient.prototype, 'getSource').callsFake(async (org, site, file) => (
      file === '/index.html' ? new Response('<main>Remote edit</main>') : null
    ));
    const put = sinon.stub(DaClient.prototype, 'putSource').resolves({});
    await assert.rejects(changes.publish('content', { revision: (await changes.content()).revision }), { status: 409 });
    assert.equal(put.called, false);
    assert.equal(await command(content, 'rev-parse', 'refs/da/synced'), baseline);
  });

  it('retries partial uploads without re-uploading completed files or advancing the baseline early', async () => {
    const baseline = await connectContent();
    await fs.writeFile(path.join(content, 'a.html'), 'A');
    await fs.writeFile(path.join(content, 'b.html'), 'B');
    const remote = new Map();
    sinon.stub(DaClient.prototype, 'getSource').callsFake(async (org, site, file) => (
      remote.has(file) ? new Response(remote.get(file)) : null
    ));
    let first = true;
    const put = sinon.stub(DaClient.prototype, 'putSource').callsFake(async (org, site, file, buffer) => {
      if (file === '/b.html' && first) {
        first = false;
        throw Error('Temporary outage');
      }
      remote.set(file, buffer.toString());
    });
    await assert.rejects(changes.publish('content', { revision: (await changes.content()).revision }), { status: 502 });
    assert.equal(await command(content, 'rev-parse', 'refs/da/synced'), baseline);
    await changes.publish('content', { revision: (await changes.content()).revision });
    assert.equal(put.callCount, 3);
    assert.equal((await changes.content()).files.length, 0);
  });

  it('blocks cross-backend copies and concurrent publishes without issuing a DA write', async () => {
    await connectContent();
    await fs.writeFile(path.join(content, 'new.html'), 'New');
    await fs.writeJson(path.join(content, '.da-config.json'), {
      org: 'org', site: 'site', daAdmin: 'https://other.example.com',
    });
    const state = await changes.content();
    assert.equal(state.canPublish, false);
    assert.match(state.reason, /cross-backend/);
    await assert.rejects(changes.publish('content', { revision: state.revision }), { status: 409 });
    changes.publishing = true;
    await assert.rejects(changes.publish('code', {}), { status: 409 });
  });

  it('signs out without publishing and revokes DA reviews while respecting the publishing lock', async () => {
    const signOut = sinon.stub(changes.auth, 'signOut').resolves({ authenticated: false });
    changes.publishing = true;
    await assert.rejects(changes.signOutContent(), { status: 409 });
    assert.equal(signOut.called, false);
    changes.publishing = false;
    changes.contentReview = { revision: 'old-account', files: [] };
    assert.deepEqual(await changes.signOutContent(), { authenticated: false });
    assert.equal(changes.contentReview, null);
    assert.equal(changes.publishing, false);
    signOut.rejects(Error('Cannot remove credentials'));
    await assert.rejects(changes.signOutContent(), /Cannot remove credentials/);
    assert.equal(changes.publishing, false);
  });

  async function connectHttp() {
    await fs.outputFile(path.join(content, 'index.html'), '<body>Keep home</body>');
    await fs.outputFile(path.join(content, 'drafts/proof.html'), '<body>Local proof</body>');
    changes.pages.files = async () => ['index.html', 'drafts/proof.html']
      .map((file) => ({ file: path.join(content, file) }));
    await fs.outputJson(path.join(project, '.hlx/.da-token.json'), {
      access_token: 'test-token', expires_at: Date.now() + 3600000,
    });
    const list = sinon.stub(DaClient.prototype, 'list').resolves([]);
    await changes.connectContent({ org: 'org', site: 'site' });
    return list;
  }

  it('excludes untouched HTTP imports but retains actual edits, new pages, deletions and DA baselines', async () => {
    const original = '<body>Imported home</body>';
    const hash = crypto.createHash('sha256').update(original).digest('hex');
    await fs.outputFile(path.join(content, 'index.html'), original);
    await fs.outputFile(path.join(content, 'footer.html'), original);
    changes.pages.files = async () => ['index.html', 'footer.html']
      .map((file) => ({ file: path.join(content, file) }));
    await fs.outputJson(path.join(content, '.aem-studio.json'), {
      source: 'https://example.com/', files: { 'index.html': hash, 'footer.html': hash },
    });
    assert.deepEqual((await changes.content()).files, []);
    await fs.writeFile(path.join(content, 'index.html'), '<body>Actual edit</body>');
    await fs.remove(path.join(content, 'footer.html'));
    let state = await changes.content();
    assert.deepEqual(state.files.map(({ path: file, status }) => [file, status]), [
      ['footer.html', 'deleted'], ['index.html', 'modified'],
    ]);
    await fs.outputJson(path.join(content, '.aem-studio-da.json'), {
      org: 'org', site: 'site', synced: { 'index.html': 'previous-da-hash' },
    });
    await fs.writeFile(path.join(content, 'index.html'), original);
    state = await changes.content();
    assert.equal(state.files.find((file) => file.path === 'index.html').status, 'modified');
  });

  it('retains verified clone baselines in API mode without hiding edits or trusting newer local commits', async () => {
    await connectContent();
    await fs.outputFile(path.join(content, 'nav.html'), '<main>Navigation</main>');
    await fs.outputFile(path.join(content, 'footer.html'), '<main>Footer</main>');
    await command(content, 'update-ref', 'refs/da/synced', await commit(content, 'clone: org/site'));
    await fs.writeFile(path.join(content, 'index.html'), '<main>Local edit</main>');
    await fs.outputFile(path.join(content, 'new.html'), '<main>Local new page</main>');
    await commit(content, 'Local changes not uploaded');
    changes.pages.files = async () => ['index.html', 'nav.html', 'footer.html', 'new.html']
      .map((file) => ({ file: path.join(content, file) }));
    sinon.stub(DaClient.prototype, 'list').resolves([]);
    const read = sinon.stub(DaClient.prototype, 'getSource').callsFake(async () => new Response('<main>Original</main>'));
    const put = sinon.stub(DaClient.prototype, 'putSource').resolves({});
    await changes.connectContent({ org: 'org', site: 'site' });
    const state = await changes.content();
    assert.deepEqual(state.files.map(({ path: file, status }) => [file, status]), [
      ['index.html', 'modified'], ['new.html', 'local'],
    ]);
    assert.equal(read.callCount, 0);
    await changes.reviewContent({ paths: ['index.html'], revision: state.revision });
    assert.deepEqual((await changes.content()).conflicts, []);
    assert.equal((await changes.diff('content', 'index.html')).localBefore, '<main>Original</main>');
    assert.equal(put.callCount, 0);
    const config = await changes.httpConfig();
    config.synced['index.html'] = state.files[0].hash;
    config.uploaded['index.html'] = state.files[0].hash;
    await changes.saveHttpConfig(config);
    changes.contentReview = null;
    await fs.remove(path.join(content, 'footer.html'));
    changes.pages.files = async () => ['index.html', 'nav.html', 'new.html']
      .map((file) => ({ file: path.join(content, file) }));
    const remaining = (await changes.content()).files;
    assert.deepEqual(remaining.map(({ path: file, status }) => [file, status]), [
      ['footer.html', 'deleted'], ['new.html', 'local'],
    ]);
  });

  it('does not recover clone baselines for a different DA destination or without a verified sync ref', async () => {
    await connectContent();
    await fs.writeJson(path.join(content, '.aem-studio-da.json'), {
      org: 'another', site: 'site', synced: {},
    });
    assert.equal((await changes.content()).files[0].status, 'local');
    await fs.writeJson(path.join(content, '.aem-studio-da.json'), {
      org: 'org', site: 'site', daAdmin: 'https://other.example.com', synced: {},
    });
    await fs.writeJson(path.join(content, '.da-config.json'), {
      org: 'org', site: 'site', daAdmin: 'https://admin.da.live',
    });
    assert.equal((await changes.content()).files[0].status, 'local');
    await fs.writeJson(path.join(content, '.aem-studio-da.json'), {
      org: 'org', site: 'site', synced: {},
    });
    await command(content, 'update-ref', '-d', 'refs/da/synced');
    assert.equal((await changes.content()).files[0].status, 'local');
  });

  it('loads DA source for a selected-file comparison without granting upload readiness', async () => {
    await connectHttp();
    const read = sinon.stub(DaClient.prototype, 'getSource').resolves(new Response('<body>DA proof</body>'));
    const put = sinon.stub(DaClient.prototype, 'putSource').resolves({});
    const result = await changes.diff('content', 'drafts/proof.html');
    assert.equal(result.beforeState, 'present');
    assert.equal(result.before, '<body>DA proof</body>');
    assert.match(result.baseline, /upload review still required/);
    assert.equal(read.callCount, 1);
    assert.equal(put.callCount, 0);
    assert.equal((await changes.content()).canPublish, false);
    assert.deepEqual((await changes.content()).reviewed, []);
  });

  it('keeps selected-file comparison noninteractive when DA credentials are missing', async () => {
    await connectHttp();
    await fs.remove(path.join(project, '.hlx/.da-token.json'));
    const read = sinon.stub(DaClient.prototype, 'getSource').resolves(null);
    const result = await changes.diff('content', 'drafts/proof.html');
    assert.equal(result.beforeState, 'unreviewed');
    assert.equal(read.callCount, 0);
    assert.equal(changes.auth.session, null);
    assert.equal((await changes.content()).canPublish, false);
  });

  it('connects ordinary HTML to DA using APIs and uploads only the explicitly reviewed selection', async () => {
    const list = await connectHttp();
    assert.equal(list.callCount, 1);
    await assert.rejects(fs.stat(path.join(content, '.git')), { code: 'ENOENT' });
    const read = sinon.stub(DaClient.prototype, 'getSource').resolves(null);
    const put = sinon.stub(DaClient.prototype, 'putSource').resolves({});
    const state = await changes.content();
    assert.equal(state.canPublish, false);
    const paths = ['drafts/proof.html'];
    await changes.reviewContent({ paths, revision: state.revision });
    const reviewed = await changes.content();
    assert.equal(reviewed.canPublish, true);
    assert.deepEqual(reviewed.reviewed, paths);
    assert.match((await changes.diff('content', paths[0])).baseline, /reviewed/);
    assert.equal((await changes.diff('content', paths[0])).beforeState, 'missing');
    await assert.rejects(changes.publish('content', {
      paths: ['index.html', ...paths], revision: reviewed.revision,
    }), { status: 409 });
    await changes.publish('content', { paths, revision: reviewed.revision });
    assert.equal(put.callCount, 1);
    assert.equal(put.firstCall.args[2], '/drafts/proof.html');
    assert.equal(read.callCount, 3);
    assert.deepEqual((await changes.content()).files.map((file) => file.path), ['index.html']);
    const connection = await fs.readFile(path.join(content, '.aem-studio-da.json'), 'utf8');
    assert.doesNotMatch(connection, /test-token|access_token/);
    const uploaded = await fs.readFile(path.join(content, paths[0]), 'utf8');
    await fs.writeFile(path.join(content, paths[0]), '<body>A subsequent local edit</body>');
    const comparison = await changes.diff('content', paths[0]);
    assert.equal(comparison.localBefore, uploaded);
    assert.equal(comparison.localBaseline, 'Last uploaded local version');
    assert.equal(comparison.beforeState, 'missing');
  });

  it('uploads page media to DA and references it by absolute DA URL', async () => {
    const image = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const server = http.createServer((req, res) => {
      if (req.url === '/media_1.jpg') {
        res.setHeader('content-type', 'image/jpeg');
        res.end(image);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      await connectHttp();
      await fs.outputJson(path.join(content, '.aem-studio.json'), {
        source: `http://127.0.0.1:${server.address().port}/`, files: {},
      });
      await fs.outputFile(path.join(content, 'drafts/media_2.png'), 'local png');
      const page = '<body><main><div><picture><source srcset="/media_1.jpg?width=750&format=webply">'
        + '<img src="/media_1.jpg?width=750&format=jpg" alt="Hero"></picture>'
        + '<p><picture><img src="./media_2.png" alt="Local"></picture></p>'
        + '<img src="./gone.png" alt=""></div></main></body>';
      await fs.writeFile(path.join(content, 'drafts/proof.html'), page);
      sinon.stub(DaClient.prototype, 'getSource').resolves(null);
      sinon.stub(DaClient.prototype, 'exists').resolves(false);
      const put = sinon.stub(DaClient.prototype, 'putSource').resolves({});
      const paths = ['drafts/proof.html'];
      await changes.reviewContent({ paths, revision: (await changes.content()).revision });
      await changes.publish('content', { paths, revision: (await changes.content()).revision });
      assert.deepEqual(put.args.map((args) => [args[2], args[4]]), [
        ['/media_1.jpg', 'image/jpeg'],
        ['/drafts/media_2.png', 'image/png'],
        ['/drafts/proof.html', 'text/html'],
      ]);
      assert.deepEqual(put.args[0][3], image);
      assert.equal(put.args[2][3].toString(), '<body><main><div><picture>'
        + '<source srcset="https://content.da.live/org/site/media_1.jpg">'
        + '<img src="https://content.da.live/org/site/media_1.jpg" alt="Hero"></picture>'
        + '<p><picture><img src="https://content.da.live/org/site/drafts/media_2.png" alt="Local"></picture></p>'
        + '<img src="./gone.png" alt=""></div></main></body>');
      assert.equal(await fs.readFile(path.join(content, 'drafts/proof.html'), 'utf8'), page);
      assert.deepEqual((await changes.content()).files.map((file) => file.path), ['index.html']);
    } finally {
      server.close();
    }
  });

  it('flags pages uploaded with local media addresses so they can be pushed again', async () => {
    await connectHttp();
    const page = '<body><main><div><img src="/media_1.jpg" alt=""></div></main></body>';
    await fs.writeFile(path.join(content, 'index.html'), page);
    const config = await fs.readJson(path.join(content, '.aem-studio-da.json'));
    config.synced['index.html'] = crypto.createHash('sha256').update(page).digest('hex');
    await fs.writeJson(path.join(content, '.aem-studio-da.json'), config);
    const state = await changes.content();
    assert.deepEqual(state.files.map(({ path: file, status }) => [file, status]), [
      ['drafts/proof.html', 'local'], ['index.html', 'modified'],
    ]);
  });

  it('rejects remote edits or local edits made after the explicit DA comparison', async () => {
    await connectHttp();
    const read = sinon.stub(DaClient.prototype, 'getSource').resolves(null);
    const put = sinon.stub(DaClient.prototype, 'putSource').resolves({});
    const paths = ['drafts/proof.html'];
    await changes.reviewContent({ paths, revision: (await changes.content()).revision });
    read.resolves(new Response('Someone else created this page'));
    await assert.rejects(changes.publish('content', {
      paths, revision: (await changes.content()).revision,
    }), { status: 409 });
    assert.equal(put.callCount, 0);
    read.resolves(null);
    await changes.reviewContent({ paths, revision: (await changes.content()).revision });
    const reviewed = await changes.content();
    await fs.writeFile(path.join(content, paths[0]), 'A new local edit');
    await assert.rejects(changes.publish('content', {
      paths, revision: reviewed.revision,
    }), { status: 409 });
    assert.equal(put.callCount, 0);
  });

  it('retries partial API-only uploads without resending successful files or losing the review', async () => {
    await connectHttp();
    const remote = new Map();
    sinon.stub(DaClient.prototype, 'getSource').callsFake(async (org, site, file) => (
      remote.has(file) ? new Response(remote.get(file)) : null
    ));
    let failed = false;
    const put = sinon.stub(DaClient.prototype, 'putSource').callsFake(async (org, site, file, bytes) => {
      if (file === '/index.html' && !failed) {
        failed = true;
        throw Error('Temporary outage');
      }
      remote.set(file, bytes.toString());
    });
    const state = await changes.content();
    const paths = state.files.map((file) => file.path);
    await changes.reviewContent({ paths, revision: state.revision });
    await assert.rejects(changes.publish('content', { paths, revision: state.revision }), { status: 502 });
    assert.equal((await changes.content()).canPublish, true);
    await changes.publish('content', { paths, revision: state.revision });
    assert.equal(put.callCount, 3);
    assert.equal((await changes.content()).files.length, 0);
  });

  it('reports missing API credentials without starting browser authentication or DA requests', async () => {
    await fs.ensureDir(content);
    const list = sinon.stub(DaClient.prototype, 'list').resolves([]);
    await assert.rejects(changes.connectContent({ org: 'org', site: 'site' }), {
      status: 401,
    });
    assert.equal(list.callCount, 0);
    assert.equal(changes.publishing, false);
    await assert.rejects(fs.stat(path.join(content, '.aem-studio-da.json')), { code: 'ENOENT' });
  });

  async function httpRemote() {
    await connectHttp();
    const remote = new Map();
    sinon.stub(DaClient.prototype, 'getSource').callsFake(async (org, site, file) => (
      remote.has(file) ? new Response(remote.get(file)) : null
    ));
    const put = sinon.stub(DaClient.prototype, 'putSource').callsFake(async (org, site, file, bytes) => {
      remote.set(file, bytes.toString());
    });
    const paths = ['drafts/proof.html'];
    const review = async () => changes.reviewContent({
      paths, revision: (await changes.content()).revision,
    });
    const publish = async () => changes.publish('content', {
      paths, revision: (await changes.content()).revision,
    });
    const resolve = async (action, html, save = async (file, value, revision) => {
      const target = path.join(content, file);
      assert.equal(crypto.createHash('sha256').update(await fs.readFile(target)).digest('hex'), revision);
      await fs.writeFile(target, value);
    }) => {
      const diff = await changes.diff('content', paths[0]);
      return changes.resolveContent({
        path: paths[0],
        revision: (await changes.content()).revision,
        remoteHash: diff.resolution.remoteHash,
        action,
        html,
        confirm: true,
      }, save);
    };
    return {
      remote, put, paths, review, publish, resolve,
    };
  }

  it('blocks a first-upload collision until an exact reviewed overwrite is explicitly resolved', async () => {
    const {
      remote, put, paths, review, publish, resolve,
    } = await httpRemote();
    remote.set(`/${paths[0]}`, '<body>A page created by another author</body>');
    assert.deepEqual((await review()).conflicts, paths);
    assert.equal((await changes.content()).canPublish, false);
    await assert.rejects(publish(), { status: 409 });
    assert.equal(put.callCount, 0);
    await resolve('overwrite');
    assert.equal(put.callCount, 0);
    assert.equal((await changes.content()).canPublish, true);
    assert.deepEqual((await review()).conflicts, []);
    await publish();
    assert.equal(put.callCount, 1);
    assert.equal(remote.get(`/${paths[0]}`), await fs.readFile(path.join(content, paths[0]), 'utf8'));
  });

  it('combines nonoverlapping DA/local changes and saves a reviewed resolution before a separate push', async () => {
    const {
      remote, put, paths, review, publish, resolve,
    } = await httpRemote();
    const file = path.join(content, paths[0]);
    const base = '<body><main><div><h1>Title</h1><p>First</p><p>Unchanged separation</p><p>Second</p></div></main></body>';
    await fs.writeFile(file, base);
    await review();
    await publish();
    await fs.writeFile(file, base.replace('First', 'Local first'));
    remote.set(`/${paths[0]}`, base.replace('Second', 'Remote second'));
    assert.deepEqual((await review()).conflicts, paths);
    const diff = await changes.diff('content', paths[0]);
    assert.ok(diff.resolution.regions.every((region) => region.text !== undefined));
    const merged = diff.resolution.regions.map((region) => region.text).join('');
    assert.equal(merged, base.replace('First', 'Local first').replace('Second', 'Remote second'));
    await resolve('merge', merged);
    assert.equal(await fs.readFile(file, 'utf8'), merged);
    assert.equal(put.callCount, 1);
    assert.equal((await changes.content()).canPublish, true);
    assert.deepEqual((await review()).conflicts, []);
    await publish();
    assert.equal(remote.get(`/${paths[0]}`), merged);
  });

  it('shows overlapping regions and never writes an unresolved or stale merge', async () => {
    const {
      remote, put, paths, review, publish, resolve,
    } = await httpRemote();
    const file = path.join(content, paths[0]);
    const base = '<body><main><div><p>Original</p></div></main></body>';
    await fs.writeFile(file, base);
    await review();
    await publish();
    const local = base.replace('Original', 'Local');
    await fs.writeFile(file, local);
    remote.set(`/${paths[0]}`, base.replace('Original', 'Remote'));
    await review();
    const diff = await changes.diff('content', paths[0]);
    assert.ok(diff.resolution.regions.some((region) => region.local?.includes('Local')
      && region.remote.includes('Remote')));
    await assert.rejects(resolve('merge', '<<<<<<< LOCAL\nUnresolved\n=======\nREMOTE'), { status: 400 });
    assert.equal(await fs.readFile(file, 'utf8'), local);
    remote.set(`/${paths[0]}`, '<body>Changed again while comparing</body>');
    await assert.rejects(resolve('merge', '<body>Merged</body>'), { status: 409 });
    assert.equal(await fs.readFile(file, 'utf8'), local);
    assert.equal(put.callCount, 1);
    assert.equal((await changes.content()).canPublish, false);
  });

  it('revokes an overwrite approval when DA or local content changes again', async () => {
    const {
      remote, put, paths, review, publish, resolve,
    } = await httpRemote();
    remote.set(`/${paths[0]}`, '<body>Remote first</body>');
    await review();
    await resolve('overwrite');
    remote.set(`/${paths[0]}`, '<body>Remote second</body>');
    await assert.rejects(publish(), { status: 409 });
    assert.deepEqual((await review()).conflicts, paths);
    await resolve('overwrite');
    await fs.writeFile(path.join(content, paths[0]), '<body>Local changed after approval</body>');
    assert.deepEqual((await review()).conflicts, paths);
    assert.equal(put.callCount, 0);
  });

  it('treats a remote deletion as a conflict and preflights the entire selection before any write', async () => {
    const {
      remote, put, paths, review, publish,
    } = await httpRemote();
    await review();
    await publish();
    remote.delete(`/${paths[0]}`);
    await fs.writeFile(path.join(content, paths[0]), '<body>Local edit after remote deletion</body>');
    const state = await changes.content();
    const selected = state.files.map((file) => file.path);
    assert.deepEqual((await changes.reviewContent({ paths: selected, revision: state.revision }))
      .conflicts, paths);
    const diff = await changes.diff('content', paths[0]);
    assert.equal(diff.beforeState, 'missing');
    assert.equal(diff.resolution.remoteHash, null);
    await assert.rejects(changes.publish('content', {
      paths: selected, revision: state.revision,
    }), { status: 409 });
    assert.equal(put.callCount, 1);
  });
});
