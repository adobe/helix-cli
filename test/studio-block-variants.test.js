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
import { randomUUID } from 'crypto';
import sinon from 'sinon';
import StudioBlockVariants from '../src/server/StudioBlockVariants.js';

describe('Studio isolated block variants', () => {
  let root;
  let variants;
  let agent;
  let workbench;
  let previousHome;
  const sample = {
    name: 'cards',
    page: '/news',
    index: 1,
    variants: ['compact'],
    html: '<div class="cards compact"><div><div>News</div></div></div>',
  };
  const write = async (file, data) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, data);
  };
  const canonical = (extension) => path.join(root, 'project/blocks/cards', `cards.${extension}`);
  const alternative = (id, extension, source = 'files') => path.join(variants.folder(id), source, 'blocks/cards', `cards.${extension}`);
  async function generate() {
    return (await variants.generate({ ...sample, prompt: '  Editorial split  ' })).experiment;
  }
  async function ready() {
    const record = await generate();
    await write(alternative(record.id, 'css'), '.cards { color: red; }');
    agent.events.push({ type: 'turn', experiment: record.id, stopReason: 'end_turn' });
    return variants.refresh(record);
  }
  async function applyBody(record, source = 'files') {
    const { currentRevision } = await variants.list('cards');
    return {
      confirm: true,
      source,
      currentRevision,
      revision: source === 'original' ? record.baseRevision : record.revision,
    };
  }
  beforeEach(async () => {
    root = path.resolve('test', `.studio-variants-${randomUUID()}`);
    previousHome = process.env.AEM_STUDIO_HOME;
    process.env.AEM_STUDIO_HOME = path.join(root, 'home');
    await write(canonical('js'), 'export default function decorate() {}\n');
    await write(canonical('css'), '.cards { color: black; }\n');
    agent = { state: 'ready', events: [], send: sinon.stub().returns({ state: 'working' }) };
    workbench = {
      resolve: sinon.stub().callsFake(async (body) => ({ ...sample, ...body })),
      renderSample: sinon.stub().callsFake(async (body, options) => ({ body, options })),
    };
    variants = new StudioBlockVariants({ directory: path.join(root, 'project') }, workbench, agent);
  });
  afterEach(async () => {
    sinon.restore();
    if (previousHome === undefined) {
      delete process.env.AEM_STUDIO_HOME;
    } else {
      process.env.AEM_STUDIO_HOME = previousHome;
    }
    await fs.rm(root, { force: true, recursive: true });
  });

  it('creates private isolated code and immutable originals, resolving the selected authored sample', async () => {
    assert.deepEqual((await variants.list('cards')).variants, []);
    const record = await generate();
    assert.equal(record.prompt, 'Editorial split');
    assert.equal(record.title, 'Variant 1');
    assert.equal(record.html, sample.html);
    assert.deepEqual(record.originalMissing, [false, false]);
    assert.equal(record.seedRevision, record.baseRevision);
    assert.equal(await fs.readFile(alternative(record.id, 'css'), 'utf8'), '.cards { color: black; }\n');
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(alternative(record.id, 'js'))).mode % 0o1000, 0o600);
    }
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(variants.folder(record.id), 'package.json'))), { type: 'module' });
    const [prompt, context, options] = agent.send.firstCall.args;
    assert.match(prompt, /Variant 1.*Editorial split/);
    assert.match(context, /DO NOT modify/);
    assert.ok(context.includes(sample.html));
    assert.equal(options.experiment, record.id);
    assert.equal(options.approve.restrict, true);
    agent.state = 'working';
    agent.experiment = record.id;
    assert.equal((await variants.list('cards')).variants[0].status, 'generating');
    assert.deepEqual((await variants.list('columns')).variants, []);
    agent.state = 'ready';
    const second = await generate();
    assert.equal(second.title, 'Variant 2');
    assert.equal((await variants.record(record.id)).id, record.id);
  });

  it('seeds missing code without claiming that the placeholder was original project code', async () => {
    await fs.unlink(canonical('css'));
    await fs.unlink(canonical('js'));
    const record = await generate();
    assert.deepEqual(record.originalMissing, [true, true]);
    assert.notEqual(record.baseRevision, record.seedRevision);
    assert.match(await fs.readFile(alternative(record.id, 'js'), 'utf8'), /export default/);
    assert.equal(await fs.readFile(alternative(record.id, 'css'), 'utf8'), '');
  });

  it('marks changed completed turns ready but interrupted, refused, cancelled and unchanged turns incomplete', async () => {
    const record = await ready();
    assert.equal(record.status, 'ready');
    assert.notEqual(record.revision, record.seedRevision);
    for (const reason of [undefined, 'cancelled', 'refusal', 'end_turn']) {
      // eslint-disable-next-line no-await-in-loop
      const pending = await generate();
      if (reason) {
        agent.events.push({ type: 'turn', experiment: pending.id, stopReason: reason });
      }
      if (reason !== 'end_turn') {
        // eslint-disable-next-line no-await-in-loop
        await write(alternative(pending.id, 'css'), '.cards { display: grid; }');
      }
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await variants.refresh(pending)).status, 'interrupted');
    }
  });

  it('routes current, saved and original previews and resolves alternate page occurrences', async () => {
    const record = await ready();
    const saved = await variants.preview(record.id, { requestId: 'selected' });
    assert.equal(saved.body.starter, false);
    assert.equal(saved.body.requestId, 'selected');
    assert.match(saved.options.blockBase, new RegExp(`${record.id}/files/blocks/cards$`));
    assert.deepEqual((await variants.preview(record.id, { current: 'true' })).options, {});
    assert.match((await variants.preview(record.id, { source: 'original' })).options.blockBase, /original\/blocks\/cards$/);
    await variants.preview(record.id, { page: '/other', requestId: 'next' });
    assert.deepEqual(workbench.resolve.lastCall.args[0], {
      name: 'cards', page: '/other', index: 1, requestId: 'next',
    });
    await variants.preview(record.id, { page: '/other', index: 0 });
    assert.equal(workbench.resolve.lastCall.args[0].index, 0);
  });

  it('serves only the selected code pair and allowed public project dependencies', async () => {
    const record = await ready();
    await write(path.join(root, 'project/scripts/helpers.js'), 'export const helper = true;');
    await write(path.join(root, 'project/blocks/cards/image.svg'), '<svg/>');
    assert.equal(await variants.file(record.id, 'blocks/cards/cards.css'), alternative(record.id, 'css'));
    assert.equal(await variants.file(record.id, 'blocks/cards/cards.js', 'original'), alternative(record.id, 'js', 'original'));
    assert.equal(await variants.file(record.id, 'scripts/helpers.js'), path.join(root, 'project/scripts/helpers.js'));
    assert.equal(await variants.file(record.id, 'blocks/cards/image.svg'), path.join(root, 'project/blocks/cards/image.svg'));
    await assert.rejects(variants.file(record.id, 'blocks/other/other.js'), { status: 403 });
    await assert.rejects(variants.file(record.id, 'scripts/secret.txt'), { status: 403 });
    await assert.rejects(variants.file(record.id, 'scripts/../package.json'), { status: 400 });
    await fs.symlink(canonical('js'), path.join(root, 'project/scripts/link.js'));
    await assert.rejects(variants.file(record.id, 'scripts/link.js'), { status: 403 });
    await fs.mkdir(path.join(root, 'project/scripts/directory.js'));
    await assert.rejects(variants.file(record.id, 'scripts/directory.js'), { status: 413 });
    await write(path.join(root, 'project/styles/large.css'), Buffer.alloc(10 * 1024 * 1024 + 1));
    await assert.rejects(variants.file(record.id, 'styles/large.css'), { status: 413 });
  });

  it('rejects invalid identities, metadata, unsafe storage and non-idle generation', async () => {
    [null, '../outside', 'A'.repeat(36)].forEach((id) => {
      assert.throws(() => variants.folder(id), { status: 400 });
    });
    await assert.rejects(variants.list('../cards'), { status: 400 });
    for (const prompt of [null, '', '  ', 'a'.repeat(4001)]) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(variants.generate({ prompt }), { status: 400 });
    }
    agent.state = 'working';
    await assert.rejects(generate(), { status: 409 });
    agent.state = 'ready';
    variants.busy = true;
    await assert.rejects(generate(), { status: 409 });
    variants.busy = false;
    const record = await ready();
    await write(path.join(variants.folder(record.id), 'variant.json'), JSON.stringify({ ...record, name: '../cards' }));
    await assert.rejects(variants.record(record.id), { status: 400 });
    await fs.rm(variants.root, { recursive: true });
    await fs.mkdir(path.join(root, 'linked'));
    await fs.symlink(path.join(root, 'linked'), variants.root);
    await assert.rejects(variants.list('cards'), { status: 403 });
    assert.equal(variants.busy, false);
  });

  it('finalizes and restores code, preserving modes, alternatives and application history', async () => {
    const record = await ready();
    await fs.chmod(canonical('css'), 0o640);
    const originalMode = (await fs.stat(canonical('css'))).mode % 0o1000;
    assert.equal((await variants.finalize(record.id, await applyBody(record))).status, 'applied');
    assert.equal(await fs.readFile(canonical('css'), 'utf8'), '.cards { color: red; }');
    assert.equal((await fs.stat(canonical('css'))).mode % 0o1000, originalMode);
    assert.equal((await variants.record(record.id)).history[0].source, 'files');
    await variants.finalize(record.id, await applyBody(record, 'original'));
    assert.equal(await fs.readFile(canonical('css'), 'utf8'), '.cards { color: black; }\n');
    assert.equal((await variants.record(record.id)).history.length, 2);
    assert.equal(await fs.readFile(alternative(record.id, 'css'), 'utf8'), '.cards { color: red; }');
    await variants.finalize(record.id, await applyBody(record));
    assert.equal((await variants.record(record.id)).history.length, 3);
    assert.equal(variants.busy, false);
  });

  it('restores absent originals by removing installed files and tolerates already absent originals', async () => {
    await fs.unlink(canonical('css'));
    await fs.unlink(canonical('js'));
    const record = await ready();
    await variants.finalize(record.id, await applyBody(record, 'original'));
    await assert.rejects(fs.stat(canonical('js')), { code: 'ENOENT' });
    await variants.finalize(record.id, await applyBody(record));
    await variants.finalize(record.id, await applyBody(record, 'original'));
    await assert.rejects(fs.stat(canonical('css')), { code: 'ENOENT' });
  });

  it('never applies unconfirmed, unfinished, stale, invalid or externally changed code', async () => {
    const pending = await generate();
    await assert.rejects(variants.finalize(pending.id, {}), { status: 400 });
    await assert.rejects(variants.finalize(pending.id, { confirm: true }), { status: 409 });
    const record = await ready();
    const body = await applyBody(record);
    variants.busy = true;
    await assert.rejects(variants.finalize(record.id, body), { status: 409 });
    variants.busy = false;
    agent.state = 'working';
    await assert.rejects(variants.finalize(record.id, body), { status: 409 });
    agent.state = 'ready';
    await assert.rejects(variants.finalize(record.id, { ...body, revision: 'stale' }), { status: 409 });
    await write(alternative(record.id, 'js'), 'this is not JavaScript {');
    const invalid = await variants.refresh(record);
    await assert.rejects(variants.finalize(record.id, await applyBody(invalid)), { status: 400 });
    await write(alternative(record.id, 'js'), 'export default function decorate() {}');
    const valid = await variants.refresh(record);
    await assert.rejects(variants.finalize(record.id, { ...await applyBody(valid), currentRevision: 'stale' }), { status: 409 });
    await write(canonical('css'), '/* edited by developer */');
    await assert.rejects(variants.finalize(record.id, await applyBody(valid)), { status: 409 });
    assert.equal(await fs.readFile(canonical('css'), 'utf8'), '/* edited by developer */');
    assert.equal(variants.busy, false);
  });

  it('rolls back both replaced and newly created files when metadata persistence fails', async () => {
    for (const absent of [false, true]) {
      if (absent) {
        // eslint-disable-next-line no-await-in-loop
        await fs.unlink(canonical('css'));
      }
      // eslint-disable-next-line no-await-in-loop
      const record = await ready();
      // eslint-disable-next-line no-await-in-loop
      const body = await applyBody(record);
      const store = sinon.stub(variants, 'store').rejects(Error('metadata disk full'));
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(variants.finalize(record.id, body), /metadata disk full/);
      store.restore();
      if (absent) {
        // eslint-disable-next-line no-await-in-loop
        await assert.rejects(fs.stat(canonical('css')), { code: 'ENOENT' });
      } else {
        // eslint-disable-next-line no-await-in-loop
        assert.equal(await fs.readFile(canonical('css'), 'utf8'), '.cards { color: black; }\n');
      }
      // eslint-disable-next-line no-await-in-loop
      assert.deepEqual((await fs.readdir(path.dirname(canonical('js')))).filter((name) => name.includes('.studio-')), []);
      assert.equal(variants.busy, false);
    }
  });

  it('propagates unreadable current metadata and aborts edits made during staging', async () => {
    const record = await ready();
    const body = await applyBody(record);
    await write(path.join(variants.root, 'current-cards.json'), 'invalid json');
    await assert.rejects(variants.finalize(record.id, body), SyntaxError);
    await fs.unlink(path.join(variants.root, 'current-cards.json'));
    const originalWrite = fs.writeFile;
    sinon.stub(fs, 'writeFile').callsFake(async (file, ...args) => {
      await originalWrite(file, ...args);
      if (file.includes('cards.css.studio-')) {
        await originalWrite(canonical('css'), '/* concurrent edit */');
      }
    });
    await assert.rejects(variants.finalize(record.id, body), /changed during finalization/);
    assert.equal(await fs.readFile(canonical('css'), 'utf8'), '/* concurrent edit */');
    assert.equal(variants.busy, false);
  });
});
