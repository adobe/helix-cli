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
import crypto from 'crypto';
import fs from 'fs/promises';
import http from 'http';
import path from 'path';
import { EventEmitter } from 'events';
import { execFile } from 'child_process';
import { promisify } from 'util';
import sinon from 'sinon';
import StudioSites from '../src/server/StudioSites.js';
import GitUtils from '../src/git-utils.js';
import { contentDirectory } from '../src/content/studio-workspace.js';
import { createTestRoot } from './utils.js';

const execFileAsync = promisify(execFile);

describe('Studio local site registry', () => {
  let root;
  let manager;
  let listener;
  let sessionId;
  let launch;
  let child;
  let url;

  async function project(name) {
    const directory = path.join(root, name);
    await fs.mkdir(path.join(directory, 'scripts'), { recursive: true });
    await fs.mkdir(path.join(directory, '.git'));
    await fs.mkdir(path.join(directory, 'content'));
    await fs.writeFile(path.join(directory, 'scripts/aem.js'), '');
    await fs.writeFile(path.join(directory, 'content/index.html'), 'Keep authored content');
    return directory;
  }

  beforeEach(async () => {
    root = await createTestRoot();
    const directory = await project('first');
    listener = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ project: { id: sessionId }, token: 'never-persist-this' }));
    });
    await new Promise((resolve) => {
      listener.listen(0, '127.0.0.1', resolve);
    });
    const server = { scheme: 'http', hostname: '127.0.0.1', port: listener.address().port };
    url = `http://127.0.0.1:${server.port}/.aem/cli/studio`;
    child = new EventEmitter();
    child.kill = sinon.spy();
    launch = sinon.stub().callsFake(async (options, created) => {
      if (options.create) {
        await project(path.basename(options.directory));
        await created();
      }
      sessionId = crypto.createHash('sha256').update(options.directory).digest('hex');
      return { url, child };
    });
    manager = new StudioSites({ directory, proxyUrl: new URL('https://main--demo--org.aem.page/?ignored=1') }, server, {
      directory: path.join(root, '.aem', 'aem-studio'), launch,
    });
    sessionId = manager.id;
  });

  afterEach(async () => {
    manager.close();
    await new Promise((resolve) => {
      listener.close(resolve);
    });
    await fs.rm(root, { recursive: true, force: true });
  });

  it('remembers current projects privately without credentials and survives a new manager', async () => {
    const first = await manager.list();
    assert.equal(first.sites.length, 1);
    assert.equal(first.sites[0].running, true);
    assert.equal(first.sites[0].current, true);
    assert.equal(first.sites[0].source, 'https://main--demo--org.aem.page/');
    const file = path.join(manager.directory, 'sites', `${manager.id}.json`);
    const stored = await fs.readFile(file, 'utf8');
    assert.ok(!stored.includes('never-persist-this'));
    assert.ok(!stored.includes('ignored'));
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(file)).mode.toString(8).slice(-3), '600');
      assert.equal((await fs.stat(manager.directory)).mode.toString(8).slice(-3), '700');
    }
    const again = new StudioSites(manager.project, manager.server, {
      directory: manager.directory, launch,
    });
    assert.equal((await again.list()).sites[0].id, manager.id);
    assert.deepEqual(await again.open({ id: manager.id }), { url, id: manager.id });
    assert.equal(launch.callCount, 0);
  });

  it('exposes credential-free GitHub and configured DA links for existing site cards', async () => {
    const remote = sinon.stub(GitUtils, 'getOrigin');
    try {
      remote.resolves('git@github.com:octo/my-site.git');
      await fs.writeFile(path.join(manager.project.directory, 'content/.da-config.json'), JSON.stringify({
        owner: 'content-org', repo: 'content-site',
      }));
      const { sites } = await manager.list();
      assert.equal(sites[0].githubUrl, 'https://github.com/octo/my-site');
      assert.equal(sites[0].daUrl, 'https://da.live/#/content-org/content-site');
      remote.resolves('https://user:secret@github.com/octo/my-site.git?token=secret');
      assert.equal((await manager.links(manager.project.directory)).githubUrl, 'https://github.com/octo/my-site');
      remote.resolves('https://gitlab.com/octo/my-site.git');
      assert.equal((await manager.links(manager.project.directory)).githubUrl, null);
      await fs.writeFile(path.join(manager.project.directory, 'content/.aem-studio-da.json'), JSON.stringify({
        org: 'other-org', site: 'other-site', synced: {},
      }));
      assert.equal((await manager.links(manager.project.directory)).daUrl, 'https://da.live/#/other-org/other-site');
    } finally {
      remote.restore();
    }
  });

  it('saves a DA URL in private project metadata without connecting publishing or changing content', async () => {
    const result = await manager.configureDa({ destination: 'https://da.live/#/content-org/content-site/folder/page' });
    assert.equal(result.daUrl, 'https://da.live/#/content-org/content-site');
    const content = contentDirectory(manager.project.directory);
    assert.equal(await fs.readFile(path.join(content, 'index.html'), 'utf8'), 'Keep authored content');
    await assert.rejects(fs.stat(path.join(content, '.aem-studio-da.json')), { code: 'ENOENT' });
    assert.equal((await manager.list()).sites[0].daUrl, result.daUrl);
    await assert.rejects(manager.configureDa({ destination: 'another/site' }), { status: 409 });
  });

  it('accepts DA organization/site and content URLs, but rejects unrelated or unsafe destinations', async () => {
    for (const destination of ['https://example.com/org/site', 'https://user:secret@da.live/#/org/site', 'org', 'org/site/extra', 'https://da.live/#/org']) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(manager.configureDa({ destination }), { status: 400 });
    }
    assert.equal((await manager.links(manager.project.directory)).daUrl, null);
    assert.equal((await manager.configureDa({ destination: 'My-Org/My-Site' })).daUrl, 'https://da.live/#/my-org/my-site');
    const directory = await project('url-site');
    const other = new StudioSites({ directory }, manager.server, { directory: manager.directory });
    try {
      assert.equal((await other.configureDa({ destination: 'https://content.da.live/org/site/page.html' })).daUrl, 'https://da.live/#/org/site');
    } finally {
      other.close();
    }
  });

  it('opens an existing project without replacing content and verifies its live identity', async () => {
    const directory = await project('second');
    const result = await manager.open({ mode: 'existing', directory, source: 'https://example.com/some/page' });
    assert.equal(result.url, url);
    assert.deepEqual(launch.firstCall.args[0], { directory, source: 'https://example.com/', create: false });
    assert.equal(await fs.readFile(path.join(directory, 'content/index.html'), 'utf8'), 'Keep authored content');
    const persisted = await manager.readRecord(path.join(manager.directory, 'sites', `${result.id}.json`));
    assert.equal(persisted.source, 'https://example.com/');
    assert.deepEqual(await manager.open({ id: result.id }), result);
    assert.equal(launch.callCount, 1);
    manager.close();
    sinon.assert.calledWithExactly(child.kill, 'SIGTERM');
  });

  it('lists projects from the launcher without registering the launch directory', async () => {
    const launcher = new StudioSites({ directory: root }, manager.server, {
      directory: manager.directory, launch, launcher: true,
    });
    try {
      assert.deepEqual((await launcher.list()).sites, []);
      await manager.registerCurrent();
      const { sites } = await launcher.list();
      assert.deepEqual(sites.map(({ id, current }) => ({ id, current })), [
        { id: manager.id, current: false },
      ]);
      assert.deepEqual(await launcher.open({ id: manager.id }), { url, id: manager.id });
    } finally {
      launcher.close();
    }
  });

  it('never overwrites existing folders and rejects invalid paths or credential-bearing URLs', async () => {
    await assert.rejects(manager.open({ mode: 'create', directory: manager.project.directory }), { status: 409 });
    await assert.rejects(manager.open({ mode: 'existing', directory: 'relative/path' }), { status: 400 });
    await assert.rejects(manager.open({ mode: 'existing', directory: manager.project.directory, source: 'https://user:secret@example.com/' }), { status: 400 });
    await assert.rejects(manager.open({ mode: 'existing', directory: root }), { status: 400 });
    assert.equal(launch.callCount, 0);
    assert.equal(await fs.readFile(path.join(manager.project.directory, 'content/index.html'), 'utf8'), 'Keep authored content');
  });

  it('creates new project records and serializes repeated start requests', async () => {
    const directory = path.join(root, 'new-site');
    let release;
    launch.callsFake(() => new Promise((resolve) => {
      release = resolve;
    }));
    const pending = manager.open({ mode: 'create', directory, source: '' });
    await assert.rejects(manager.open({ mode: 'create', directory }), { status: 409 });
    while (!release) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
    }
    await project('new-site');
    sessionId = crypto.createHash('sha256').update(directory).digest('hex');
    release({ url, child });
    assert.equal((await pending).id, sessionId);
    assert.equal(launch.callCount, 1);
  });

  it('keeps created files and their registry entry when startup fails so they can be reopened', async () => {
    const directory = path.join(root, 'recoverable');
    launch.callsFake(async (options, created) => {
      await project('recoverable');
      await created();
      throw Error('Import unavailable');
    });
    await assert.rejects(manager.open({ mode: 'create', directory }), /Import unavailable/);
    assert.equal(await fs.readFile(path.join(directory, 'content/index.html'), 'utf8'), 'Keep authored content');
    const entries = (await manager.list()).sites;
    assert.equal(entries.find((entry) => entry.directory === directory).running, false);
  });

  it('clones a GitHub site into the projects folder and adds starter pages when none are published', async () => {
    const github = {
      status: sinon.stub().resolves({ content: false, previewUrl: 'https://main--new-site--octo.aem.page/' }),
      clone: sinon.stub().callsFake(async (owner, repo, target) => {
        await fs.mkdir(path.join(target, 'scripts'), { recursive: true });
        await fs.mkdir(path.join(target, '.git'));
        await fs.writeFile(path.join(target, 'scripts/aem.js'), '');
      }),
    };
    const sites = new StudioSites(manager.project, manager.server, {
      directory: manager.directory, launch, github,
    });
    const target = path.join(manager.directory, 'projects', 'new-site');
    launch.callsFake(async (options) => {
      sessionId = crypto.createHash('sha256').update(options.directory).digest('hex');
      return { url, child };
    });
    try {
      await assert.rejects(sites.open({ mode: 'github', owner: 'octo', repo: 'Bad_Name' }), { status: 400 });
      const result = await sites.open({ mode: 'github', owner: 'octo', repo: 'new-site' });
      assert.equal(result.url, url);
      sinon.assert.calledWith(github.clone, 'octo', 'new-site', target);
      const real = await fs.realpath(target);
      assert.deepEqual(launch.lastCall.args[0], { directory: real, source: 'https://main--new-site--octo.aem.page/', create: false });
      assert.match(await fs.readFile(path.join(contentDirectory(real), 'index.html'), 'utf8'), /new-site/);
      await assert.rejects(sites.open({ mode: 'github', owner: 'octo', repo: 'new-site' }), { status: 409 });
      assert.equal(github.clone.callCount, 1);
    } finally {
      sites.close();
    }
  });

  it('reopens an earlier clone and falls back to starter pages when the import fails', async () => {
    const target = path.join(manager.directory, 'projects', 'imported');
    await fs.mkdir(path.join(target, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(target, 'scripts/aem.js'), '');
    await execFileAsync('git', ['init', '--quiet', target]);
    await execFileAsync('git', ['-C', target, 'remote', 'add', 'origin', 'https://github.com/octo/imported.git']);
    const github = {
      status: sinon.stub().resolves({ content: true, previewUrl: 'https://main--imported--octo.aem.page/' }),
      clone: sinon.stub().rejects(Error('must not clone again')),
    };
    const sites = new StudioSites(manager.project, manager.server, {
      directory: manager.directory, launch, github,
    });
    let attempts = 0;
    launch.callsFake(async (options) => {
      attempts += 1;
      if (attempts === 1) {
        throw Error('Unable to import site content: 404');
      }
      sessionId = crypto.createHash('sha256').update(options.directory).digest('hex');
      return { url, child };
    });
    try {
      const result = await sites.open({ mode: 'github', owner: 'octo', repo: 'imported' });
      assert.equal(result.url, url);
      assert.equal(attempts, 2);
      sinon.assert.notCalled(github.clone);
      assert.match(await fs.readFile(path.join(contentDirectory(await fs.realpath(target)), 'index.html'), 'utf8'), /imported/);
      await fs.rm(path.join(target, '.git'), { recursive: true });
      await execFileAsync('git', ['init', '--quiet', target]);
      await assert.rejects(sites.open({ mode: 'github', owner: 'octo', repo: 'imported' }), { status: 409 });
    } finally {
      sites.close();
    }
  });

  it('does not trust reused ports or remote endpoints in registry records', async () => {
    const record = await manager.registerCurrent();
    sessionId = 'another-project';
    assert.equal(await manager.online(record), false);
    const file = path.join(manager.directory, 'sites', `${manager.id}.json`);
    await fs.writeFile(file, JSON.stringify({ ...record, url: 'https://example.com/.aem/cli/studio' }));
    assert.equal((await manager.readRecord(file)).url, null);
  });

  it('stops only its owned worker if Studio shuts down during startup', async () => {
    const directory = await project('starting');
    let release;
    launch.callsFake(async (options, created, started) => {
      started(child);
      await new Promise((resolve) => {
        release = resolve;
      });
      return { url, child };
    });
    const opening = manager.open({ mode: 'existing', directory });
    while (!release) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
    }
    manager.close();
    sinon.assert.calledWithExactly(child.kill, 'SIGTERM');
    release();
    await assert.rejects(opening, { status: 503 });
  });

  it('refuses symlink registry files and directories without touching the destination', async () => {
    await manager.initialize();
    const destination = path.join(root, 'keep.json');
    await fs.writeFile(destination, 'Keep me');
    await fs.symlink(destination, path.join(manager.directory, 'sites', `${manager.id}.json`));
    await assert.rejects(manager.registerCurrent(), { status: 403 });
    assert.equal(await fs.readFile(destination, 'utf8'), 'Keep me');
    const linked = path.join(root, 'linked-registry');
    await fs.symlink(manager.directory, linked);
    const other = new StudioSites(manager.project, manager.server, { directory: linked });
    await assert.rejects(other.initialize(), { status: 403 });
  });
});
