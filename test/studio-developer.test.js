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
import StudioDeveloper from '../src/server/StudioDeveloper.js';
import StudioPages from '../src/server/StudioPages.js';
import { Nock, createTestRoot } from './utils.js';

const ORIGIN = 'https://main--public-site--public-org.aem.page';
const ROWS = [
  { path: '/first', title: 'First page', category: 'News' },
  { path: '/second', title: 'Second page', category: 'News' },
  { path: '/third', title: 'Third page', category: 'Products' },
];

describe('Studio developer tools', () => {
  let root;
  let project;
  let developer;
  let nock;

  async function write(name, value) {
    const target = path.join(root, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, typeof value === 'string' ? value : JSON.stringify(value));
  }

  function indexReply(body = {
    data: ROWS, offset: 0, limit: 3, total: 3,
  }, query = { offset: '0', limit: '50' }) {
    return nock(ORIGIN).get('/query-index.json').query(query).reply(200, body);
  }

  beforeEach(async () => {
    nock = new Nock();
    root = await createTestRoot();
    project = { directory: root };
    developer = new StudioDeveloper(project, new StudioPages(project));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
    nock.done();
  });

  it('reports absent configuration without inventing a site, Git mapping or remote validation', async () => {
    project.org = 'an-org';
    project.site = 'a-site';
    const report = await developer.configuration();
    assert.equal(report.source.status, 'missing');
    assert.equal(report.source.url, null);
    assert.equal(report.configurationMode.kind, 'undetermined');
    assert.equal(report.configurationMode.remoteValidated, false);
    assert.equal(report.connections.code.repository, null);
    assert.equal(report.connections.site.org, 'an-org');
    assert.match(report.checks.find(({ title }) => title === 'Remote configuration mode undetermined').detail, /do not establish/);
    assert.match(report.checks.find(({ title }) => title === 'Remote site source unavailable').detail, /--url/);
    assert(report.links.every(({ url }) => new URL(url).hostname.endsWith('aem.live')));
    await assert.rejects(developer.index(), { status: 409 });
  });

  it('exposes only allowlisted identifiers, never raw config, credentials or local paths', async () => {
    await write('package.json', { name: 'local-example', token: 'PACKAGE_SECRET' });
    await write('.git/config', '[remote "origin"]\n url = https://user:GIT_SECRET@github.com/code-owner/code-repo.git\n');
    await write('content/.da-config.json', {
      org: 'Content-Org',
      site: 'Content-Site',
      token: 'DA_SECRET',
      rootPath: '/Users/private/person',
      daAdmin: 'https://user:ADMIN_SECRET@admin.da.live?token=TOKEN_SECRET',
      synced: { '/secret': { personalPath: '/Users/private/person' } },
    });
    await write('content/.aem-studio.json', {
      source: `${ORIGIN}/private-path?token=IMPORT_SECRET`,
      pages: [{ secret: 'MANIFEST_SECRET' }],
    });
    await write('fstab.yaml', 'mountpoints:\n  /: https://secret.example/private?token=MOUNT_SECRET\n');
    await write('helix-query.yaml', 'secret: INDEX_SECRET');
    const report = await developer.configuration();
    const serialized = JSON.stringify(report);
    assert.equal(report.configurationMode.kind, 'legacy-local');
    assert.equal(report.connections.code.repository, 'code-owner/code-repo');
    assert.equal(report.connections.code.url, 'https://github.com/code-owner/code-repo');
    assert.equal(report.connections.content.org, 'content-org');
    assert.equal(report.connections.content.site, 'content-site');
    assert.equal(report.source.url, ORIGIN);
    assert.equal(report.source.kind, 'imported');
    assert(!serialized.includes(root));
    assert(!serialized.includes('/Users/'));
    assert(!serialized.includes('SECRET'));
    assert(!serialized.includes('private-path'));
    assert.match(report.checks.find(({ title }) => title === 'Local index definitions').detail, /not been semantically validated/);
  });

  it('recognizes legacy DA keys independently from the SSH code repository', async () => {
    await write('.git/config', '[core]\n bare = false\n[remote "origin"]\n url = git@github.com:code-owner/code-repo.git\n[branch "main"]\n remote = origin\n');
    await write('content/.da-config.json', { owner: 'da-org', repo: 'da-site' });
    const report = await developer.configuration();
    assert.equal(report.connections.code.repository, 'code-owner/code-repo');
    assert.equal(report.connections.content.org, 'da-org');
    assert.equal(report.connections.content.site, 'da-site');
    assert.equal(report.source.url, null);
  });

  it('does not expose local or unknown Git remotes or invalid content identifiers', async () => {
    await write('.git/config', '[remote "origin"]\n url = /Users/private/code\n');
    await write('content/.da-config.json', { org: '../secret', site: 'https://secret.example' });
    const report = await developer.configuration();
    assert.equal(report.connections.code.kind, 'git');
    assert.equal(report.connections.code.repository, null);
    assert.equal(report.connections.content.org, null);
    assert.equal(report.connections.content.site, null);
    assert(report.checks.some(({ title }) => title === 'Invalid local DA destination'));
    assert(!JSON.stringify(report).includes('/Users/'));
  });

  it('uses the configured source before import metadata, stripping paths and query secrets', async () => {
    project.proxyUrl = `${ORIGIN}/private?token=CONFIG_SECRET`;
    await write('content/.aem-studio.json', { source: 'https://other.example' });
    const report = await developer.configuration();
    assert.deepEqual(report.source, { url: ORIGIN, kind: 'configured', status: 'available' });
    indexReply();
    assert.equal((await developer.index()).rows.length, 3);
  });

  it('rejects credentials in a configured origin without falling back to another source', async () => {
    project.proxyUrl = 'https://user:PASSWORD_SECRET@example.com/';
    await write('content/.aem-studio.json', { source: ORIGIN });
    assert.equal((await developer.configuration()).source.status, 'invalid');
    await assert.rejects(developer.index(), { status: 409 });
  });

  it('skips linked configuration files and linked content directories', async () => {
    await write('outside/config', { source: ORIGIN, token: 'OUTSIDE_SECRET' });
    await fs.mkdir(path.join(root, 'content'));
    await fs.symlink(path.join(root, 'outside/config'), path.join(root, 'content/.aem-studio.json'));
    let report = await developer.configuration();
    assert.equal(report.source.status, 'invalid');
    assert.equal(report.project.files.find(({ name }) => name === 'content/.aem-studio.json').status, 'unsafe');
    await assert.rejects(developer.index(), { status: 409 });
    await fs.rm(path.join(root, 'content'), { recursive: true });
    await fs.symlink(path.join(root, 'outside'), path.join(root, 'content'));
    report = await developer.configuration();
    assert.equal(report.project.files.find(({ name }) => name === 'content/.da-config.json').status, 'unsafe');
    assert(!JSON.stringify(report).includes('OUTSIDE_SECRET'));
  });

  it('bounds local configuration reads and handles malformed import JSON', async () => {
    await write('fstab.yaml', 's'.repeat(256 * 1024 + 1));
    await write('content/.aem-studio.json', '{invalid');
    const report = await developer.configuration();
    assert.equal(report.project.files.find(({ name }) => name === 'fstab.yaml').status, 'too-large');
    assert.equal(report.source.status, 'invalid');
    assert.equal(report.configurationMode.kind, 'undetermined');
    assert(report.checks.some(({ title }) => title === 'fstab.yaml was not inspected'));
  });

  it('rejects arbitrary origins, traversal, encoding and query injection before fetching', async () => {
    project.proxyUrl = ORIGIN;
    const paths = [
      'https://elsewhere.example/index.json', '//elsewhere.example/index.json',
      '/foo/../index.json', '/./index.json', '/%2e%2e/index.json',
      '/%252e%252e/index.json', '/a%2fb.json', '/foo\\bar.json',
      '/query-index.json?limit=999', '/query-index.json#part',
      '/user:password@index.json', '/foo//bar.json', '/index.html', '/.private.json',
      '/query-index.json\n', null, {},
    ];
    await Promise.all(paths.map((value) => {
      const request = developer.index({ path: value });
      return assert.rejects(request, { status: 400 });
    }));
  });

  it('paginates a complete index locally when upstream returns the whole sheet', async () => {
    await write('content/.aem-studio.json', { source: ORIGIN });
    indexReply(undefined, { offset: '1', limit: '1' });
    const result = await developer.index({ offset: '1', limit: '1' });
    assert.deepEqual(result.rows, [ROWS[1]]);
    assert.deepEqual(result.columns, ['path', 'title', 'category']);
    assert.equal(result.offset, 1);
    assert.equal(result.limit, 1);
    assert.equal(result.total, 3);
    assert.equal(result.complete, true);
    assert.equal(result.partition, 'live');
    assert.match(result.note, /including on aem.page/);
    assert.match(result.note, /Drafts are not included/);
  });

  it('preserves upstream pagination instead of treating a page as the full index', async () => {
    project.proxyUrl = ORIGIN;
    indexReply({
      data: [ROWS[2]], offset: 2, limit: 1, total: 20,
    }, { offset: '2', limit: '1' });
    const result = await developer.index({ offset: 2, limit: 1 });
    assert.deepEqual(result.rows, [ROWS[2]]);
    assert.equal(result.total, 20);
    assert.equal(result.complete, false);
    assert.deepEqual(result.upstream, {
      offset: 2, limit: 1, total: 20, returned: 1, loaded: 1,
    });
    assert.match(result.note, /not a complete index/);
  });

  it('filters a complete loaded sheet case-insensitively and paginates matching rows', async () => {
    project.proxyUrl = ORIGIN;
    indexReply(undefined, { offset: '0', limit: '1000' });
    const result = await developer.index({ query: 'NEWS', offset: 1, limit: 1 });
    assert.deepEqual(result.rows, [ROWS[1]]);
    assert.equal(result.total, 2);
    assert.equal(result.matchedInWindow, 2);
    assert.equal(result.filterScope, 'loaded-window');
  });

  it('does not claim complete filtered totals for partial or unverified upstream data', async () => {
    project.proxyUrl = ORIGIN;
    indexReply({
      data: [ROWS[0]], offset: 0, limit: 1, total: 50,
    }, { offset: '0', limit: '1000' });
    const result = await developer.index({ query: 'news' });
    assert.equal(result.total, null);
    assert.equal(result.matchedInWindow, 1);
    assert.equal(result.upstream.total, 50);
    assert.equal(result.complete, false);
    indexReply({ data: ROWS });
    const unverified = await developer.index();
    assert.equal(unverified.total, null);
    assert.equal(unverified.complete, false);
  });

  it('caps the search snapshot even when upstream ignores its requested limit', async () => {
    project.proxyUrl = ORIGIN;
    const data = Array.from({ length: 1001 }, (_, index) => ({ title: `Page ${index}` }));
    indexReply({
      data, offset: 0, limit: 1001, total: 1001,
    }, { offset: '0', limit: '1000' });
    const result = await developer.index({ query: 'page', offset: 999, limit: 50 });
    assert.deepEqual(result.rows, [{ title: 'Page 999' }]);
    assert.equal(result.upstream.returned, 1001);
    assert.equal(result.upstream.loaded, 1000);
    assert.equal(result.matchedInWindow, 1000);
    assert.equal(result.total, null);
    assert.equal(result.complete, false);
  });

  it('bounds result limits, accepts relative paths, and validates pagination and query values', async () => {
    project.proxyUrl = ORIGIN;
    indexReply(undefined, { offset: '0', limit: '200' });
    assert.equal((await developer.index({ path: 'query-index.json', limit: 9999 })).limit, 200);
    await Promise.all([
      { offset: -1 }, { offset: 1.1 }, { offset: 'Infinity' }, { offset: [] },
      { limit: '1&token=secret' }, { query: {} }, { query: 'x'.repeat(201) }, { sheet: '../secret' },
    ].map((options) => assert.rejects(developer.index(options), { status: 400 })));
  });

  it('selects named multi-sheet responses without allowing arbitrary property lookup', async () => {
    project.proxyUrl = ORIGIN;
    const multi = {
      ':type': 'multi-sheet',
      ':names': ['default', 'products'],
      default: { data: ROWS.slice(0, 2), total: 2 },
      products: { data: [ROWS[2]], total: 1 },
    };
    indexReply(multi);
    const result = await developer.index({ sheet: 'products' });
    assert.deepEqual(result.rows, [ROWS[2]]);
    assert.equal(result.sheet, 'products');
    assert.deepEqual(result.sheets, ['default', 'products']);
    indexReply(multi);
    await assert.rejects(developer.index({ sheet: 'constructor' }), { status: 400 });
  });

  it('rejects cross-origin and credentialed redirects without requesting their destinations', async () => {
    project.proxyUrl = ORIGIN;
    nock(ORIGIN).get('/query-index.json').query(true)
      .reply(302, '', { location: 'https://evil.example/steal.json' });
    await assert.rejects(developer.index(), { status: 502 });
    nock(ORIGIN).get('/query-index.json').query(true)
      .reply(302, '', { location: `https://user:SECRET@${new URL(ORIGIN).host}/next.json` });
    await assert.rejects(developer.index(), { status: 502 });
  });

  it('rejects traversal and query injection in redirects', async () => {
    project.proxyUrl = ORIGIN;
    nock(ORIGIN).get('/query-index.json').query(true)
      .reply(302, '', { location: '/a/../query-index.json' });
    await assert.rejects(developer.index(), { status: 502 });
    nock(ORIGIN).get('/query-index.json').query(true)
      .reply(302, '', { location: '/query-index.json?token=SECRET' });
    await assert.rejects(developer.index(), { status: 502 });
  });

  it('follows a safe same-origin JSON redirect and never forwards project authentication', async () => {
    project.proxyUrl = ORIGIN;
    project.siteToken = 'DO_NOT_FORWARD';
    nock(ORIGIN, { badheaders: ['authorization', 'cookie'] }).get('/query-index.json').query(true)
      .reply(302, '', { location: '/alternate.json' });
    nock(ORIGIN, { badheaders: ['authorization', 'cookie'] }).get('/alternate.json')
      .reply(200, { data: ROWS, total: 3 });
    assert.deepEqual((await developer.index()).rows, ROWS);
  });

  it('explains unavailable, malformed and unsupported public responses without exposing bodies', async () => {
    project.proxyUrl = ORIGIN;
    nock(ORIGIN).get('/query-index.json').query(true).reply(403, 'PRIVATE_SECRET');
    await assert.rejects(developer.index(), (error) => error.status === 502
      && !error.message.includes('PRIVATE_SECRET') && /403/.test(error.message));
    indexReply('<html>PRIVATE_SECRET</html>');
    await assert.rejects(developer.index(), /did not return valid JSON/);
    indexReply({ unexpected: 'PRIVATE_SECRET' });
    await assert.rejects(developer.index(), /Unsupported index JSON/);
    indexReply({ data: ['invalid row'] });
    await assert.rejects(developer.index(), /Unsupported index rows/);
  });

  it('bounds response bodies both with and without a Content-Length header', async () => {
    project.proxyUrl = ORIGIN;
    nock(ORIGIN).get('/query-index.json').query(true)
      .reply(200, 'too large', { 'content-length': String(2 * 1024 * 1024 + 1) });
    await assert.rejects(developer.index(), /2 MiB response limit/);
    indexReply(`{"data":[],"padding":"${'x'.repeat(2 * 1024 * 1024)}"}`);
    await assert.rejects(developer.index(), /2 MiB response limit/);
  });
});
