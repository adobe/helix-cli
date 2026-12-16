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
import fs from 'fs';
import path from 'path';
import git from 'isomorphic-git';
import esmock from 'esmock';
import sinon from 'sinon';
import CreateCommand from '../src/create.cmd.js';
import GitUtils from '../src/git-utils.js';
import { contentDirectory } from '../src/content/studio-workspace.js';
import { createTestRoot } from './utils.js';

describe('Local-first development', () => {
  let root;
  let command;
  let LocalUp;

  beforeEach(async () => {
    root = await createTestRoot();
    await git.init({ fs, dir: root, defaultBranch: 'main' });
    await fs.promises.mkdir(path.join(root, 'content'));
    await fs.promises.writeFile(path.join(root, 'content/index.html'), '<body><main><div><h1>Local site</h1><div class="cards"><div><div><p>Card text</p></div></div></div></div></main></body>');
    await fs.promises.writeFile(path.join(root, 'head.html'), '<script type="module" src="/scripts.js"></script>');
    await fs.promises.writeFile(path.join(root, 'scripts.js'), 'document.body.dataset.local = "true";');
    LocalUp = await esmock('../src/up.cmd.js', {
      '../src/update-check.js': { checkForUpdates: async () => {} },
    });
    command = new LocalUp().withDirectory(root).withHttpPort(0).withLiveReload(false)
      .withOpen(false);
  });

  afterEach(async () => {
    await command.stop();
    sinon.restore();
    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('starts Studio automatically in local mode and preserves existing content', async () => {
    const file = path.join(root, 'content/index.html');
    const original = await fs.promises.readFile(file, 'utf8');
    await command.withStudio(true).run();
    const base = `http://127.0.0.1:${command.project.server.port}`;
    assert.equal(command.project.local, true);
    assert.match(await (await fetch(`${base}/`)).text(), /Local site/);
    assert.equal((await fetch(`${base}/.aem/cli/studio/page?path=/`)).status, 200);
    assert.equal(await fs.promises.readFile(path.join(contentDirectory(root), 'index.html'), 'utf8'), original);
  });

  it('migrates existing content when the workspace is on another volume', async () => {
    const legacy = path.join(root, 'content');
    const original = await fs.promises.readFile(path.join(legacy, 'index.html'), 'utf8');
    const rename = sinon.stub().callsFake(async (from, to) => {
      if (from === legacy) {
        throw Object.assign(new Error('Cross-device move'), { code: 'EXDEV' });
      }
      return fs.promises.rename(from, to);
    });
    const { initializeWorkspace } = await esmock('../src/content/studio-workspace.js', {
      fs: { promises: { ...fs.promises, rename } },
    });
    const destination = await initializeWorkspace(root);
    assert.equal(await fs.promises.readFile(path.join(destination, 'index.html'), 'utf8'), original);
    await assert.rejects(fs.promises.stat(legacy), { code: 'ENOENT' });
    assert.equal(contentDirectory(root), destination);
    assert(rename.calledWith(legacy, destination));
  });

  it('serves only the site launcher from a non-EDS directory', async () => {
    const folder = path.join(root, 'unconfigured');
    await fs.promises.mkdir(path.join(folder, 'content'), { recursive: true });
    await fs.promises.writeFile(path.join(folder, 'content/index.html'), '<h1>Not a Studio project</h1>');
    await command.withDirectory(folder).withStudio(true).withStudioLauncherFallback(true).run();
    const origin = `http://127.0.0.1:${command.project.server.port}`;
    const base = `${origin}/.aem/cli/studio`;
    const shell = await fetch(base);
    assert.equal(shell.status, 200);
    const html = await shell.text();
    assert.match(html, /<main id="sites-dashboard"/);
    assert.match(html, /No project open/);
    assert.doesNotMatch(html, /id="document"|id="workspace-switcher"/);
    assert.equal((await (await fetch(`${base}/session`)).json()).project, null);
    assert.equal((await fetch(`${base}/studio.js`)).status, 200);
    assert.equal((await fetch(`${base}/page?path=/`)).status, 404);
    assert.equal((await fetch(`${origin}/index.html`)).status, 404);
    assert.equal((await fetch(`${base}/sites/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'existing', directory: root }),
    })).status, 401);
    assert.deepEqual(await fs.promises.readdir(folder), ['content']);
  });

  it('still opens the editor in an existing project when launcher fallback is enabled', async () => {
    await command.withStudio(true).withStudioLauncherFallback(true).run();
    const base = `http://127.0.0.1:${command.project.server.port}/.aem/cli/studio`;
    assert.doesNotMatch(await (await fetch(base)).text(), /data-studio-launcher/);
    assert.equal((await fetch(`${base}/page?path=/`)).status, 200);
  });

  ['aem.js', 'lib-franklin.js'].forEach((runtime) => {
    it(`recognizes an existing EDS project using scripts/${runtime}`, async () => {
      await fs.promises.unlink(path.join(root, 'head.html'));
      await fs.promises.mkdir(path.join(root, 'scripts'));
      await fs.promises.writeFile(path.join(root, 'scripts', runtime), 'export {};');
      await command.withStudio(true).init();
      assert.equal(command.project.directory, root);
      assert.equal(command.project.local, true);
    });
  });

  it('preserves the connected preview for an existing EDS remote', async () => {
    await git.addRemote({
      fs, dir: root, remote: 'origin', url: 'https://github.com/adobe/existing-site.git',
    });
    sinon.stub(GitUtils, 'getBranch').resolves('main');
    await command.withStudio(true).init();
    assert.equal(command.project.local, undefined);
    assert.equal(command.project.proxyUrl, 'https://main--existing-site--adobe.aem.page');
  });

  [false, true].forEach((studio) => {
    it(`preserves an explicit content origin ${studio ? 'with' : 'without'} Studio`, async () => {
      await git.addRemote({
        fs, dir: root, remote: 'origin', url: 'https://github.com/adobe/existing-site.git',
      });
      sinon.stub(GitUtils, 'getBranch').resolves('main');
      await command.withStudio(studio).withUrl('https://preview.example.com').init();
      assert.equal(command.project.proxyUrl, 'https://preview.example.com');
      assert.equal(Boolean(command.project.siteLoginUrl), studio);
    });
  });

  [false, true].forEach((existingGit) => {
    it(`offers --new in a non-EDS directory ${existingGit ? 'with' : 'without'} Git`, async () => {
      await fs.promises.unlink(path.join(root, 'head.html'));
      if (!existingGit) {
        await fs.promises.rm(path.join(root, '.git'), { recursive: true });
      }
      await assert.rejects(command.withStudio(true).init(), (error) => {
        assert.match(error.message, /not an AEM\/EDS project/);
        assert.match(error.message, /aem up --studio --new/);
        return true;
      });
      assert.equal(command.project, undefined);
      assert.match(await fs.promises.readFile(path.join(root, 'content/index.html'), 'utf8'), /Local site/);
    });
  });

  it('explains how to initialize Git in a recognized EDS directory', async () => {
    await fs.promises.rm(path.join(root, '.git'), { recursive: true });
    await assert.rejects(command.withStudio(true).init(), /Run git init, then aem up --studio/);
  });

  ['', 'custom-site'].forEach((folder) => {
    it(`creates and serves the ${folder || 'default'} project without an install step`, async () => {
      const create = sinon.stub(CreateCommand.prototype, 'run').callsFake(async function scaffold() {
        assert.equal(this.directory, root);
        const directory = path.resolve(this.directory, this.target);
        await git.init({ fs, dir: directory, defaultBranch: 'main' });
        await fs.promises.writeFile(path.join(directory, 'head.html'), '<title>New site</title>');
        await fs.promises.mkdir(path.join(directory, 'content'));
        await fs.promises.writeFile(path.join(directory, 'content/index.html'), '<main><div><h1>New site</h1></div></main>');
        return directory;
      });
      await command.withStudio(true).withNew(folder).run();
      const directory = path.join(root, folder || 'my-aem-site');
      assert.equal(command.directory, directory);
      assert.equal(command.project.directory, directory);
      assert.equal(command.project.local, true);
      sinon.assert.calledOnce(create);
      const base = `http://127.0.0.1:${command.project.server.port}`;
      const response = await fetch(`${base}/.aem/cli/studio/page?path=/`);
      assert.equal(response.status, 200);
      assert.match((await response.json()).html, /New site/);
      assert.match(await (await fetch(`${base}/`)).text(), /New site/);
      assert.match(await fs.promises.readFile(path.join(root, 'content/index.html'), 'utf8'), /Local site/);
    });
  });

  it('refuses to create over an existing directory', async () => {
    await assert.rejects(command.withStudio(true).withNew('content').init(), /already exists/);
    assert.match(await fs.promises.readFile(path.join(root, 'content/index.html'), 'utf8'), /Local site/);
  });

  it('rejects conflicting creation options before scaffolding', async () => {
    const create = sinon.spy(CreateCommand.prototype, 'run');
    await assert.rejects(command.withNew('').init(), /Use --new with --studio/);
    await assert.rejects(command.withStudio(true).withUrl('https://example.com').init(), /--new and --url/);
    sinon.assert.notCalled(create);
  });

  it('rejects non-loopback Studio creation before touching the destination', async () => {
    const create = sinon.spy(CreateCommand.prototype, 'run');
    await assert.rejects(command.withStudio(true).withNew('').withBindAddr('*').init(), /loopback/);
    sinon.assert.notCalled(create);
    await assert.rejects(fs.promises.stat(path.join(root, 'my-aem-site')), { code: 'ENOENT' });
  });

  it('renders local pages, plain fragments and code with no remote or published origin', async () => {
    await command.withLocal(true).withStudio(true).run();
    const base = `http://127.0.0.1:${command.project.server.port}`;
    const response = await fetch(`${base}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<h1[^>]*>Local site<\/h1>/);
    assert.match(html, /class="cards"/);
    assert.match(html, /src="\/scripts.js"/);
    assert.doesNotMatch(html, /hlx:proxyUrl/);
    assert.match(await (await fetch(`${base}/index.plain.html`)).text(), /Card text/);
    assert.equal((await fetch(`${base}/scripts.js`)).status, 200);
    assert.equal((await fetch(`${base}/missing`)).status, 404);
    assert.match(await (await fetch(`${base}/.aem/cli/studio`)).text(), /AEM Studio/);
    assert.equal(command.project.proxyUrl, null);
  });

  it('rejects contradictory local and remote options', async () => {
    await assert.rejects(command.withLocal(true).withUrl('https://example.com').init(), /cannot be used together/);
  });

  it('still requires an origin for normal proxy mode', async () => {
    await assert.rejects(command.init(), /No git remote found|Could not find refs/);
  });
});
