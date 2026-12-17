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
import http from 'http';
import path from 'path';
import { gzipSync } from 'zlib';
import crypto from 'crypto';
import git from 'isomorphic-git';
import esmock from 'esmock';
import sinon from 'sinon';
import { once } from 'events';
import { UnsecuredJWT } from 'jose';
import importSiteContent, {
  readSiteSource, askSiteSource, readImportBaseline, readImportedContent, fetchImportedPage,
} from '../src/content/site-import.js';
import { resetContext } from '../src/fetch-utils.js';
import { getSiteTokenFromFile, saveSiteTokenToFile } from '../src/config/config-utils.js';
import CloneCommand from '../src/content/clone.cmd.js';
import { DaClient } from '../src/content/da-api.js';
import { createTestRoot } from './utils.js';
import { contentDirectory, stateDirectory } from '../src/content/studio-workspace.js';

const xml = (paths) => `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((value) => `<url><loc>${value}</loc></url>`).join('')}</urlset>`;
const page = (title) => `<div><h1>${title}</h1><div class="cards"><div><div><p>Editable card</p></div></div></div></div>`;

describe('Existing EDS sitemap content import', () => {
  it('ignores non-string imported file paths before reading baseline metadata', async () => {
    for (const file of [[], ['index.html'], {}, null, undefined]) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal(await readImportedContent('/not-a-project', file), null);
    }
  });
  let root;
  let server;
  let source;
  let routes;
  let requests;
  let command;
  const log = {
    info() {}, warn() {}, debug() {}, error() {}, trace() {},
  };
  const file = (name) => path.join(contentDirectory(root), name);
  const read = (name) => fs.promises.readFile(file(name), 'utf8');
  const run = () => importSiteContent({ directory: root, source, log });

  beforeEach(async () => {
    root = await createTestRoot();
    routes = new Map([
      ['/sitemap.xml', { body: xml(['/']) }],
      ['/index.plain.html', { body: page('Home') }],
    ]);
    requests = [];
    server = http.createServer((req, res) => {
      requests.push({ path: req.url, authorization: req.headers.authorization });
      const entry = routes.get(req.url);
      const resource = (typeof entry === 'function' ? entry(req) : entry) || { status: 404, body: '' };
      res.writeHead(resource.status || 200, {
        'content-type': req.url.includes('.xml') ? 'application/xml' : 'text/html',
        ...resource.headers,
      });
      res.end(resource.body);
    });
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    source = `http://127.0.0.1:${server.address().port}/`;
  });

  afterEach(async () => {
    await command?.stop();
    command = null;
    await resetContext();
    await new Promise((resolve) => {
      server.close(resolve);
    });
    sinon.restore();
    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('traverses nested, cyclic, canonical-host and gzipped sitemaps into editable local pages', async () => {
    routes.set('/sitemap.xml', { body: '<sitemapindex><sitemap><loc>https://canonical.example/maps/index.xml</loc></sitemap></sitemapindex>' });
    routes.set('/maps/index.xml', { body: '<sitemapindex><sitemap><loc>/sitemap.xml</loc></sitemap><sitemap><loc>/maps/pages.xml.gz</loc></sitemap></sitemapindex>' });
    routes.set('/maps/pages.xml.gz', {
      body: gzipSync('<s:urlset xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9"><s:url><s:loc><![CDATA[https://canonical.example/]]></s:loc></s:url><s:url><s:loc>/docs/guide?x=1&amp;y=2</s:loc></s:url><s:url><s:loc>/docs/guide.html</s:loc></s:url></s:urlset>'),
    });
    routes.set('/index.plain.html', { body: `<div><h1>Home</h1><a href="${source}docs/guide">Guide</a><script>alert(1)</script></div>` });
    routes.set('/docs/guide.plain.html', { body: page('Guide') });
    routes.set('/nav.plain.html', { body: '<div><p>Site navigation</p></div>' });
    const result = await run();
    assert.equal(result.discovered, 2);
    assert.equal(result.imported, 3);
    assert.deepEqual(result.failed, []);
    assert.match(await read('docs/guide.html'), /<body><main><div>/);
    assert.match(await read('docs/guide.html'), /class="cards"/);
    assert.match(await read('index.html'), /href="\/docs\/guide"/);
    assert.doesNotMatch(await read('index.html'), /<script/);
    assert.equal(await readSiteSource(root), source);
    assert.match(await fs.promises.readFile(path.join(root, '.gitignore'), 'utf8'), /content/);
    assert.equal(requests.filter((request) => request.path === '/sitemap.xml').length, 1);
  });

  it('fills missing pages without requesting, replacing, or deleting existing local pages', async () => {
    await run();
    const baseline = (await readImportBaseline(root, []))['index.html'];
    const edited = '<main><div><h1>My local edit</h1></div></main>';
    await fs.promises.writeFile(file('index.html'), edited);
    routes.set('/sitemap.xml', { body: xml(['/', '/new']) });
    routes.set('/new.plain.html', { body: page('New page') });
    const result = await run();
    assert.equal(result.imported, 1);
    assert.equal(result.skipped, 1);
    assert.equal(await read('index.html'), edited);
    assert.equal(requests.filter((request) => request.path === '/index.plain.html').length, 1);
    assert.match(await read('new.html'), /New page/);
    assert.equal((await readImportBaseline(root, []))['index.html'], baseline);
    assert.equal(
      (await readImportBaseline(root, []))['new.html'],
      crypto.createHash('sha256').update(await read('new.html')).digest('hex'),
    );
  });

  it('fetches current imported text without reusing a cacheable older HTTP response', async () => {
    routes.set('/index.plain.html', {
      body: page('Original heading'), headers: { 'cache-control': 'public, max-age=3600' },
    });
    await run();
    routes.set('/index.plain.html', {
      body: page('Updated heading'), headers: { 'cache-control': 'public, max-age=3600' },
    });
    assert.match(await fetchImportedPage(root, 'index.html'), /Updated heading/);
    assert.match(await read('index.html'), /Original heading/);
    assert.equal(requests.filter((request) => request.path === '/index.plain.html').length, 2);
  });

  it('recovers old import hashes from HTTP source rather than treating edited local pages as unchanged', async () => {
    await run();
    const original = await read('index.html');
    await fs.promises.writeFile(file('.aem-studio.json'), JSON.stringify({ source }));
    await fs.promises.writeFile(file('index.html'), '<main><div>Local edit</div></main>');
    const baseline = await readImportBaseline(root, ['index.html']);
    assert.equal(baseline['index.html'], crypto.createHash('sha256').update(original).digest('hex'));
    assert.match(await read('index.html'), /Local edit/);
    const count = requests.length;
    assert.deepEqual(await readImportBaseline(root, ['index.html']), baseline);
    assert.equal(requests.length, count);
    assert.equal(requests.some((request) => request.authorization), false);
  });

  it('retains the original imported HTML for edit comparisons without needing DA markup', async () => {
    await run();
    const original = await read('index.html');
    await fs.promises.writeFile(file('index.html'), '<main><div>Only my edit</div></main>');
    routes.set('/index.plain.html', { status: 503 });
    const count = requests.length;
    assert.equal(await readImportedContent(root, 'index.html'), original);
    assert.equal(requests.length, count);
    assert.equal(await readImportedContent(root, 'new.html'), null);
  });

  it('does not use a newer HTTP page as the original edit baseline', async () => {
    await run();
    const manifest = JSON.parse(await read('.aem-studio.json'));
    await fs.promises.unlink(file(`.aem-studio-baselines/${manifest.files['index.html']}.html`));
    routes.set('/index.plain.html', { body: page('Remote content changed') });
    assert.equal(await readImportedContent(root, 'index.html'), null);
    assert.match(await read('index.html'), /Home/);
  });

  it('reports failed pages and can retry them while preserving successful pages', async () => {
    routes.set('/sitemap.xml', { body: xml(['/', '/temporary']) });
    routes.set('/temporary.plain.html', { status: 503 });
    const first = await run();
    assert.equal(first.failed.length, 1);
    assert.equal(first.failed[0].file, 'temporary.html');
    routes.set('/temporary.plain.html', { body: page('Recovered') });
    const second = await run();
    assert.deepEqual(second.failed, []);
    assert.equal(second.skipped, 1);
    assert.equal(second.imported, 1);
  });

  it('ignores malformed, encoded traversal and non-page sitemap paths', async () => {
    routes.set('/sitemap.xml', { body: xml(['/', '/%2egit/config', '/a%5cb', '/image.pdf', '/bad%zz', 'http://[']) });
    const result = await run();
    assert.equal(result.discovered, 1);
    assert.equal(result.imported, 1);
    assert.equal(requests.some((request) => /config|image|bad|%/.test(request.path)), false);
  });

  it('rejects a symbolic content root before making network requests', async () => {
    const outside = path.join(root, 'outside');
    await fs.promises.mkdir(outside);
    await fs.promises.symlink(outside, file(''), 'dir');
    await assert.rejects(run(), /symbolic link/);
    assert.deepEqual(requests, []);
    assert.deepEqual(await fs.promises.readdir(outside), []);
  });

  it('never writes through nested symbolic directories', async () => {
    const outside = path.join(root, 'outside');
    await fs.promises.mkdir(outside);
    await fs.promises.mkdir(file(''));
    await fs.promises.symlink(outside, file('linked'), 'dir');
    routes.set('/sitemap.xml', { body: xml(['/', '/linked/escape']) });
    routes.set('/linked/escape.plain.html', { body: page('Do not write') });
    const result = await run();
    assert.match(result.failed[0].message, /symbolic links/);
    assert.deepEqual(await fs.promises.readdir(outside), []);
  });

  it('does not forward site credentials to a cross-origin redirect', async () => {
    routes.set('/sitemap.xml', { status: 302, headers: { location: 'https://other.example/sitemap.xml' } });
    await assert.rejects(importSiteContent({
      directory: root, source, log, siteToken: 'test-site-token',
    }), /another origin/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].authorization, 'token test-site-token');
    await assert.rejects(fs.promises.stat(file('')), { code: 'ENOENT' });
  });

  it('rejects full HTML sign-in screens rather than saving them as content', async () => {
    routes.set('/index.plain.html', { body: '<!doctype html><html><body><main><div>Sign in</div></main></body></html>' });
    await assert.rejects(run(), /No pages could be imported/);
    await assert.rejects(fs.promises.stat(file('')), { code: 'ENOENT' });
  });

  it('limits streamed HTML without a content-length header and keeps other pages', async () => {
    routes.set('/sitemap.xml', { body: xml(['/', '/oversized']) });
    routes.set('/oversized.plain.html', { body: page('x'.repeat(2 * 1024 * 1024)) });
    const result = await run();
    assert.equal(result.imported, 1);
    assert.match(result.failed[0].message, /too large/);
    await assert.rejects(fs.promises.stat(file('oversized.html')), { code: 'ENOENT' });
  });

  ['<!DOCTYPE urlset [<!ENTITY x "x">]><urlset/>', '<html>Not a sitemap</html>', '<urlset><url>'].forEach((body) => {
    it(`rejects unsupported or malformed sitemap XML: ${body.slice(0, 20)}`, async () => {
      routes.set('/sitemap.xml', { body });
      await assert.rejects(run());
      await assert.rejects(fs.promises.stat(file('')), { code: 'ENOENT' });
    });
  });

  it('gives a --url command instead of hanging when a source cannot be prompted non-interactively', async () => {
    sinon.stub(process, 'stdin').value({ isTTY: false });
    await assert.rejects(askSiteSource(), /--url https:/);
  });

  async function studio(ask = sinon.stub().resolves(source), importer = importSiteContent) {
    await git.init({ fs, dir: root, defaultBranch: 'main' });
    await fs.promises.mkdir(path.join(root, 'scripts'), { recursive: true });
    await fs.promises.mkdir(path.join(root, 'styles'), { recursive: true });
    await fs.promises.writeFile(path.join(root, 'scripts/aem.js'), '// Local runtime');
    await fs.promises.writeFile(path.join(root, 'styles/styles.css'), 'body { color: green; }');
    await fs.promises.writeFile(path.join(root, 'head.html'), '<link rel="stylesheet" href="/styles/styles.css">');
    const Up = await esmock('../src/up.cmd.js', {
      '../src/update-check.js': { checkForUpdates: async () => {} },
      '../src/content/site-import.js': { askSiteSource: ask, default: importer },
    });
    command = new Up().withDirectory(root).withStudio(true).withLiveReload(false)
      .withOpen(false)
      .withHttpPort(0);
    return command;
  }

  it('imports on first startup, serves local content/code, and reopens without another import', async () => {
    await (await studio()).withUrl(source).run();
    const base = `http://127.0.0.1:${command.project.server.port}`;
    assert.equal(await (await fetch(`${base}/scripts/aem.js`)).text(), '// Local runtime');
    assert.equal(await (await fetch(`${base}/styles/styles.css`)).text(), 'body { color: green; }');
    assert.match(await (await fetch(base)).text(), /Editable card/);
    const endpoint = `${base}/.aem/cli/studio`;
    const { token } = await (await fetch(`${endpoint}/session`)).json();
    const saved = await (await fetch(`${endpoint}/page?path=/`)).json();
    const edited = saved.html.replace('Home', 'Local document edit');
    assert.equal((await fetch(`${endpoint}/page?path=/`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-aem-studio-token': token },
      body: JSON.stringify({ html: edited, revision: saved.revision }),
    })).status, 200);
    assert.match(await (await fetch(base)).text(), /Local document edit/);
    await command.stop();
    const discoveryCount = requests.filter((request) => request.path === '/sitemap.xml').length;
    await (await studio()).run();
    assert.equal(requests.filter((request) => request.path === '/sitemap.xml').length, discoveryCount);
    assert.equal(await read('index.html'), edited);
    assert.equal(command.project.proxyUrl, source);
  });

  it('uses only sitemap HTTP requests for Studio imports, without DA clone, login, or a nested content repository', async () => {
    const clone = sinon.stub(CloneCommand.prototype, 'run').rejects(Error('DA clone must not run'));
    const daList = sinon.stub(DaClient.prototype, 'listAll').rejects(Error('DA listing must not run'));
    const daSource = sinon.stub(DaClient.prototype, 'getSource').rejects(Error('DA reads must not run'));
    await (await studio()).withUrl(source).run();
    assert.match(await read('index.html'), /Editable card/);
    sinon.assert.notCalled(clone);
    sinon.assert.notCalled(daList);
    sinon.assert.notCalled(daSource);
    for (const name of ['.git', '.da-config.json']) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(fs.promises.stat(file(name)), { code: 'ENOENT' });
    }
    await assert.rejects(fs.promises.stat(path.join(root, '.hlx/.da-token.json')), { code: 'ENOENT' });
    assert(requests.length > 1);
    assert(requests.every((request) => request.path === '/sitemap.xml'
      || request.path.endsWith('.plain.html')));
    assert(requests.every((request) => !request.authorization));
    const endpoint = `http://127.0.0.1:${command.project.server.port}/.aem/cli/studio/changes`;
    const { content: state } = await (await fetch(endpoint)).json();
    assert.equal(state.canPublish, false);
    assert.doesNotMatch(state.reason, /aem content clone/);
  });

  it('asks for a source when the repository has no origin and no local content', async () => {
    const ask = sinon.stub().resolves(source);
    await (await studio(ask)).run();
    sinon.assert.calledOnce(ask);
    assert.equal(command.project.proxyUrl, source);
    assert.match(await read('index.html'), /Home/);
  });

  it('asks for a source if the inferred EDS preview has no sitemap', async () => {
    const ask = sinon.stub().resolves(source);
    const importer = sinon.stub().callsFake((options) => {
      if (options.source !== source) {
        throw Error('HTTP 404 for /sitemap.xml');
      }
      return importSiteContent(options);
    });
    await studio(ask, importer);
    await git.addRemote({
      fs, dir: root, remote: 'origin', url: 'https://github.com/example/existing.git',
    });
    await command.run();
    sinon.assert.calledOnce(ask);
    assert.equal(importer.callCount, 2);
    assert.equal(await readSiteSource(root), source);
  });

  [
    { expired: false, protection: 'sitemap' },
    { expired: true, protection: 'sitemap' },
    { expired: false, protection: 'page' },
    { expired: false, protection: 'fragment' },
    { expired: false, protection: 'inferred sitemap' },
  ].forEach(({ expired, protection }) => {
    it(`authenticates a protected ${protection} with ${expired ? 'an expired' : 'no'} cached token and retries`, async () => {
      const ask = sinon.stub().resolves(source);
      await studio(ask, (options) => importSiteContent({ ...options, source }));
      await git.addRemote({
        fs, dir: root, remote: 'origin', url: 'https://github.com/example/protected.git',
      });
      const token = `hlxtst_${new UnsecuredJWT({ sub: 'studio-test', exp: Math.floor(Date.now() / 1000) + 3600 }).encode()}`;
      if (expired) {
        const old = `hlxtst_${new UnsecuredJWT({ sub: 'studio-test', exp: 1 }).encode()}`;
        await saveSiteTokenToFile(old, root);
      }
      const protectedSitemap = protection.includes('sitemap');
      const protectedFile = protection === 'fragment' ? 'nav.html' : 'private.html';
      routes.set('/sitemap.xml', (req) => (
        !protectedSitemap || req.headers.authorization === `token ${token}`
          ? { body: xml(protection === 'page' ? ['/', '/private'] : ['/']) } : { status: 401 }
      ));
      routes.set(protectedSitemap ? '/index.plain.html' : `/${protectedFile.slice(0, -5)}.plain.html`, (req) => (
        req.headers.authorization === `token ${token}`
          ? { body: page('Protected document') } : { status: 401 }
      ));
      const authentication = once(command, 'authentication-required');
      const startup = (protection === 'inferred sitemap' ? command : command.withUrl(source)).run();
      startup.catch(() => {});
      const [login] = await authentication;
      const redirect = await fetch(login.replace('localhost', '127.0.0.1'), { redirect: 'manual' });
      assert.equal(redirect.status, 302);
      const admin = new URL(redirect.headers.get('location'));
      assert.equal(admin.origin, 'https://admin.hlx.page');
      assert.equal(admin.pathname, '/login/example/protected/main');
      assert.equal(new URL(admin.searchParams.get('redirect_uri')).port, String(command.project.server.port));
      const endpoint = `http://127.0.0.1:${command.project.server.port}/.aem/cli/login/ack`;
      const pending = await fetch(endpoint);
      assert.match(await pending.text(), /Importing site content/);
      const callback = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://admin.hlx.page' },
        body: JSON.stringify({ state: admin.searchParams.get('state'), siteToken: token }),
      });
      assert.equal(callback.status, 200);
      await startup;
      assert.match(await read(protectedSitemap ? 'index.html' : protectedFile), /Protected document/);
      if (!protectedSitemap) {
        assert.equal(requests.filter((req) => req.path === '/index.plain.html').length, 1);
      }
      sinon.assert.notCalled(ask);
      assert.equal(await getSiteTokenFromFile(root), token);
      if (process.platform !== 'win32') {
        assert.equal((await fs.promises.stat(path.join(stateDirectory(root), '.hlx/.hlx-token'))).mode % 0o1000, 0o600);
      }
      const done = await fetch(endpoint, { redirect: 'manual' });
      assert.equal(done.headers.get('location'), '/.aem/cli/studio?path=/');
      await command.stop();
      await studio();
      const unexpected = sinon.spy();
      command.on('authentication-required', unexpected);
      await command.withImportContent(true).run();
      sinon.assert.notCalled(unexpected);
      assert.equal(requests.filter((req) => req.path === '/sitemap.xml').at(-1).authorization, `token ${token}`);
    });
  });

  it('stops the local server and removes authentication listeners when sign-in is cancelled', async () => {
    await studio();
    await git.addRemote({
      fs, dir: root, remote: 'origin', url: 'https://github.com/example/protected.git',
    });
    routes.set('/sitemap.xml', { status: 401 });
    const authentication = once(command, 'authentication-required');
    const startup = command.withUrl(source).run();
    const rejected = assert.rejects(startup, /authentication cancelled/);
    await authentication;
    const local = command.project.server;
    const { port } = local;
    await command.stop();
    await rejected;
    assert.equal(local.listenerCount('site-token'), 0);
    assert.equal(local.listenerCount('site-token-error'), 0);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
  });
});
