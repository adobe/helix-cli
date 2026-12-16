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
import StudioBlocks from '../src/server/StudioBlocks.js';
import StudioDrafts, { renameClasses, renameTokens } from '../src/server/StudioDrafts.js';
import { createTestRoot } from './utils.js';

describe('Studio drawn block versions', () => {
  let root;
  let drafts;

  const block = (name, title = 'Launch') => Promise.all([
    fs.outputFile(path.join(root, `blocks/${name}/${name}.js`), `import { x } from '../${name}/util.js';\nexport default function decorate(block) { block.classList.add('${name}-ready'); }\n`),
    fs.outputFile(path.join(root, `blocks/${name}/${name}.css`), `.${name} { display: grid; }\n.${name} .${name}-title { font-size: 2rem; }\n.${name}tion { color: red; }\n`),
    fs.outputFile(path.join(root, `blocks/${name}/_studio/sample.html`), `<div class="${name} wide"><div><div><h2 class="${name}-title">${title} the ${name} today</h2></div></div></div>`),
  ]);
  const read = (file) => fs.readFile(path.join(root, file), 'utf8');

  beforeEach(async () => {
    root = await createTestRoot();
    drafts = new StudioDrafts({ directory: root }, new StudioBlocks({ directory: root }));
  });

  afterEach(async () => {
    await fs.remove(root);
  });

  it('refuses to write draft metadata through a linked intermediate folder', async () => {
    await block('promo');
    const outside = path.join(root, 'external');
    await fs.move(path.join(root, 'blocks/promo/_studio'), outside);
    await fs.symlink(outside, path.join(root, 'blocks/promo/_studio'));
    await assert.rejects(drafts.start('promo'), { status: 403 });
    assert.equal(await fs.pathExists(path.join(outside, 'draft.json')), false);
  });

  it('renames block identifiers without touching longer names or visible text', () => {
    assert.equal(
      renameTokens(".promo .promo-title, .promotion, .x-promo { } import '../promo/promo.js'", 'promo', 'promo-v2'),
      ".promo-v2 .promo-v2-title, .promotion, .x-promo { } import '../promo-v2/promo-v2.js'",
    );
    assert.equal(renameTokens('.promo-v2 .promo-v2-title .promo-v20', 'promo-v2', 'promo'), '.promo .promo-title .promo-v20');
    assert.equal(
      renameClasses('<div class="promo wide"><p class=\'promo-title\'>Get a promo code</p></div>', 'promo', 'promo-v2'),
      '<div class="promo-v2 wide"><p class=\'promo-v2-title\'>Get a promo code</p></div>',
    );
  });

  it('copies a version, keeps every version until one is accepted, then deletes the rest', async () => {
    await block('promo');
    await drafts.start('promo');
    assert.ok(drafts.hidden('promo'));
    const second = await drafts.branch('promo', 'promo');
    assert.equal(second, 'promo-v2');
    assert.ok(drafts.hidden('promo-v2'));
    assert.match(await read('blocks/promo-v2/promo-v2.css'), /^\.promo-v2 \{ display: grid; \}\n\.promo-v2 \.promo-v2-title/);
    assert.match(await read('blocks/promo-v2/promo-v2.css'), /\.promotion/);
    assert.match(await read('blocks/promo-v2/promo-v2.js'), /'\.\.\/promo-v2\/util\.js'.*\n.*'promo-v2-ready'/);
    assert.equal(
      await read('blocks/promo-v2/_studio/sample.html'),
      '<div class="promo-v2 wide"><div><div><h2 class="promo-v2-title">Launch the promo today</h2></div></div></div>',
    );
    // The original stays exactly as it was.
    assert.match(await read('blocks/promo/promo.css'), /^\.promo \{/);

    // The agent changes version 2; version 3 starts from version 2.
    await fs.writeFile(path.join(root, 'blocks/promo-v2/promo-v2.css'), '.promo-v2 { display: flex; }\n.promo-v2 .promo-v2-title { font-size: 3rem; }\n');
    assert.equal(await drafts.branch('promo', 'promo-v2'), 'promo-v3');
    assert.match(await read('blocks/promo-v3/promo-v3.css'), /\.promo-v3 \{ display: flex; \}/);
    assert.deepEqual((await drafts.describe('promo')).versions, [
      { name: 'promo', label: 'Original', ready: true },
      { name: 'promo-v2', label: 'Version 2', ready: true },
      { name: 'promo-v3', label: 'Version 3', ready: true },
    ]);

    const result = await drafts.accept('promo', 'promo-v2');
    assert.deepEqual(result, {
      name: 'promo', accepted: true, version: 'promo-v2', discarded: 2,
    });
    assert.equal(await read('blocks/promo/promo.css'), '.promo { display: flex; }\n.promo .promo-title { font-size: 3rem; }\n');
    assert.match(await read('blocks/promo/promo.js'), /'\.\.\/promo\/util\.js'.*\n.*'promo-ready'/);
    assert.equal(
      await read('blocks/promo/_studio/sample.html'),
      '<div class="promo wide"><div><div><h2 class="promo-title">Launch the promo today</h2></div></div></div>',
    );
    assert.deepEqual((await fs.readdir(path.join(root, 'blocks'))).sort(), ['promo']);
    assert.equal(drafts.hidden('promo'), false);
    await assert.rejects(drafts.describe('promo'), { status: 404 });
  });

  it('accepts the original and discards every modified version', async () => {
    await block('promo');
    await drafts.start('promo');
    await drafts.branch('promo', 'promo');
    await drafts.accept('promo', 'promo');
    assert.deepEqual(await fs.readdir(path.join(root, 'blocks')), ['promo']);
    assert.match(await read('blocks/promo/promo.css'), /^\.promo \{ display: grid; \}/);
  });

  it('restores drafts waiting for review after Studio restarts', async () => {
    await block('promo');
    await block('teaser');
    await drafts.start('promo');
    await drafts.branch('promo', 'promo');
    assert.ok(await fs.pathExists(path.join(root, 'blocks/promo/_studio/draft.json')));
    assert.equal(await fs.pathExists(path.join(root, 'blocks/promo-v2/_studio/draft.json')), false);

    const restarted = new StudioDrafts({ directory: root }, new StudioBlocks({ directory: root }));
    const restored = (await restarted.list())
      .map(({ name, versions }) => [name, versions.map((version) => version.name)]);
    assert.deepEqual(restored, [['promo', ['promo', 'promo-v2']]]);
    assert.ok(restarted.hidden('promo-v2'));
    assert.equal(restarted.hidden('teaser'), false);
    await restarted.accept('promo', 'promo-v2');
    assert.equal(await fs.pathExists(path.join(root, 'blocks/promo/_studio/draft.json')), false);
    const again = new StudioDrafts({ directory: root }, new StudioBlocks({ directory: root }));
    assert.deepEqual(await again.list(), []);
  });

  it('discards all versions and skips names that are already taken', async () => {
    await block('promo');
    await block('promo-v2');
    await drafts.start('promo');
    assert.equal(await drafts.branch('promo', 'promo'), 'promo-v3');
    const result = await drafts.discard('promo');
    assert.deepEqual(result, { name: 'promo', discarded: true, versions: 2 });
    assert.deepEqual(await fs.readdir(path.join(root, 'blocks')), ['promo-v2']);
  });

  it('rejects unknown versions, unfinished versions and drops versions that could not start', async () => {
    await drafts.start('teaser');
    await fs.outputFile(path.join(root, 'blocks/teaser/teaser.css'), '.teaser {}\n');
    await assert.rejects(drafts.branch('teaser', 'teaser'), { status: 409 });
    await assert.rejects(drafts.branch('teaser', 'other'), { status: 400 });
    await assert.rejects(drafts.branch('missing', 'missing'), { status: 404 });
    await fs.outputFile(path.join(root, 'blocks/teaser/teaser.js'), 'export default function decorate() {}\n');
    const version = await drafts.branch('teaser', 'teaser');
    await assert.rejects(drafts.accept('teaser', 'teaser-v9'), { status: 400 });
    await drafts.drop('teaser', version);
    assert.equal(await fs.pathExists(path.join(root, `blocks/${version}`)), false);
    assert.deepEqual((await drafts.describe('teaser')).versions.map(({ name }) => name), ['teaser']);
  });
});
