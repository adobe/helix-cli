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
import sinon from 'sinon';
import StudioBlocks from '../src/server/StudioBlocks.js';
import { Nock, createTestRoot } from './utils.js';

const COLLECTION_REF = '303bac5b9680e87e802262296a255f4a782888c9';
const RAW = `/adobe/aem-block-collection/${COLLECTION_REF}`;
const files = [
  'blocks/accordion/accordion.js', 'blocks/accordion/accordion.css',
  'blocks/carousel/carousel.js', 'blocks/carousel/carousel.css', 'scripts/placeholders.js',
];

describe('Studio block catalog', () => {
  let root;
  let blocks;
  let nock;

  function catalog() {
    blocks.collectionRef = COLLECTION_REF;
    blocks.catalogPromise = Promise.resolve(files.map((file) => ({
      path: file, type: 'blob', mode: '100644', ref: COLLECTION_REF,
    })));
  }

  beforeEach(async () => {
    nock = new Nock();
    root = await createTestRoot();
    await fs.mkdir(path.join(root, 'blocks/custom'), { recursive: true });
    await fs.mkdir(path.join(root, 'scripts'));
    await fs.writeFile(path.join(root, 'blocks/custom/custom.js'), 'Project code');
    await fs.writeFile(path.join(root, 'scripts/aem.js'), 'Project runtime');
    blocks = new StudioBlocks({ directory: root });
    sinon.stub(blocks, 'githubCatalog').rejects(Error('GitHub CLI not available in this test'));
  });

  afterEach(async () => {
    sinon.restore();
    await fs.rm(root, { recursive: true, force: true });
    nock.done();
  });

  it('confines every path component and retains link guards for missing destinations', async () => {
    await assert.rejects(blocks.safePath('../outside'), { status: 403 });
    await assert.rejects(blocks.safePath(`${root}-sibling/file`), { status: 403 });
    await assert.rejects(blocks.safePath('blocks/../../outside', { missing: true }), { status: 403 });
    await fs.symlink(root, path.join(root, 'blocks/linked'));
    await assert.rejects(blocks.safePath('blocks/linked/new/file', { missing: true }), { status: 403 });
    assert.equal(
      await blocks.safePath('blocks/new/_studio/sample.html', { missing: true }),
      path.join(root, 'blocks/new/_studio/sample.html'),
    );
  });

  it('discovers project blocks without network access and ignores symbolic links', async () => {
    await fs.symlink(path.join(root, 'blocks/custom'), path.join(root, 'blocks/linked'));
    assert.deepEqual((await blocks.list('project')).blocks.map((block) => block.name), ['custom']);
    const sample = await blocks.sample('custom', 'project');
    assert.equal(sample.starter, true);
    assert.match(sample.html, /class="custom"/);
  });

  it('lists the collection alongside installation status and caches the fetched catalog', async () => {
    catalog();
    await fs.mkdir(path.join(root, 'blocks/accordion'));
    await fs.writeFile(path.join(root, 'blocks/accordion/accordion.js'), 'Local accordion');
    const { blocks: entries } = await blocks.list('collection');
    assert.deepEqual(entries.map((block) => [block.name, block.installed]), [['accordion', true], ['carousel', false]]);
    await blocks.list('collection');
  });

  it('discovers the remote collection and caches its exact revision', async () => {
    nock('https://api.github.com')
      .get('/repos/adobe/aem-block-collection/git/trees/main?recursive=1')
      .reply(200, {
        sha: COLLECTION_REF,
        truncated: false,
        tree: files.map((file) => ({ path: file, type: 'blob', mode: '100644' })),
      });
    const result = await blocks.list('collection');
    assert.equal(result.collectionError, null);
    assert.deepEqual(result.blocks.map(({ name }) => name), [
      'accordion', 'carousel',
    ]);
    assert.match(result.blocks[0].sourceUrl, new RegExp(COLLECTION_REF));
    assert.strictEqual(await blocks.catalog(), await blocks.catalog());
  });

  it('uses the local authenticated GitHub catalog without an anonymous request and pins its revision', async () => {
    blocks.githubCatalog.resolves({
      sha: COLLECTION_REF,
      tree: [
        ...files.map((file) => ({ path: file, type: 'blob', mode: '100644' })),
        { path: 'blocks/linked/linked.js', type: 'blob', mode: '120000' },
      ],
    });
    const result = await blocks.list('collection');
    assert.equal(result.collectionError, null);
    assert.equal(result.collectionRef, COLLECTION_REF);
    assert.deepEqual(result.blocks.map(({ name }) => name), ['accordion', 'carousel']);
    assert.ok(result.blocks.every(({ sourceUrl }) => sourceUrl.includes(COLLECTION_REF)));
    await blocks.list('collection');
    assert.equal(blocks.githubCatalog.callCount, 1);
    await blocks.list('collection', { refresh: true });
    assert.equal(blocks.githubCatalog.callCount, 2);
    assert.equal(await fs.readFile(path.join(root, 'blocks/custom/custom.js'), 'utf8'), 'Project code');
  });

  it('keeps project blocks usable and retries when local authentication and the public API are unavailable', async () => {
    nock('https://api.github.com')
      .get('/repos/adobe/aem-block-collection/git/trees/main?recursive=1').reply(403);
    const unavailable = await blocks.list();
    assert.deepEqual(unavailable.blocks.map(({ name }) => name), ['custom']);
    assert.match(unavailable.collectionError, /403/);
    assert.equal(blocks.catalogPromise, null);
    nock('https://api.github.com')
      .get('/repos/adobe/aem-block-collection/git/trees/main?recursive=1')
      .reply(200, {
        sha: COLLECTION_REF,
        tree: files.map((file) => ({ path: file, type: 'blob', mode: '100644' })),
      });
    assert.equal((await blocks.list('collection')).blocks.length, 2);
    assert.equal(blocks.githubCatalog.callCount, 2);
  });

  it('installs shared helpers privately without overwriting the project runtime', async () => {
    catalog();
    nock('https://raw.githubusercontent.com').get(`${RAW}/blocks/carousel/carousel.js`)
      .reply(200, "import { fetchPlaceholders } from '../../scripts/placeholders.js';\nexport default function decorate() {}");
    nock('https://raw.githubusercontent.com').get(`${RAW}/scripts/placeholders.js`)
      .reply(200, "import { toCamelCase } from './aem.js';\nexport function fetchPlaceholders() {}");
    nock('https://raw.githubusercontent.com').get(`${RAW}/blocks/carousel/carousel.css`).reply(200, '.carousel { color: red; }');
    nock('https://raw.githubusercontent.com').get(`${RAW}/LICENSE`).reply(200, 'Apache License');
    await blocks.install('carousel');
    assert.match(await fs.readFile(path.join(root, 'blocks/carousel/carousel.js'), 'utf8'), /\.\/_collection\/scripts\/placeholders.js/);
    assert.match(await fs.readFile(path.join(root, 'blocks/carousel/_collection/scripts/placeholders.js'), 'utf8'), /\.\.\/\.\.\/\.\.\/\.\.\/scripts\/aem.js/);
    assert.equal(await fs.readFile(path.join(root, 'scripts/aem.js'), 'utf8'), 'Project runtime');
    assert.equal(await fs.readFile(path.join(root, 'blocks/carousel/LICENSE'), 'utf8'), 'Apache License');
    assert.equal((await blocks.list('project')).blocks.some((block) => block.name === 'carousel'), true);
    assert.equal((await fs.readdir(path.join(root, 'blocks'))).some((name) => name.startsWith('.aem-install')), false);
  });

  it('refuses replacing existing blocks and unsafe paths', async () => {
    catalog();
    await fs.mkdir(path.join(root, 'blocks/accordion'));
    await fs.writeFile(path.join(root, 'blocks/accordion/keep.txt'), 'Keep me');
    await assert.rejects(blocks.install('accordion'), { status: 409 });
    assert.equal(await fs.readFile(path.join(root, 'blocks/accordion/keep.txt'), 'utf8'), 'Keep me');
    await assert.rejects(blocks.install('../escape'), { status: 400 });
    await assert.rejects(blocks.list('other'), { status: 400 });
  });

  it('leaves no installed block after a dependency download fails', async () => {
    catalog();
    nock('https://raw.githubusercontent.com').get(`${RAW}/blocks/carousel/carousel.js`)
      .reply(200, "import '../../scripts/placeholders.js';");
    nock('https://raw.githubusercontent.com').get(`${RAW}/scripts/placeholders.js`).reply(503);
    await assert.rejects(blocks.install('carousel'), { status: 502 });
    await assert.rejects(fs.stat(path.join(root, 'blocks/carousel')), { code: 'ENOENT' });
  });

  it('uses official samples without active markup and resolves media against their origin', async () => {
    catalog();
    nock('https://main--aem-block-collection--adobe.aem.page')
      .get('/block-collection/accordion.plain.html')
      .reply(200, '<div><div class="accordion"><div><div><p id="example" onclick="bad()">Title</p></div><div><img src="/media.png"><script>bad()</script></div></div></div></div>');
    const sample = await blocks.sample('accordion', 'collection');
    assert.equal(sample.starter, false);
    assert.match(sample.html, /https:\/\/main--aem-block-collection--adobe.aem.page\/media.png/);
    assert.doesNotMatch(sample.html, /onclick|<script|id="example"/);
  });

  it('keeps project blocks usable when the catalog fails, then retries discovery', async () => {
    const original = blocks.catalog;
    blocks.catalog = async () => {
      throw new Error('Catalog unreadable');
    };
    const unavailable = await blocks.list();
    assert.deepEqual(unavailable.blocks.map(({ name }) => name), ['custom']);
    assert.match(unavailable.collectionError, /unavailable/);
    blocks.catalog = original;
    catalog();
    assert.equal((await blocks.list()).blocks.length, 3);
  });

  it('creates editable custom code and refuses overwrites and system block names', async () => {
    const created = await blocks.create('promo-banner');
    assert.equal(created.inProject, true);
    assert.match(created.editorUrl, /^vscode:\/\/file/);
    assert.match(await fs.readFile(path.join(root, 'blocks/promo-banner/promo-banner.js'), 'utf8'), /export default function decorate/);
    assert.match(await fs.readFile(path.join(root, 'blocks/promo-banner/promo-banner.css'), 'utf8'), /\.promo-banner/);
    await assert.rejects(blocks.create('promo-banner'), { status: 409 });
    await assert.rejects(blocks.create('header'), { status: 400 });
    await assert.rejects(blocks.create('../escape'), { status: 400 });
    await blocks.remove('promo-banner');
    await assert.rejects(blocks.remove('promo-banner'), { status: 404 });
    await assert.rejects(blocks.remove('footer'), { status: 409 });
  });

  it('reuses authored blocks with media and links resolved against their source page', async () => {
    await fs.mkdir(path.join(root, 'content/products'), { recursive: true });
    await fs.writeFile(path.join(root, 'content/products/index.html'), `<main><div>
      <div class="custom wide"><div><div><picture>
      <source srcset="./media_a.webp 1x, ./media_b.webp 2x, javascript:bad() 3x">
      <img src="./media_a.webp" onerror="bad()"></picture>
      <a href="./details">Details</a><script>bad()</script></div></div></div></div></main>`);
    const sample = await blocks.sample('custom', 'project');
    assert.equal(sample.from, '/products/');
    assert.match(sample.html, /src="\/products\/media_a.webp"/);
    assert.match(sample.html, /srcset="\/products\/media_a.webp 1x, \/products\/media_b.webp 2x"/);
    assert.match(sample.html, /href="\/products\/details"/);
    assert.doesNotMatch(sample.html, /onerror|javascript:|<script/);
    const result = await blocks.list('project');
    assert.deepEqual(result.blocks[0].usage, ['/products/']);
    await assert.rejects(blocks.remove('custom'), { status: 409 });
  });

  it('does not delete code imported by another block', async () => {
    await blocks.create('dependent');
    await fs.writeFile(path.join(root, 'blocks/dependent/dependent.js'), "import '../custom/custom.js';");
    await assert.rejects(blocks.remove('custom'), /depends on custom/);
    await blocks.remove('dependent');
    await blocks.remove('custom');
  });

  it('uses starter content when a collection sample is missing', async () => {
    catalog();
    nock('https://main--aem-block-collection--adobe.aem.page')
      .get('/block-collection/accordion.plain.html').reply(404);
    assert.equal((await blocks.sample('accordion', 'collection')).starter, true);
    await assert.rejects(blocks.sample('unknown', 'collection'), { status: 404 });
    await assert.rejects(blocks.sample('custom', 'other'), { status: 400 });
  });

  it('localizes collection media and keeps the original URL when an image is unavailable', async () => {
    catalog();
    const origin = 'https://main--aem-block-collection--adobe.aem.page';
    const mediaDirectory = path.join(root, 'content');
    await fs.mkdir(mediaDirectory);
    nock(origin).get('/block-collection/accordion.plain.html').reply(200, `<div class="accordion">
      <div><div><picture><source srcset="/media_abc.webp?width=750 750w, /media_abc.webp?width=1500 1500w">
      <img src="/media_abc.webp?width=750"></picture><img src="/media_def.png"></div></div></div>`);
    nock(origin).get('/media_abc.webp').reply(200, 'image bytes');
    nock(origin).get('/media_def.png').reply(404);
    const sample = await blocks.sample('accordion', 'collection', { mediaDirectory });
    assert.equal(sample.media, 2);
    assert.match(sample.html, /src=".\/media_abc.webp\?width=750"/);
    assert.match(sample.html, /srcset=".\/media_abc.webp\?width=750 750w, .\/media_abc.webp\?width=1500 1500w"/);
    assert.match(sample.html, /https:\/\/main--aem-block-collection--adobe.aem.page\/media_def.png/);
    assert.equal(await fs.readFile(path.join(mediaDirectory, 'media_abc.webp'), 'utf8'), 'image bytes');
  });

  it('ignores hidden content and symbolic links when calculating usage', async () => {
    await fs.mkdir(path.join(root, 'content/.hidden'), { recursive: true });
    await fs.writeFile(path.join(root, 'content/.hidden/secret.html'), '<main>Hidden</main>');
    await fs.symlink(path.join(root, 'blocks'), path.join(root, 'content/link'));
    assert.deepEqual((await blocks.list('project')).blocks[0].usage, []);
    await fs.rename(path.join(root, 'content'), path.join(root, 'authored'));
    await fs.symlink(path.join(root, 'authored'), path.join(root, 'content'));
    assert.deepEqual(await blocks.pages.list(), []);
  });
});
