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
import StudioBlocksUI from '../src/server/StudioBlocksUI.js';
import { Nock, createTestRoot } from './utils.js';

const NOTICE = 'Distribution license pending approval. No license grant is made.';
const JAVASCRIPT = 'export default function decorate(block) { block.dataset.canonical = "true"; }\n';

function registry() {
  const items = ['accordion', 'custom', 'header', 'footer', 'contact-form'].map((name) => ({
    name,
    title: name[0].toUpperCase() + name.slice(1),
    description: `Canonical ${name} description.`,
    type: 'registry:block',
    registryDependencies: ['foundation'],
    files: [
      ['html', `<div class="${name}"><div><div><p onclick="bad()">Question</p></div><div><p>Answer</p><a href="./guide">Read</a><script>bad()</script></div></div></div>`],
      ['css', `.${name} { color: var(--foreground); }`],
      ['js', JAVASCRIPT],
    ].map(([extension, content]) => ({
      path: `blocks/${name}/${name}.${extension}`, content,
    })),
  }));
  items.unshift({
    name: 'foundation',
    type: 'registry:style',
    files: [
      { path: 'styles/tokens.css', content: ':root { --foreground: #20201e; } :root[data-theme="dark"] { --foreground: white; }' },
      { path: 'styles/base.css', content: 'body { color: var(--foreground); } button { font: inherit; }' },
    ],
  });
  return { name: 'blocks-ui', items };
}

describe('Blocks UI reuse in AEM Studio', () => {
  let root;
  let blocks;
  let nock;

  function published(data = registry()) {
    nock('https://gargadobe.github.io').get('/blocks-ui/r/registry.json').reply(200, data);
  }

  function license(status = 200) {
    nock('https://raw.githubusercontent.com').get('/gargadobe/blocks-ui/main/LICENSE').reply(status, NOTICE);
  }

  async function localSource() {
    const source = path.join(root, 'source');
    const data = registry();
    const entries = [
      ['dist/r/registry.json', JSON.stringify(data)],
      ['LICENSE', NOTICE],
      ...data.items.flatMap((item) => item.files.map((file) => [file.path, file.content])),
    ];
    await Promise.all(entries.map(async ([file, content]) => {
      await fs.mkdir(path.dirname(path.join(source, file)), { recursive: true });
      await fs.writeFile(path.join(source, file), content);
    }));
    blocks.blocksUI = new StudioBlocksUI(source);
    return source;
  }

  beforeEach(async () => {
    nock = new Nock();
    root = await createTestRoot();
    await fs.mkdir(path.join(root, 'blocks/custom'), { recursive: true });
    await fs.mkdir(path.join(root, 'scripts'));
    await fs.writeFile(path.join(root, 'blocks/custom/custom.js'), 'Keep project block');
    await fs.writeFile(path.join(root, 'scripts/aem.js'), 'Keep AEM runtime');
    blocks = new StudioBlocks({ directory: root });
    blocks.blocksUI = new StudioBlocksUI(null);
  });

  afterEach(async () => {
    sinon.restore();
    await fs.rm(root, { recursive: true, force: true });
    nock.done();
  });

  it('loads the library only on explicit selection and reports same-name conflicts', async () => {
    await blocks.list();
    published();
    const result = await blocks.list('blocks-ui');
    assert.deepEqual(result.blocks.map(({ name }) => name), ['accordion', 'custom']);
    assert.equal(result.blocks[0].inProject, false);
    assert.equal(result.blocks[0].exampleUrl, 'https://gargadobe.github.io/blocks-ui/previews/accordion/');
    assert.match(result.blocks[1].conflict, /never overwritten/);
    assert.equal(result.blocks[1].inProject, false);
    assert.equal((await blocks.list('project')).blocks[0].origin, 'project');
  });

  it('installs canonical source privately, retains the license, and reuses samples offline', async () => {
    published();
    license();
    const installed = await blocks.install('accordion', 'blocks-ui');
    assert.equal(installed.origin, 'blocks-ui');
    assert.equal(installed.title, 'Accordion');
    assert.equal(installed.sampleSource, 'blocks-ui');
    const directory = path.join(root, 'blocks/accordion');
    assert.equal(await fs.readFile(path.join(directory, '_blocks-ui/canonical.js'), 'utf8'), JAVASCRIPT);
    assert.match(await fs.readFile(path.join(directory, 'accordion.js'), 'utf8'), /_blocks-ui\/canonical.js/);
    assert.match(await fs.readFile(path.join(directory, '_blocks-ui/tokens.css'), 'utf8'), /\.blocks-ui-root\[data-theme="dark"\]/);
    assert.doesNotMatch(await fs.readFile(path.join(directory, '_blocks-ui/tokens.css'), 'utf8'), /:root/);
    assert.equal(await fs.readFile(path.join(directory, 'LICENSE.blocks-ui'), 'utf8'), NOTICE);
    assert.equal(await fs.readFile(path.join(root, 'scripts/aem.js'), 'utf8'), 'Keep AEM runtime');
    await assert.rejects(fs.stat(path.join(root, 'styles')), { code: 'ENOENT' });
    const record = JSON.parse(await fs.readFile(path.join(directory, '.aem-blocks-ui.json')));
    assert.match(record.hashes['blocks/accordion/accordion.js'], /^[0-9a-f]{64}$/);
    blocks.blocksUI.registry = async () => {
      throw new Error('Offline');
    };
    const sample = await blocks.sample('accordion', 'blocks-ui');
    assert.equal(sample.source, 'blocks-ui');
    assert.match(sample.html, /Question/);
    assert.match(sample.html, /https:\/\/gargadobe.github.io\/blocks-ui\/previews\/accordion\/guide/);
    assert.doesNotMatch(sample.html, /onclick|<script/);
    const offline = await blocks.list('blocks-ui');
    assert.deepEqual(offline.blocks.map(({ name }) => name), ['accordion']);
    assert.equal(offline.blocks[0].description, 'Canonical accordion description.');
    assert.match(offline.collectionError, /Offline/);
    assert.equal((await blocks.list('project')).blocks.find(({ name }) => name === 'accordion').origin, 'blocks-ui');
  });

  it('reads current local source files rather than stale registry contents', async () => {
    const source = await localSource();
    await fs.writeFile(path.join(source, 'blocks/accordion/accordion.js'), '// Local edit\nexport default function decorate() {}');
    await blocks.install('accordion', 'blocks-ui');
    assert.match(await fs.readFile(path.join(root, 'blocks/accordion/_blocks-ui/canonical.js'), 'utf8'), /^\/\/ Local edit/);
    const record = JSON.parse(await fs.readFile(path.join(root, 'blocks/accordion/.aem-blocks-ui.json')));
    assert.equal(record.source, 'local-checkout');
  });

  it('rejects project collisions, reserved blocks and unsafe install sources', async () => {
    await assert.rejects(blocks.install('custom', 'blocks-ui'), { status: 409 });
    assert.equal(await fs.readFile(path.join(root, 'blocks/custom/custom.js'), 'utf8'), 'Keep project block');
    published();
    await assert.rejects(blocks.install('header', 'blocks-ui'), { status: 404 });
    await assert.rejects(blocks.install('../escape', 'blocks-ui'), { status: 400 });
    await assert.rejects(blocks.install('accordion', 'https://other.example'), { status: 400 });
  });

  it('rejects unexpected file paths and unsupported dependencies before writing', async () => {
    const data = registry();
    data.items[1].files[0].path = '../outside.html';
    published(data);
    await assert.rejects(blocks.install('accordion', 'blocks-ui'), { status: 502 });
    data.items[1].files[0].path = 'blocks/accordion/accordion.html';
    data.items[1].registryDependencies = ['unknown-helper'];
    blocks.blocksUI.pending = Promise.resolve(data);
    await assert.rejects(blocks.install('accordion', 'blocks-ui'), { status: 502 });
    await assert.rejects(fs.stat(path.join(root, 'blocks/accordion')), { code: 'ENOENT' });
  });

  it('keeps project discovery available during a registry outage and retries failures', async () => {
    nock('https://gargadobe.github.io').get('/blocks-ui/r/registry.json').reply(503);
    const result = await blocks.list('blocks-ui');
    assert.match(result.collectionError, /503/);
    assert.deepEqual((await blocks.list('project')).blocks.map(({ name }) => name), ['custom']);
    published();
    assert.equal((await blocks.list('blocks-ui')).blocks.length, 2);
  });

  it('rejects duplicate entries and local symbolic links without leaving installed code', async () => {
    const data = registry();
    data.items.push(data.items[1]);
    published(data);
    await assert.rejects(blocks.blocksUI.entries(), { status: 502 });
    data.items.pop();
    data.items[1].name = 123;
    published(data);
    await assert.rejects(blocks.blocksUI.entries(), { status: 502 });
    const source = await localSource();
    const file = path.join(source, 'blocks/accordion/accordion.js');
    await fs.unlink(file);
    await fs.symlink(path.join(root, 'scripts/aem.js'), file);
    await assert.rejects(blocks.install('accordion', 'blocks-ui'), { status: 502 });
    await assert.rejects(fs.stat(path.join(root, 'blocks/accordion')), { code: 'ENOENT' });
  });

  it('rolls back a partially written installation and never installs without a license notice', async () => {
    published();
    license(503);
    await assert.rejects(blocks.install('accordion', 'blocks-ui'), { status: 502 });
    await assert.rejects(fs.stat(path.join(root, 'blocks/accordion')), { code: 'ENOENT' });
    license();
    const write = fs.writeFile;
    sinon.stub(fs, 'writeFile').callsFake(async (file, ...args) => {
      if (file.endsWith('adapter.js')) {
        throw new Error('Disk full');
      }
      return write(file, ...args);
    });
    await assert.rejects(blocks.install('accordion', 'blocks-ui'), /Disk full/);
    await assert.rejects(fs.stat(path.join(root, 'blocks/accordion')), { code: 'ENOENT' });
  });
});
