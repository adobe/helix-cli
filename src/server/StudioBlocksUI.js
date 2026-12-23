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
import fs from 'fs/promises';
import crypto from 'crypto';
import { getFetch } from '../fetch-utils.js';
import { containedPath, readLocalFile } from '../local-files.js';

export const BLOCKS_UI_ORIGIN = 'https://gargadobe.github.io/blocks-ui';
const LICENSE_URL = 'https://raw.githubusercontent.com/gargadobe/blocks-ui/main/LICENSE';
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// These use site-wide fragments or authored forms, not Studio's row/cell content contract.
const EXCLUDED = new Set(['header', 'footer', 'contact-form']);
const LIMIT = 4 * 1024 * 1024;
const FOUNDATION = ['styles/tokens.css', 'styles/base.css'];

function fail(message) {
  throw Object.assign(new Error(`Blocks UI: ${message}`), { status: 502 });
}

async function localText(root, relative) {
  const directory = await fs.realpath(root);
  containedPath(directory, relative);
  let file = directory;
  for (const segment of relative.split('/')) {
    file = containedPath(directory, path.relative(directory, file), segment);
    // eslint-disable-next-line no-await-in-loop
    if ((await fs.lstat(file)).isSymbolicLink()) {
      fail('source files must not be symbolic links.');
    }
  }
  return (await readLocalFile(file, LIMIT)).data.toString('utf8');
}

async function remoteText(url) {
  const response = await getFetch()(url, {
    headers: { 'user-agent': '@adobe/aem-cli' },
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
  });
  if (!response.ok) {
    fail(`unable to download source (${response.status}).`);
  }
  const text = await response.text();
  if (Buffer.byteLength(text) > LIMIT) {
    fail('registry resource is too large.');
  }
  return text;
}

export default class StudioBlocksUI {
  constructor(directory = process.env.AEM_BLOCKS_UI_PATH) {
    this.directory = directory ? path.resolve(directory) : null;
    this.pending = null;
  }

  async registry() {
    if (!this.pending || this.directory) {
      this.pending = (async () => {
        const text = this.directory
          ? await localText(this.directory, 'dist/r/registry.json')
          : await remoteText(`${BLOCKS_UI_ORIGIN}/r/registry.json`);
        const registry = JSON.parse(text);
        if (registry.name !== 'blocks-ui' || !Array.isArray(registry.items)
          || registry.items.some((item) => !item || typeof item.name !== 'string' || !NAME.test(item.name))
          || new Set(registry.items.map(({ name }) => name)).size !== registry.items.length) {
          fail('invalid or duplicate registry entries.');
        }
        return registry;
      })().catch((error) => {
        this.pending = null;
        throw error;
      });
    }
    return this.pending;
  }

  async entries() {
    const { items } = await this.registry();
    return items.filter((item) => item.type === 'registry:block' && !EXCLUDED.has(item.name));
  }

  // eslint-disable-next-line class-methods-use-this
  describe(entry) {
    return {
      title: typeof entry.title === 'string' ? entry.title.slice(0, 100)
        : entry.name.split('-').map((word) => word[0].toUpperCase() + word.slice(1)).join(' '),
      description: typeof entry.description === 'string' ? entry.description.slice(0, 500) : 'Reusable block from Blocks UI.',
      sourceUrl: `https://github.com/gargadobe/blocks-ui/tree/main/blocks/${entry.name}`,
      exampleUrl: `${BLOCKS_UI_ORIGIN}/previews/${entry.name}/`,
      inBlocksUI: true,
      sampleSource: 'blocks-ui',
      licenseStatus: 'pending',
    };
  }

  async bundle(name) {
    const registry = await this.registry();
    const item = registry.items.find((entry) => entry.name === name
      && entry.type === 'registry:block' && !EXCLUDED.has(name));
    if (!item) {
      throw Object.assign(new Error('Block not found in Blocks UI.'), { status: 404 });
    }
    if (!Array.isArray(item.dependencies || []) || !Array.isArray(item.registryDependencies || [])
      || (item.dependencies || []).length
      || (item.registryDependencies || []).some((dependency) => dependency !== 'foundation')) {
      fail('this block needs dependencies that the AEM adapter does not support.');
    }
    const foundation = registry.items.find((entry) => entry.name === 'foundation');
    const readFiles = async (entry, expected) => {
      if (!entry || !Array.isArray(entry.files) || entry.files.length !== expected.length
        || entry.files.some((file) => !file || !expected.includes(file.path)
          || (file.target && file.target !== file.path))
        || new Set(entry.files.map((file) => file.path)).size !== expected.length) {
        fail('unexpected source paths. Nothing has been installed.');
      }
      return Promise.all(expected.map(async (relative) => {
        const file = entry.files.find((candidate) => candidate.path === relative);
        const text = this.directory ? await localText(this.directory, relative) : file.content;
        if (typeof text !== 'string' || Buffer.byteLength(text) > LIMIT) {
          fail('missing or oversized file contents.');
        }
        return [relative, text];
      }));
    };
    const prefix = `blocks/${name}/${name}`;
    const sources = new Map([
      ...await readFiles(item, ['html', 'css', 'js'].map((extension) => `${prefix}.${extension}`)),
      ...await readFiles(foundation, FOUNDATION),
    ]);
    const license = this.directory
      ? await localText(this.directory, 'LICENSE') : await remoteText(LICENSE_URL);
    const files = new Map([
      ['_blocks-ui/canonical.js', sources.get(`${prefix}.js`)],
      ['_blocks-ui/canonical.css', sources.get(`${prefix}.css`)],
      ['_blocks-ui/sample.html', sources.get(`${prefix}.html`)],
      ['LICENSE.blocks-ui', license],
    ]);
    for (const file of FOUNDATION) {
      const css = sources.get(file).replaceAll(':root', '.blocks-ui-root')
        .replace(/\b(?:body|html)(?=\s*\{)/g, '.blocks-ui-root');
      files.set(`_blocks-ui/${path.posix.basename(file)}`, css);
    }
    files.set('_blocks-ui/adapter.js', await fs.readFile(new URL('./studio-blocks-ui-adapter.js', import.meta.url), 'utf8'));
    files.set(`${name}.js`, 'import decorate from \'./_blocks-ui/canonical.js\';\nimport adapt from \'./_blocks-ui/adapter.js\';\n\nexport default function decorateBlock(block) {\n  return adapt(block, decorate);\n}\n');
    files.set(`${name}.css`, `/* Blocks UI styles are isolated inside the shadow root. */\n.${name} { display: block; }\n`);
    files.set('.aem-blocks-ui.json', `${JSON.stringify({
      library: 'blocks-ui',
      name,
      title: item.title,
      description: item.description,
      version: item.meta?.version || null,
      licenseStatus: 'pending',
      source: this.directory ? 'local-checkout' : `${BLOCKS_UI_ORIGIN}/r/registry.json`,
      hashes: Object.fromEntries([...sources].map(([file, text]) => [
        file, crypto.createHash('sha256').update(text).digest('hex'),
      ])),
    }, null, 2)}\n`);
    return { files, entry: this.describe(item) };
  }
}
