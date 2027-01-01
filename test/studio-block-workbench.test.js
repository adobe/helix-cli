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
import os from 'os';
import fs from 'fs/promises';
import { constants } from 'fs';
import { randomUUID } from 'crypto';
import http from 'http';
import esmock from 'esmock';
import StudioBlockWorkbench from '../src/server/StudioBlockWorkbench.js';

const ORIGIN = 'http://127.0.0.1:3000';
const RUNTIME = new URL('../packages/browser-injectables/src/studio-playground-runtime.js', import.meta.url);
const AUTHORED = `<main><div>
<div class="cards featured"><div><div><a href="./detail">First</a>
<script>window.stolen = true</script><img src="./media.jpg" onerror="bad()"></div></div></div>
<div class="cards compact"><div><div><p>Second</p></div></div></div>
<table><thead><tr><th>Columns (Wide, Highlight)</th></tr></thead>
<tbody><tr><td><p>Left</p></td><td><p>Right</p></td></tr></tbody></table>
</div></main>`;

describe('Studio project block workbench', () => {
  let root;
  let project;
  let workbench;
  let calls;
  let mockBehavior;
  let MockWorkbench;

  beforeEach(async () => {
    root = path.resolve('test', `.studio-workbench-${randomUUID()}`);
    project = { directory: path.join(root, 'project') };
    await Promise.all(['blocks/cards', 'blocks/columns', 'blocks/studio-proof', 'content', 'styles', 'scripts']
      .map((directory) => fs.mkdir(path.join(project.directory, directory), { recursive: true })));
    await Promise.all(['cards', 'columns', 'studio-proof'].map((name) => fs.writeFile(
      path.join(project.directory, 'blocks', name, `${name}.js`),
      'export default function decorate(block) { block.dataset.decorated = "true"; }',
    )));
    await fs.writeFile(path.join(project.directory, 'content/index.html'), AUTHORED);
    await fs.writeFile(path.join(project.directory, 'styles/styles.css'), 'body { color: black; }');
    await fs.writeFile(path.join(project.directory, 'scripts/aem.js'), 'export function decorateBlock() {}');
    calls = [];
    mockBehavior = async (executable, args, options, callback) => {
      const destination = args.find((arg) => arg.startsWith('--screenshot=')).slice(13);
      const [width, height] = args.find((arg) => arg.startsWith('--window-size=')).slice(14).split(',').map(Number);
      const data = Buffer.alloc(32);
      Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(data);
      data.writeUInt32BE(width, 16);
      data.writeUInt32BE(height, 20);
      await fs.writeFile(destination, data);
      callback(null, '<html data-playground-status="ready"></html>', '');
    };
    MockWorkbench = await esmock('../src/server/StudioBlockWorkbench.js', {
      child_process: {
        execFile(executable, args, options, callback) {
          calls.push({ executable, args, options });
          mockBehavior(executable, args, options, callback).catch(callback);
          return {};
        },
      },
    });
    workbench = new MockWorkbench(project, {
      cacheDirectory: path.join(root, 'cache'),
      browserPath: process.execPath,
    });
  });

  afterEach(async () => {
    await workbench.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('discovers only installed project samples with stable occurrence identity and safe canonical HTML', async () => {
    const { blocks } = await workbench.library();
    assert.deepEqual(blocks.map(({ name }) => name), ['cards', 'columns', 'studio-proof']);
    const cards = blocks[0];
    assert.deepEqual(cards.usage, ['/']);
    const identities = cards.samples.map(({ page, index, variants }) => ({
      page, index, variants,
    }));
    assert.deepEqual(identities, [
      { page: '/', index: 0, variants: ['featured'] },
      { page: '/', index: 1, variants: ['compact'] },
    ]);
    assert.notEqual(cards.samples[0].id, cards.samples[1].id);
    assert.equal(cards.samples[0].id, (await workbench.library()).blocks[0].samples[0].id);
    assert.doesNotMatch(cards.samples[0].html, /<script|onerror/);
    assert.match(cards.samples[0].html, /href="\/detail"/);
    assert.match(cards.samples[0].html, /src="\/media.jpg"/);
    assert.equal(blocks[1].samples[0].html, '<div class="columns wide highlight"><div><div><p>Left</p></div><div><p>Right</p></div></div></div>');
    assert.deepEqual(blocks[2].samples, []);
    assert.equal(calls.length, 0);
    assert.equal(await fs.readFile(path.join(project.directory, 'content/index.html'), 'utf8'), AUTHORED);
  });

  it('reads samples when the platform does not provide O_NOFOLLOW', async () => {
    const PortableWorkbench = await esmock('../src/server/StudioBlockWorkbench.js', {
      fs: { constants: { ...constants, O_NOFOLLOW: undefined } },
    });
    const portable = new PortableWorkbench(project);
    try {
      const { blocks } = await portable.library();
      assert.equal(blocks.find(({ name }) => name === 'cards').samples.length, 2);
    } finally {
      await portable.close();
    }
  });

  it('renders the exact occurrence with preserved or explicitly replaced variants and strict external assets', async () => {
    const html = await workbench.render({
      name: 'cards', page: '/', index: '1', requestId: 'selection-2',
    });
    assert.match(html, /class="cards compact"/);
    assert.match(html, /Second/);
    assert.doesNotMatch(html, /First|stolen|unsafe-inline|scripts\/scripts.js/);
    assert.match(html, /script-src &#39;self&#39;/);
    assert.match(html, /style-src &#39;self&#39;/);
    assert.match(html, /form-action &#39;none&#39;/);
    assert.match(html, /src="\/.aem\/cli\/studio\/studio-playground-runtime.js"/);
    assert.match(html, /href="\/styles\/styles.css"/);
    assert.match(html, /data-request-id="selection-2"/);
    assert.match(html, /<body class="appear"/);
    assert.match(await workbench.render({
      name: 'cards', page: '/', index: 1, variant: 'cards dark wide',
    }), /class="cards dark wide"/);
    const defaultStyle = await workbench.render({
      name: 'cards', page: '/', index: 1, variant: '', variantMode: 'replace',
    });
    assert.match(defaultStyle, /class="cards"/);
    assert.doesNotMatch(defaultStyle, /class="cards compact"/);
    assert.match(await workbench.render({ name: 'studio-proof' }), /Edit studio-proof content here/);
    assert.match(await workbench.render({ name: 'studio-proof', page: '' }), /Edit studio-proof content here/);
  });

  it('rejects uninstalled blocks, invalid paths, variants and missing occurrences without writes', async () => {
    for (const body of [
      { name: '../cards' }, { name: 'cards', page: '//evil.test' },
      { name: 'cards', page: '/%2e%2e/secrets' }, { name: 'cards', page: '/a/../b' },
      { name: 'cards', page: '/a\\b' }, { name: 'cards', variant: 'foo" onclick="bad' },
      { name: 'cards', index: -1 }, { name: 'cards', index: '1.2' },
      { name: 'cards', variant: 12 }, null,
    ]) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(workbench.render(body), { status: 400 });
    }
    await assert.rejects(workbench.render({ name: 'not-installed' }), { status: 404 });
    await assert.rejects(workbench.render({ name: 'cards', page: '/missing' }), { status: 404 });
    await assert.rejects(workbench.render({ name: 'cards', page: '/', index: 2 }), { status: 404 });
    assert.equal(calls.length, 0);
    await assert.rejects(fs.stat(path.join(root, 'cache')), { code: 'ENOENT' });
  });

  it('ignores linked content and blocks and refuses symlinked runtime assets', async () => {
    await fs.symlink(path.join(project.directory, 'content/index.html'), path.join(project.directory, 'content/linked.html'));
    await fs.symlink(path.join(project.directory, 'blocks/cards'), path.join(project.directory, 'blocks/linked'));
    assert.equal((await workbench.library()).blocks[0].samples.length, 2);
    assert.equal((await workbench.library()).blocks.length, 3);
    await fs.rm(path.join(project.directory, 'scripts/aem.js'));
    await fs.symlink(path.join(project.directory, 'blocks/cards/cards.js'), path.join(project.directory, 'scripts/aem.js'));
    await assert.rejects(workbench.render({ name: 'cards' }), { status: 403 });
  });

  it('captures only a validated fixed route using a private disposable profile and safe browser arguments', async () => {
    const result = await workbench.capture({
      name: 'cards',
      page: '/',
      index: '1',
      variant: 'dark',
      width: 390,
      height: 844,
      url: 'https://attacker.example',
    }, { origin: ORIGIN });
    assert.equal(result.baselineExists, false);
    assert.equal(result.index, 1);
    assert.equal(result.baselineUrl, undefined);
    assert.equal(result.bytesEqual, undefined);
    assert.match(result.currentUrl, new RegExp(`/screenshots/${result.id}/current.png$`));
    const [{ executable, args, options }] = calls;
    assert.equal(executable, process.execPath);
    const target = new URL(args.at(-1));
    assert.equal(target.origin, ORIGIN);
    assert.equal(target.pathname, '/.aem/cli/studio/developer/playground');
    assert.equal(target.searchParams.get('page'), '/');
    assert.equal(target.searchParams.get('index'), '1');
    assert.equal(target.searchParams.get('variant'), 'dark');
    assert(!args.some((arg) => arg === '--no-sandbox' || arg.includes('attacker')));
    assert.equal(options.shell, undefined);
    assert.equal(options.timeout, 25000);
    assert.equal(options.env.TMPDIR, path.join(args.find((arg) => arg.startsWith('--user-data-dir=')).slice(16), 'temporary'));
    const profile = args.find((arg) => arg.startsWith('--user-data-dir=')).slice(16);
    assert.equal(path.dirname(profile), await fs.realpath(os.tmpdir()));
    await assert.rejects(fs.stat(profile), { code: 'ENOENT' });
    const image = await workbench.image(result.id);
    assert.equal(image.contentType, 'image/png');
    assert.match(image.path, /current\.png$/);
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(image.path)).mode % 0o1000, 0o600);
    }
    await assert.rejects(workbench.image(result.id, 'baseline'), { status: 404 });
  });

  it('promotes only generated screenshots explicitly and persists baselines across workbench sessions', async () => {
    const first = await workbench.capture({ name: 'cards' }, { origin: ORIGIN });
    const promoted = await workbench.baseline({ id: first.id });
    assert.equal(promoted.baselineExists, true);
    assert.equal(promoted.bytesEqual, true);
    const current = await workbench.image(first.id);
    const baseline = await workbench.image(first.id, 'baseline');
    assert.deepEqual(await fs.readFile(current.path), await fs.readFile(baseline.path));
    const second = await workbench.capture({ name: 'cards' }, { origin: ORIGIN });
    assert.equal(second.bytesEqual, true);
    const different = await workbench.capture({ name: 'cards', variant: 'dark' }, { origin: ORIGIN });
    assert.equal(different.baselineExists, false);
    const mobile = await workbench.capture({ name: 'cards', width: 390 }, { origin: ORIGIN });
    assert.equal(mobile.baselineExists, false);
    await workbench.close();
    await assert.rejects(fs.stat(current.path), { code: 'ENOENT' });
    workbench = new MockWorkbench(project, {
      cacheDirectory: path.join(root, 'cache'), browserPath: process.execPath,
    });
    const restored = await workbench.capture({ name: 'cards' }, { origin: ORIGIN });
    assert.equal(restored.bytesEqual, true);
    await assert.rejects(workbench.baseline({ id: first.id }), { status: 404 });
  });

  it('reports byte differences without claiming pixel metrics', async () => {
    const first = await workbench.capture({ name: 'cards' }, { origin: ORIGIN });
    await workbench.baseline(first);
    const behavior = mockBehavior;
    mockBehavior = async (executable, args, options, callback) => {
      await behavior(executable, args, options, async (error, stdout, stderr) => {
        const file = args.find((arg) => arg.startsWith('--screenshot=')).slice(13);
        const data = await fs.readFile(file);
        data[31] = 1;
        await fs.writeFile(file, data);
        callback(error, stdout, stderr);
      });
    };
    const second = await workbench.capture({ name: 'cards' }, { origin: ORIGIN });
    assert.equal(second.bytesEqual, false);
    assert.equal(second.pixelDifference, undefined);
    assert.equal(second.percentage, undefined);
  });

  it('rejects arbitrary origins, unsafe viewports, unknown IDs and image kinds before browser execution', async () => {
    for (const origin of [
      'https://example.com', `${ORIGIN}/path`, `${ORIGIN}/?x=y`, 'file:///etc/passwd',
      'http://user:pass@localhost:3000', 'http://127.0.0.1.evil.test', `${ORIGIN}/#fragment`,
    ]) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(workbench.capture({ name: 'cards' }, { origin }), { status: 400 });
    }
    for (const width of [0, 319, 1921, '1280', 400.5]) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(workbench.capture({ name: 'cards', width }, { origin: ORIGIN }), { status: 400 });
    }
    await assert.rejects(workbench.image('../secret'), { status: 400 });
    await assert.rejects(workbench.image(randomUUID()), { status: 404 });
    await assert.rejects(workbench.baseline({ id: '../../secret' }), { status: 400 });
    await assert.rejects(workbench.baseline(null), { status: 400 });
    assert.equal(calls.length, 0);
    const shot = await workbench.capture({ name: 'cards' }, { origin: ORIGIN });
    await assert.rejects(workbench.image(shot.id, '../current'), { status: 400 });
  });

  it('fails actionably without installing a missing browser or leaving screenshot storage', async () => {
    workbench.browserPath = path.join(root, 'nonexistent-browser');
    await assert.rejects(workbench.capture({ name: 'cards' }, { origin: ORIGIN }), (error) => error.status === 503
      && /locally installed Google Chrome or Chromium/.test(error.message));
    assert.equal(calls.length, 0);
    await assert.rejects(fs.stat(path.join(root, 'cache')), { code: 'ENOENT' });
  });

  it('rejects linked screenshot storage and never reads a linked screenshot', async () => {
    await fs.mkdir(path.join(root, 'elsewhere'));
    await fs.symlink(path.join(root, 'elsewhere'), path.join(root, 'cache'));
    await assert.rejects(workbench.capture({ name: 'cards' }, { origin: ORIGIN }), { status: 403 });
    await fs.rm(path.join(root, 'cache'));
    const shot = await workbench.capture({ name: 'cards' }, { origin: ORIGIN });
    const image = await workbench.image(shot.id);
    await fs.rm(image.path);
    await fs.symlink(path.join(project.directory, 'content/index.html'), image.path);
    await assert.rejects(workbench.image(shot.id), { status: 403 });
    await assert.rejects(workbench.baseline(shot), { status: 403 });
    assert.equal(await fs.readFile(path.join(project.directory, 'content/index.html'), 'utf8'), AUTHORED);
  });

  it('bounds concurrent captures and cleans profiles after timeout, invalid PNG or unready playground', async () => {
    let release;
    const behavior = mockBehavior;
    mockBehavior = async (...args) => {
      await new Promise((resolve) => {
        release = resolve;
      });
      await behavior(...args);
    };
    const pending = workbench.capture({ name: 'cards' }, { origin: ORIGIN });
    await assert.rejects(workbench.capture({ name: 'cards' }, { origin: ORIGIN }), { status: 409 });
    while (!release) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
    }
    release();
    await pending;
    mockBehavior = async (executable, args, options, callback) => {
      callback(Object.assign(new Error('timeout'), { killed: true }));
    };
    await assert.rejects(workbench.capture({ name: 'cards' }, { origin: ORIGIN }), (error) => error.status === 502 && /timed out/.test(error.message));
    mockBehavior = async (executable, args, options, callback) => {
      callback(Object.assign(new Error('Browser crashed'), { signal: 'SIGTRAP' }), '', 'private-browser-diagnostic');
    };
    await assert.rejects(workbench.capture({ name: 'cards' }, { origin: ORIGIN }), (error) => {
      assert.equal(error.status, 502);
      assert.match(error.message, /SIGTRAP/);
      assert.doesNotMatch(error.message, /private-browser-diagnostic/);
      assert.equal(error.cause.stderr, 'private-browser-diagnostic');
      assert.equal(Object.keys(error.cause).includes('stderr'), false);
      return true;
    });
    mockBehavior = async (executable, args, options, callback) => {
      callback(null, '<html data-playground-status="error"></html>', '');
    };
    await assert.rejects(workbench.capture({ name: 'cards' }, { origin: ORIGIN }), { status: 502 });
    mockBehavior = async (executable, args, options, callback) => {
      await fs.writeFile(args.find((arg) => arg.startsWith('--screenshot=')).slice(13), 'not a PNG');
      callback(null, '<html data-playground-status="ready"></html>', '');
    };
    await assert.rejects(workbench.capture({ name: 'cards' }, { origin: ORIGIN }), { status: 502 });
    for (const { args } of calls.slice(1)) {
      const directory = args.find((arg) => arg.startsWith('--screenshot=')).slice(13);
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(fs.stat(path.dirname(directory)), { code: 'ENOENT' });
      const profile = args.find((arg) => arg.startsWith('--user-data-dir=')).slice(16);
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(fs.stat(profile), { code: 'ENOENT' });
    }
    await workbench.close();
    await assert.rejects(workbench.capture({ name: 'cards' }, { origin: ORIGIN }), { status: 503 });
  });

  it('captures an actual rendered PNG with an existing local browser, when available', async function realBrowser() {
    this.timeout(35000);
    const actual = new StudioBlockWorkbench(project, { cacheDirectory: path.join(root, 'real-cache') });
    const parallel = new StudioBlockWorkbench(project, { cacheDirectory: path.join(root, 'real-cache') });
    try {
      await actual.browser();
    } catch (error) {
      if (error.status === 503) {
        this.skip();
        return;
      }
      throw error;
    }
    await fs.writeFile(path.join(project.directory, 'scripts/aem.js'), `
      export function decorateSections(main) {
        [...main.children].forEach((section) => {
          section.classList.add('section');
          section.dataset.sectionStatus = 'initialized';
          section.style.display = 'none';
        });
      }
    `);
    await fs.writeFile(path.join(project.directory, 'styles/styles.css'), `
      body { display: none; }
      body.appear { display: block; }
    `);
    await fs.writeFile(path.join(project.directory, 'blocks/cards/cards.js'), `
      export default function decorate(block) {
        const list = document.createElement('ul');
        [...block.children].forEach((row) => {
          const item = document.createElement('li');
          item.append(...row.childNodes);
          list.append(item);
        });
        block.replaceChildren(list);
        block.dataset.decorated = 'true';
      }
    `);
    const observations = [];
    const observer = `
      window.addEventListener('message', (event) => {
        if (event.data?.type !== 'aem-studio-playground') return;
        const block = document.querySelector('main .cards');
        window.fetch('/runtime-observation', {
          method: 'POST',
          body: JSON.stringify({
            status: event.data.status,
            message: event.data.message,
            visible: !!block?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
            text: document.querySelector('main').innerText.trim(),
            appeared: document.body.classList.contains('appear'),
            decorated: block?.dataset.decorated,
            listItems: block?.querySelectorAll('ul > li').length,
          }),
        });
      });
    `;
    const runtime = observer + await fs.readFile(RUNTIME, 'utf8');
    const server = http.createServer(async (request, response) => {
      try {
        const url = new URL(request.url, ORIGIN);
        if (url.pathname === '/.aem/cli/studio/developer/playground') {
          response.setHeader('content-type', 'text/html');
          response.end(await actual.render(Object.fromEntries(url.searchParams)));
        } else if (url.pathname === '/.aem/cli/studio/studio-playground-runtime.js') {
          response.setHeader('content-type', 'text/javascript');
          response.end(runtime);
        } else if (url.pathname === '/runtime-observation') {
          const chunks = [];
          for await (const chunk of request) {
            chunks.push(chunk);
          }
          observations.push(JSON.parse(Buffer.concat(chunks).toString()));
          response.writeHead(204);
          response.end();
        } else if (['/blocks/cards/cards.js', '/scripts/aem.js', '/styles/styles.css'].includes(url.pathname)) {
          response.setHeader('content-type', url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css');
          response.end(await fs.readFile(path.join(project.directory, url.pathname)));
        } else {
          response.writeHead(404);
          response.end();
        }
      } catch {
        response.writeHead(500);
        response.end();
      }
    });
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      let screenshots;
      try {
        const origin = `http://127.0.0.1:${server.address().port}`;
        screenshots = await Promise.all([
          actual.capture({
            name: 'cards', page: '/', index: '1', width: 390, height: 844,
          }, { origin }),
          parallel.capture({
            name: 'cards', page: '/', index: '1', width: 1280, height: 800,
          }, { origin }),
        ]);
      } catch (error) {
        if (error.cause?.stderr) {
          error.message += `\nChrome diagnostics: ${error.cause.stderr}`;
        }
        throw error;
      }
      const images = await Promise.all([
        actual.image(screenshots[0].id), parallel.image(screenshots[1].id),
      ]);
      const [mobile, desktop] = await Promise.all(images.map((image) => fs.readFile(image.path)));
      assert(mobile.length > 1000);
      assert.equal(mobile.readUInt32BE(16), 390);
      assert.equal(mobile.readUInt32BE(20), 844);
      assert(desktop.length > 1000);
      assert.equal(desktop.readUInt32BE(16), 1280);
      assert.equal(desktop.readUInt32BE(20), 800);
      assert.equal(observations.length, 2);
      observations.forEach((observation) => {
        assert.deepEqual(observation, {
          status: 'ready',
          visible: true,
          text: 'Second',
          appeared: true,
          decorated: 'true',
          listItems: 1,
        });
      });
      assert.equal((await actual.baseline(screenshots[0])).bytesEqual, true);
      await fs.writeFile(path.join(project.directory, 'blocks/cards/cards.js'), 'export default function decorate(block) { block.remove(); }');
      await assert.rejects(actual.capture({
        name: 'cards', page: '/', index: '1', width: 390, height: 844,
      }, { origin: `http://127.0.0.1:${server.address().port}` }), { status: 502 });
      assert.equal(observations.at(-1).status, 'error');
      assert.equal(observations.at(-1).visible, false);
      assert.match(observations.at(-1).message, /empty or hidden/);
    } finally {
      await Promise.all([actual.close(), parallel.close()]);
      await new Promise((resolve) => {
        server.close(resolve);
      });
    }
  });
});
