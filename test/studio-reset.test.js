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
import crypto from 'crypto';
import http from 'http';
import { once } from 'events';
import { execFile } from 'child_process';
import { promisify } from 'util';
import sinon from 'sinon';
import StudioChanges from '../src/server/StudioChanges.js';
import StudioReset from '../src/server/StudioReset.js';
import { DaClient, resolveDaAdmin } from '../src/content/da-api.js';
import { createTestRoot } from './utils.js';

const execute = promisify(execFile);
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const source = (text) => ({
  buffer: async () => Buffer.from(text),
  arrayBuffer: async () => new TextEncoder().encode(text).buffer,
});

describe('Studio reset to remote', function tests() {
  this.timeout(20000);
  let root;
  let project;
  let content;
  let changes;
  let reset;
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

  async function signIn() {
    await fs.outputJson(path.join(project, '.hlx/.da-token.json'), {
      access_token: 'test-token', expires_at: Date.now() + 3600000,
    });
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
    await command(root, 'init', '--bare', '-b', 'main', 'remote.git');
    await command(project, 'remote', 'add', 'origin', path.join(root, 'remote.git'));
    await command(project, 'push', '-u', 'origin', 'main');
    changes = new StudioChanges({ directory: project, log: { info() {}, warn() {} } }, {
      async files() {
        const found = [];
        const walk = async (directory) => {
          for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.name.startsWith('.')) {
              // Hidden files are not pages.
            } else if (entry.isDirectory()) {
              // eslint-disable-next-line no-await-in-loop
              await walk(file);
            } else if (entry.name.endsWith('.html')) {
              found.push({ file });
            }
          }
        };
        if (await fs.pathExists(content)) {
          await walk(content);
        }
        return found;
      },
    });
    reset = new StudioReset({ directory: project, log: { info() {}, warn() {} } }, changes);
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

  it('rejects unknown targets and concurrent operations', async () => {
    await assert.rejects(reset.run('everything'), { status: 400 });
    changes.publishing = true;
    await assert.rejects(reset.run('code'), { status: 409 });
  });

  it('hard resets code to the remote branch while keeping content and credentials', async () => {
    const other = path.join(root, 'other');
    await command(root, 'clone', path.join(root, 'remote.git'), other);
    await fs.outputFile(path.join(other, 'scripts/app.js'), 'export default 3;\n');
    const remoteHead = await commit(other, 'Remote change');
    await command(other, 'push', 'origin', 'main');

    await fs.outputFile(path.join(project, 'scripts/app.js'), 'export default 2;\n');
    await commit(project, 'Unpushed local commit');
    await fs.outputFile(path.join(project, 'scripts/app.js'), 'export default 4;\n');
    await fs.outputFile(path.join(project, 'blocks/new/new.js'), 'untracked');
    await fs.outputFile(path.join(project, '.env.local'), 'secret');
    await fs.outputFile(path.join(content, 'index.html'), '<main>Local</main>');

    const result = await reset.run('code');
    assert.match(result.message, /origin\/main/);
    assert.equal(await command(project, 'rev-parse', 'HEAD'), remoteHead);
    assert.equal(await fs.readFile(path.join(project, 'scripts/app.js'), 'utf8'), 'export default 3;\n');
    assert.equal(await fs.pathExists(path.join(project, 'blocks/new/new.js')), false);
    assert.equal(await fs.readFile(path.join(project, '.env.local'), 'utf8'), 'secret');
    assert.equal(await fs.readFile(path.join(content, 'index.html'), 'utf8'), '<main>Local</main>');
    assert.equal(changes.publishing, false);
  });

  it('refuses to reset code when the branch does not exist on the remote', async () => {
    await command(project, 'checkout', '-b', 'feature');
    await fs.outputFile(path.join(project, 'scripts/app.js'), 'export default 5;\n');
    await assert.rejects(reset.run('code'), { status: 409, message: /does not exist on the remote/ });
    assert.equal(await fs.readFile(path.join(project, 'scripts/app.js'), 'utf8'), 'export default 5;\n');
  });

  it('does not reset content when the code remote is unusable for both', async () => {
    await command(project, 'remote', 'remove', 'origin');
    await fs.outputFile(path.join(content, 'index.html'), '<main>Local</main>');
    await fs.outputJson(path.join(content, '.aem-studio-da.json'), {
      org: 'org', site: 'site', daAdmin: resolveDaAdmin(), synced: {},
    });
    const read = sinon.stub(DaClient.prototype, 'getSource');
    await assert.rejects(reset.run('both'), { status: 409 });
    assert.equal(read.callCount, 0);
    assert.equal(await fs.readFile(path.join(content, 'index.html'), 'utf8'), '<main>Local</main>');
  });

  it('re-clones DA content into a fresh synced repository', async () => {
    await signIn();
    await fs.outputFile(path.join(content, 'index.html'), '<main>Local edit</main>');
    await fs.outputFile(path.join(content, 'local-only.html'), '<main>Draft</main>');
    await command(content, 'init', '-b', 'main');
    await commit(content, 'clone: org/site');
    await fs.writeJson(path.join(content, '.da-config.json'), { org: 'org', site: 'site', rootPath: '/' });
    sinon.stub(DaClient.prototype, 'listAll').resolves([
      { path: '/org/site/index.html', ext: 'html' },
      { path: '/org/site/docs/guide.html', ext: 'html' },
    ]);
    sinon.stub(DaClient.prototype, 'getSource').callsFake(async (org, site, file) => source(`<main>DA ${file}</main>`));

    const result = await reset.run('content');
    assert.match(result.message, /org\/site \(2 files\)/);
    assert.equal(await fs.readFile(path.join(content, 'index.html'), 'utf8'), '<main>DA /index.html</main>');
    assert.equal(await fs.readFile(path.join(content, 'docs/guide.html'), 'utf8'), '<main>DA /docs/guide.html</main>');
    assert.equal(await fs.pathExists(path.join(content, 'local-only.html')), false);
    const state = await changes.content();
    assert.deepEqual(state.files, []);
    assert.deepEqual((await fs.readdir(project)).filter((name) => name.startsWith('.aem-studio-reset-')), []);
  });

  it('keeps the existing clone when a DA download fails', async () => {
    await signIn();
    await fs.outputFile(path.join(content, 'index.html'), '<main>Local edit</main>');
    await command(content, 'init', '-b', 'main');
    await commit(content, 'clone: org/site');
    await fs.writeJson(path.join(content, '.da-config.json'), { org: 'org', site: 'site', rootPath: '/' });
    sinon.stub(DaClient.prototype, 'listAll').resolves([{ path: '/org/site/index.html', ext: 'html' }]);
    sinon.stub(DaClient.prototype, 'getSource').rejects(Object.assign(new Error('boom'), { status: 500 }));
    await assert.rejects(reset.run('content'), { status: 502, message: /unchanged/ });
    assert.equal(await fs.readFile(path.join(content, 'index.html'), 'utf8'), '<main>Local edit</main>');
  });

  it('resets connected pages from DA, removes local-only pages and records the new sync', async () => {
    await signIn();
    await fs.outputFile(path.join(content, 'index.html'), '<body>Local edit</body>');
    await fs.outputFile(path.join(content, 'drafts/new.html'), '<body>Draft</body>');
    await fs.outputJson(path.join(content, '.aem-studio-da.json'), {
      org: 'org', site: 'site', daAdmin: resolveDaAdmin(), synced: { 'about.html': 'old' },
    });
    sinon.stub(DaClient.prototype, 'getSource').callsFake(async (org, site, file) => (
      file === '/drafts/new.html' ? null : source(`<body>DA ${file}</body>`)));

    const result = await reset.run('content');
    assert.match(result.message, /2 pages restored, 1 local-only page removed/);
    assert.equal(await fs.readFile(path.join(content, 'index.html'), 'utf8'), '<body>DA /index.html</body>');
    assert.equal(await fs.readFile(path.join(content, 'about.html'), 'utf8'), '<body>DA /about.html</body>');
    assert.equal(await fs.pathExists(path.join(content, 'drafts/new.html')), false);
    const { synced } = await fs.readJson(path.join(content, '.aem-studio-da.json'));
    assert.deepEqual(synced, {
      'about.html': digest('<body>DA /about.html</body>'),
      'index.html': digest('<body>DA /index.html</body>'),
    });
    assert.deepEqual((await changes.content()).files, []);
  });

  it('resets to current DA source even after an older source was cached in this process', async () => {
    let remote = '<h1>Old title</h1>';
    let requests = 0;
    const listener = http.createServer((req, res) => {
      requests += 1;
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.end(remote);
    });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const origin = `http://127.0.0.1:${listener.address().port}`;
    process.env.AEM_DA_ADMIN = origin;
    try {
      const connection = {
        org: 'org', site: 'site', daAdmin: origin, synced: { 'index.html': digest(remote) },
      };
      sinon.stub(changes, 'publishingToken').resolves('test-token');
      sinon.stub(changes, 'httpConfig').resolves(connection);
      sinon.stub(changes, 'saveHttpConfig').resolves();
      await fs.outputFile(path.join(content, 'index.html'), remote);
      const client = new DaClient('test-token', origin);
      // Warm the shared cache as an earlier CLI version or another consumer would.
      const cached = await client.fetch(`${origin}/source/org/site/index.html`, { headers: client.authHeader });
      assert.equal(await cached.text(), remote);
      remote = '<h1>Updated title</h1>';
      await reset.run('content');
      assert.equal(await fs.readFile(path.join(content, 'index.html'), 'utf8'), remote);
      remote = '<h1>Changed again in DA</h1>';
      await reset.run('content');
      assert.equal(await fs.readFile(path.join(content, 'index.html'), 'utf8'), remote);
      assert.equal(requests, 3);
    } finally {
      listener.closeAllConnections();
      await new Promise((resolve) => {
        listener.close(resolve);
      });
    }
  });

  it('changes nothing when DA credentials are missing', async () => {
    await fs.outputFile(path.join(content, 'index.html'), '<body>Local edit</body>');
    await fs.outputJson(path.join(content, '.aem-studio-da.json'), {
      org: 'org', site: 'site', daAdmin: resolveDaAdmin(), synced: {},
    });
    const read = sinon.stub(DaClient.prototype, 'getSource');
    await assert.rejects(reset.run('content'), { status: 401 });
    assert.equal(read.callCount, 0);
    assert.equal(await fs.readFile(path.join(content, 'index.html'), 'utf8'), '<body>Local edit</body>');
  });

  it('resets imported pages from the published site and imports new sitemap pages', async () => {
    const pages = {
      '/index.plain.html': '<div><h1>Published home</h1></div>',
      '/fresh.plain.html': '<div><p>Fresh</p></div>',
    };
    const server = http.createServer((req, res) => {
      if (req.url === '/sitemap.xml') {
        res.end('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>/</loc></url><url><loc>/fresh</loc></url></urlset>');
      } else if (pages[req.url]) {
        res.end(pages[req.url]);
      } else {
        res.statusCode = 404;
        res.end('missing');
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const origin = `http://127.0.0.1:${server.address().port}/`;
      await fs.outputFile(path.join(content, 'index.html'), '<body>Local edit</body>');
      await fs.outputFile(path.join(content, 'gone.html'), '<body>Removed upstream</body>');
      await fs.outputJson(path.join(content, '.aem-studio.json'), {
        source: origin, files: { 'index.html': 'old', 'gone.html': 'old' },
      });
      const result = await reset.run('content');
      assert.match(result.message, /1 page restored, 1 new page added, 1 local-only page removed/);
      assert.match(await fs.readFile(path.join(content, 'index.html'), 'utf8'), /Published home/);
      assert.match(await fs.readFile(path.join(content, 'fresh.html'), 'utf8'), /Fresh/);
      assert.equal(await fs.pathExists(path.join(content, 'gone.html')), false);
      const { files } = await fs.readJson(path.join(content, '.aem-studio.json'));
      assert.equal(files['gone.html'], undefined);
      assert.deepEqual((await changes.content()).files, []);
    } finally {
      server.close();
    }
  });

  it('explains when no remote content source is configured', async () => {
    await fs.outputFile(path.join(content, 'index.html'), '<body>Local</body>');
    await assert.rejects(reset.run('content'), { status: 409, message: /No remote content source/ });
  });
});
