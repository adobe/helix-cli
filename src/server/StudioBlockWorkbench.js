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
import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { constants } from 'fs';
import { createHash, randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import { select } from 'hast-util-select';
import { toHtml } from 'hast-util-to-html';
import { contentDirectory, studioHome } from '../content/studio-workspace.js';
import StudioBlocks from './StudioBlocks.js';
import StudioPages, { blockOf, sanitize } from './StudioPages.js';
import { containedPath } from '../local-files.js';

const execute = (file, args, options) => new Promise((resolve, reject) => {
  execFile(file, args, options, (error, stdout, stderr) => {
    if (error) {
      Object.defineProperty(error, 'stderr', { value: String(stderr || '').slice(-16384) });
      reject(error);
    } else {
      resolve({ stdout });
    }
  });
});
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOKEN = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;
const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const ROUTE = '/.aem/cli/studio/developer';
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const MAX_PNG = 20 * 1024 * 1024;
const MAX_CONTENT = 20 * 1024 * 1024;
const MAX_SAMPLES = 1000;
const MAX_CAPTURES = 20;

function fail(status, message, cause) {
  throw Object.assign(new Error(message, cause ? { cause } : undefined), { status });
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function escape(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

function variantTokens(value = '') {
  if (typeof value !== 'string' || value.length > 256) {
    fail(400, 'Invalid block variants.');
  }
  const tokens = value.trim().split(/\s+/).filter(Boolean);
  if (tokens.length > 12 || tokens.some((token) => !TOKEN.test(token))) {
    fail(400, 'Variants must be CSS class tokens separated by spaces.');
  }
  return [...new Set(tokens)];
}

function selection(body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    fail(400, 'A block selection is required.');
  }
  const {
    name, page: requestedPage, index = 0, variant = '', requestId = '',
  } = body;
  const page = requestedPage === '' ? undefined : requestedPage;
  if (typeof name !== 'string' || name.length > 80 || !NAME.test(name)) {
    fail(400, 'Invalid block name.');
  }
  if (page !== undefined && (typeof page !== 'string' || page.length > 1024
    || !page.startsWith('/') || page.startsWith('//')
    || /[\\?#%]/.test(page) || [...page].some((character) => character.charCodeAt(0) <= 32)
    || page.split('/').some((part) => part === '.' || part === '..'))) {
    fail(400, 'Invalid authored page.');
  }
  if (!/^\d{1,4}$/.test(String(index)) || !Number.isInteger(Number(index)) || Number(index) > 1999) {
    fail(400, 'Invalid sample occurrence.');
  }
  if (typeof requestId !== 'string' || requestId.length > 128) {
    fail(400, 'Invalid playground request identifier.');
  }
  return {
    name, page, index: Number(index), variant: variantTokens(variant).filter((token) => token !== name).join(' '), requestId,
  };
}

function element(tagName, children = [], properties = {}) {
  return {
    type: 'element', tagName, properties, children,
  };
}

function canonical(node, name, variants, page) {
  let clean = sanitize(node, page);
  // Authoring tables become EDS rows and columns; the first row is the block heading.
  if (clean.tagName === 'table') {
    const rows = clean.children.flatMap((child) => (child.tagName === 'tr'
      ? [child] : (child.children || []).filter((row) => row.tagName === 'tr')));
    clean = element('div', rows.slice(1).map((row) => element(
      'div',
      row.children.filter((cell) => ['td', 'th'].includes(cell.tagName))
        .map((cell) => element('div', cell.children)),
    )));
  }
  clean.properties = {
    ...clean.properties, className: [name, ...variants.filter((token) => TOKEN.test(token))],
  };
  return clean;
}

async function privateDirectory(directory) {
  const absolute = path.resolve(directory);
  const { root } = path.parse(absolute);
  let current = root;
  for (const segment of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    try {
      // eslint-disable-next-line no-await-in-loop
      await fs.mkdir(current, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    }
    // eslint-disable-next-line no-await-in-loop
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      fail(403, 'Screenshot storage cannot contain symbolic links.');
    }
  }
  await fs.chmod(absolute, 0o700);
  return absolute;
}

async function readFile(file, limit) {
  const before = await fs.lstat(file);
  if (before.isSymbolicLink() || !before.isFile()) {
    fail(403, 'Workbench files must be regular files, not symbolic links.');
  }
  const handle = await fs.open(file, constants.O_RDONLY + (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (stat.dev !== before.dev || stat.ino !== before.ino) {
      fail(409, 'Workbench file changed while opening it. Retry the operation.');
    }
    if (!stat.isFile() || stat.size > limit) {
      fail(413, 'Workbench file exceeds its size limit.');
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function png(file) {
  const data = await readFile(file, MAX_PNG);
  if (data.length < 24 || !data.subarray(0, 8).equals(PNG)
    || data.toString('ascii', 12, 16) !== 'IHDR') {
    fail(502, 'The browser did not produce a PNG screenshot.');
  }
  return data;
}

/**
 * Project-only samples and isolated, explicitly promoted local screenshot baselines.
 * `index` is the zero-based occurrence of a block name within one authored page.
 */
export default class StudioBlockWorkbench {
  constructor(project, {
    blocks = new StudioBlocks(project),
    pages = new StudioPages(project),
    cacheDirectory = path.join(studioHome(), 'workspaces'),
    browserPath,
  } = {}) {
    this.project = project;
    this.blocks = blocks;
    this.pages = pages;
    this.cacheDirectory = cacheDirectory;
    this.browserPath = browserPath;
    this.captures = new Map();
    this.closed = false;
    this.active = null;
  }

  async localFile(relative) {
    try {
      const file = await this.blocks.safePath(relative);
      return (await fs.lstat(file)).isFile() ? file : null;
    } catch (error) {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  /**
   * GET /developer/library: { blocks: [{ name, title, usage: string[], samples:
   * [{ id, page, index, variants: string[], html }] }], truncated: boolean }.
   * HTML is sanitized canonical EDS markup; IDs survive edits to the same occurrence.
   */
  async library() {
    const installed = await this.blocks.projectBlocks();
    const inventory = new Map(installed.slice(0, 500).map((name) => [name, {
      name,
      title: name.split('-').map((word) => word[0].toUpperCase() + word.slice(1)).join(' '),
      usage: [],
      samples: [],
    }]));
    let bytes = 0;
    let count = 0;
    let truncated = installed.length > 500;
    const root = contentDirectory(await fs.realpath(this.project.directory));
    const files = await this.pages.files();
    for (const { file, path: page } of files) {
      // Use the scanner's inventory, but bound reads and reject linked path components.
      const relative = path.relative(root, file);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        fail(403, 'Authored samples must be inside this project workspace.');
      }
      let safe = root;
      for (const segment of relative.split(path.sep)) {
        safe = containedPath(root, path.relative(root, safe), segment);
        // eslint-disable-next-line no-await-in-loop
        if ((await fs.lstat(safe)).isSymbolicLink()) {
          fail(403, 'Authored samples cannot contain symbolic links.');
        }
      }
      // eslint-disable-next-line no-await-in-loop
      const data = await readFile(safe, 2 * 1024 * 1024);
      bytes += data.length;
      if (bytes > MAX_CONTENT || count >= MAX_SAMPLES) {
        truncated = true;
        break;
      }
      const tree = unified().use(rehypeParse).parse(data.toString('utf8'));
      const main = select('main', tree) || select('body', tree) || tree;
      const occurrences = new Map();
      for (const section of main.children.filter((node) => node.tagName === 'div')) {
        for (const node of section.children) {
          const block = blockOf(node);
          const entry = block && inventory.get(block.name);
          if (entry) {
            const index = occurrences.get(block.name) || 0;
            occurrences.set(block.name, index + 1);
            if (!entry.usage.includes(page)) {
              entry.usage.push(page);
            }
            const html = toHtml(canonical(node, block.name, block.variants, page));
            if (count < MAX_SAMPLES && Buffer.byteLength(html) <= 128 * 1024) {
              entry.samples.push({
                id: digest(JSON.stringify([block.name, page, index])).slice(0, 24),
                page,
                index,
                variants: block.variants.filter((token) => TOKEN.test(token)),
                html,
              });
              count += 1;
            } else {
              truncated = true;
            }
          }
        }
      }
    }
    return { blocks: [...inventory.values()], truncated };
  }

  async resolve(body) {
    const selected = selection(body);
    const { blocks } = await this.library();
    const block = blocks.find(({ name }) => name === selected.name);
    if (!block) {
      fail(404, 'Only blocks already installed in this project can be previewed.');
    }
    const sample = selected.page === undefined
      ? block.samples.find(({ index }) => index === selected.index)
      : block.samples.find(({ page, index }) => page === selected.page && index === selected.index);
    if (!sample && (selected.page !== undefined || selected.index !== 0)) {
      fail(404, 'The selected authored block occurrence was not found.');
    }
    const starter = `<div class="${selected.name}"><div><div>`
      + `<p>Edit ${selected.name} content here.</p></div></div></div>`;
    const draft = sample ? null : await this.blocks.draftSample(selected.name);
    const html = sample?.html || draft || starter;
    const tree = unified().use(rehypeParse, { fragment: true }).parse(html);
    const node = select(`div.${selected.name}`, tree);
    if (selected.variant || body.variantMode === 'replace') {
      node.properties.className = [selected.name, ...selected.variant.split(' ').filter(Boolean)];
    }
    return {
      ...selected,
      page: sample?.page || '',
      html: toHtml(node),
      variants: node.properties.className.slice(1),
      starter: !sample && !draft,
    };
  }

  /**
   * GET /developer/playground: a complete HTML string, never the Studio shell.
   * Omit page (or use '') for automatic selection/starter. Empty variant preserves
   * authored classes unless variantMode is 'replace' (explicit Default style).
   * A nonempty variant replaces only the variant classes.
   */
  async render(body) {
    return this.renderSample(await this.resolve(body));
  }

  async renderSample(sample, { blockBase = `/blocks/${sample.name}` } = {}) {
    const styles = ['styles/styles.css', 'styles/lazy-styles.css', `blocks/${sample.name}/${sample.name}.css`];
    const found = await Promise.all(styles.map(async (file) => (
      ((file.startsWith('blocks/') && blockBase !== `/blocks/${sample.name}`)
        || await this.localFile(file)) ? file : null
    )));
    const helpers = !!(await this.localFile('scripts/aem.js'));
    const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; font-src 'self' https: data:; connect-src 'self'; media-src 'self' https:; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escape(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(sample.name)} — project playground</title>
${found.filter(Boolean).map((file) => `<link rel="stylesheet" href="${escape(file.startsWith('blocks/') ? `${blockBase}/${sample.name}.css` : `/${file}`)}">`).join('\n')}
<script type="module" src="/.aem/cli/studio/studio-playground-runtime.js"></script>
</head><body class="appear" data-block-name="${escape(sample.name)}" data-block-module="${escape(`${blockBase}/${sample.name}.js`)}" data-request-id="${escape(sample.requestId)}" data-aem-helpers="${helpers}">
<p id="aem-studio-playground-status" role="status">Loading ${escape(sample.name)}${sample.starter ? ' starter' : ''}…</p>
<main><div>${sample.html}</div></main></body></html>`;
  }

  async browser() {
    const candidates = this.browserPath ? [this.browserPath] : [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser',
    ];
    if (!this.browserPath) {
      for (const cache of [
        path.join(os.homedir(), 'Library/Caches/ms-playwright'),
        path.join(os.homedir(), '.cache/ms-playwright'),
      ]) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const entries = await fs.readdir(cache, { withFileTypes: true });
          for (const entry of entries.filter((item) => item.isDirectory() && /^chromium-\d+$/.test(item.name))
            .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))) {
            for (const suffix of [
              'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
              'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
              'chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium',
              'chrome-linux/chrome', 'chrome-linux64/chrome',
            ]) {
              candidates.push(path.join(cache, entry.name, suffix));
            }
          }
        } catch {
          // An absent or unreadable optional cache must not hide an installed Chrome.
        }
      }
    }
    for (const candidate of candidates) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await fs.access(candidate, constants.X_OK);
        // eslint-disable-next-line no-await-in-loop
        if ((await fs.stat(candidate)).isFile()) {
          return candidate;
        }
      } catch {
        // Try only known local browser locations; never install a browser.
      }
    }
    fail(503, 'Screenshot capture needs a locally installed Google Chrome or Chromium. Install/open Chrome and retry; Studio never downloads a browser.');
    return null;
  }

  async storage() {
    const project = await fs.realpath(this.project.directory);
    const directory = await privateDirectory(path.join(this.cacheDirectory, digest(project), 'screenshots'));
    await privateDirectory(path.join(directory, 'baselines'));
    return directory;
  }

  async exclusive(operation) {
    if (this.closed) {
      fail(503, 'The block workbench is closed.');
    }
    if (this.active) {
      fail(409, 'A screenshot operation is already running. Retry when it completes.');
    }
    this.active = Promise.resolve().then(operation);
    try {
      return await this.active;
    } finally {
      this.active = null;
    }
  }

  /**
   * POST /developer/screenshots with {name,page?,index?,variant?,width?,height?}.
   * `origin` is supplied by the server, never read from body. Returns
   * {id,name,page,index,variant,width,height,createdAt,currentUrl,baselineExists,
   * baselineUrl?,bytesEqual?}; byte equality is not a pixel-difference metric.
   */
  capture(body, { origin } = {}) {
    return this.exclusive(async () => {
      let base;
      try {
        base = new URL(origin);
      } catch {
        fail(400, 'A trusted loopback preview origin is required.');
      }
      if (!['http:', 'https:'].includes(base.protocol)
        || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
        || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
        fail(400, 'Screenshot targets must use the trusted loopback preview origin.');
      }
      const { width = 1280, height = 800 } = body || {};
      if (!Number.isInteger(width) || !Number.isInteger(height)
        || width < 320 || width > 1920 || height < 320 || height > 1440) {
        fail(400, 'Screenshot viewport must be 320–1920 pixels wide and 320–1440 pixels high.');
      }
      const sample = await this.resolve(body);
      const browser = await this.browser();
      const storage = await this.storage();
      const id = randomUUID();
      const directory = await privateDirectory(path.join(storage, id));
      // Chrome's singleton socket must fit the OS Unix-domain socket path limit.
      const profile = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'aem-shot-'));
      const current = path.join(directory, 'current.png');
      const key = digest(JSON.stringify([sample.name, sample.page, sample.index,
        [...sample.variants].sort(), width, height]));
      const baselinePath = path.join(storage, 'baselines', `${key}.png`);
      const url = new URL(`${ROUTE}/playground`, base.origin);
      const fields = {
        name: sample.name, index: sample.index, variant: sample.variants.join(' '), requestId: id,
      };
      if (sample.page) {
        fields.page = sample.page;
      }
      Object.entries(fields).forEach(([name, value]) => url.searchParams.set(name, value));
      try {
        const temporary = await privateDirectory(path.join(profile, 'temporary'));
        const { stdout } = await execute(browser, [
          '--headless=new', '--no-first-run', '--no-default-browser-check',
          '--disable-background-networking', '--disable-extensions', '--disable-sync',
          '--password-store=basic', '--use-mock-keychain', '--hide-scrollbars',
          '--force-device-scale-factor=1', '--run-all-compositor-stages-before-draw',
          '--virtual-time-budget=8000', '--timeout=15000',
          `--window-size=${width},${height}`, `--user-data-dir=${profile}`,
          `--screenshot=${current}`, '--dump-dom', url.href,
        ], {
          timeout: 25000,
          killSignal: 'SIGKILL',
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
          env: {
            PATH: process.env.PATH,
            HOME: os.homedir(),
            TMPDIR: temporary,
            TMP: temporary,
            TEMP: temporary,
          },
        });
        if (!/<html\b[^>]*\bdata-playground-status="ready"/.test(stdout)) {
          fail(502, 'The block playground did not finish loading. Open the playground to inspect its error and retry.');
        }
        const data = await png(current);
        await fs.chmod(current, 0o600);
        if (data.readUInt32BE(16) !== width || data.readUInt32BE(20) !== height) {
          fail(502, 'The browser produced an unexpected screenshot viewport.');
        }
        let previous;
        try {
          previous = await png(baselinePath);
          await fs.writeFile(path.join(directory, 'baseline.png'), previous, { flag: 'wx', mode: 0o600 });
        } catch (error) {
          if (error.code !== 'ENOENT') {
            throw error;
          }
        }
        const result = {
          id,
          name: sample.name,
          page: sample.page,
          index: sample.index,
          variant: sample.variants.join(' '),
          width,
          height,
          createdAt: new Date().toISOString(),
          currentUrl: `${ROUTE}/screenshots/${id}/current.png`,
          baselineExists: !!previous,
          ...(previous ? {
            baselineUrl: `${ROUTE}/screenshots/${id}/baseline.png`,
            bytesEqual: data.equals(previous),
          } : {}),
        };
        this.captures.set(id, {
          result, directory, baselinePath, storage,
        });
        if (this.captures.size > MAX_CAPTURES) {
          const [oldId, old] = this.captures.entries().next().value;
          this.captures.delete(oldId);
          await fs.rm(old.directory, { recursive: true, force: true });
        }
        return { ...result };
      } catch (error) {
        await fs.rm(directory, { recursive: true, force: true });
        if (error.status) {
          throw error;
        }
        const exit = error.signal || error.code;
        const reason = typeof exit === 'number' || /^SIG[A-Z]+$/.test(exit) ? ` (${exit})` : '';
        fail(502, error.killed
          ? 'Chrome screenshot timed out. Open the playground and retry.'
          : `Chrome could not capture this block${reason}. Open the playground and verify the local Chrome installation.`, error);
        return null;
      } finally {
        await fs.rm(profile, { recursive: true, force: true });
      }
    });
  }

  record(id) {
    if (typeof id !== 'string' || !ID.test(id)) {
      fail(400, 'Invalid screenshot identifier.');
    }
    const record = this.captures.get(id);
    if (!record) {
      fail(404, 'Screenshot expired or was not generated by this workbench.');
    }
    return record;
  }

  /**
   * GET /developer/screenshots/:id/:kind.png: {path,contentType:'image/png'}.
   * IDs are session-scoped, bounded to the 20 most recent successful captures.
   */
  async image(id, kind = 'current') {
    const record = this.record(id);
    if (!['current', 'baseline'].includes(kind)) {
      fail(400, 'Choose current or baseline screenshot.');
    }
    await privateDirectory(record.directory);
    const file = path.join(record.directory, `${kind}.png`);
    try {
      await png(file);
    } catch (error) {
      if (error.code === 'ENOENT') {
        fail(404, 'No screenshot baseline exists. Capture and explicitly save a baseline first.');
      }
      throw error;
    }
    return { path: file, contentType: 'image/png' };
  }

  /**
   * POST /developer/screenshots/baseline with {id}: promotes only a generated PNG
   * and returns updated capture metadata. Baselines persist across sessions.
   */
  baseline(body = {}) {
    return this.exclusive(async () => {
      const id = body?.id;
      const record = this.record(id);
      await privateDirectory(record.directory);
      await privateDirectory(path.dirname(record.baselinePath));
      const data = await png(path.join(record.directory, 'current.png'));
      const pending = containedPath(record.storage, `${id}.pending.png`);
      try {
        await fs.writeFile(pending, data, { mode: 0o600, flag: 'wx' });
        await fs.rename(pending, record.baselinePath);
        const snapshot = path.join(record.directory, 'baseline.png');
        // Unlinking replaces a known snapshot, never follows a linked destination.
        await fs.rm(snapshot, { force: true });
        await fs.writeFile(snapshot, data, { mode: 0o600, flag: 'wx' });
      } finally {
        await fs.rm(pending, { force: true });
      }
      Object.assign(record.result, {
        baselineExists: true,
        baselineUrl: `${ROUTE}/screenshots/${id}/baseline.png`,
        bytesEqual: true,
      });
      return { ...record.result };
    });
  }

  async close() {
    this.closed = true;
    await this.active?.catch(() => {});
    await Promise.all([...this.captures.values()].map(({ directory }) => fs.rm(directory, {
      recursive: true, force: true,
    })));
    this.captures.clear();
  }
}
