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
import { execFile } from 'child_process';
import { promisify } from 'util';
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import { select } from 'hast-util-select';
import { toHtml } from 'hast-util-to-html';
import { getFetch } from '../fetch-utils.js';
import StudioPages, { sanitize } from './StudioPages.js';
import StudioBlocksUI from './StudioBlocksUI.js';
import { containedPath, readLocalFile } from '../local-files.js';

const REPOSITORY = 'adobe/aem-block-collection';
const execute = promisify(execFile);
const SAMPLE_ORIGIN = 'https://main--aem-block-collection--adobe.aem.page';
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MEDIA = /^media_[0-9a-f]+\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
const MEDIA_LIMIT = 10 * 1024 * 1024;
const IMPORTS = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)['"](\.[^'"]+)['"]/g;
const RUNTIME = new Set(['scripts/aem.js', 'scripts/scripts.js']);
const SYSTEM = new Set(['header', 'footer']);
export const SAMPLE_FILE = '_studio/sample.html';
const DESCRIPTIONS = {
  accordion: 'Expandable panels for FAQs and long, scannable content.',
  cards: 'A grid of cards, each with an optional image and text.',
  carousel: 'Rotating slides with images, headings and calls to action.',
  columns: 'Side-by-side content in two or more columns.',
  embed: 'Embeds YouTube, Vimeo or social posts from a link.',
  footer: 'Site-wide footer loaded automatically from /footer.',
  form: 'A form generated from a spreadsheet definition.',
  fragment: 'Reuses the content of another page, such as a shared promo.',
  header: 'Site-wide navigation loaded automatically from /nav.',
  hero: 'A large opening image with a heading and call to action.',
  modal: 'Opens linked content in a dialog.',
  quote: 'A highlighted quotation with attribution.',
  search: 'Site search backed by the query index.',
  table: 'Tabular data, with optional header and striping variants.',
  tabs: 'Tabbed panels that switch between related content.',
  video: 'A video player for hosted or linked videos.',
};
const resolveImport = (file, specifier) => path.posix.join(path.posix.dirname(file), specifier);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function checkName(name) {
  if (!NAME.test(name)) {
    fail(400, 'Invalid block name.');
  }
}

async function fetchText(url, options = {}) {
  const response = await getFetch()(url, {
    ...options,
    headers: { 'user-agent': '@adobe/aem-cli' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    fail(502, `Unable to fetch the Adobe block collection (${response.status}).`);
  }
  const text = await response.text();
  if (Buffer.byteLength(text) > 4 * 1024 * 1024) {
    fail(502, 'Collection resource is too large.');
  }
  return text;
}

async function fetchMedia(url) {
  const response = await getFetch()(url, {
    headers: { 'user-agent': '@adobe/aem-cli' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    throw new Error(`media ${response.status}`);
  }
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > MEDIA_LIMIT) {
    throw new Error('media too large');
  }
  return data;
}

function collectMedia(node, found = new Map()) {
  for (const key of ['src', 'srcSet']) {
    const value = node.properties?.[key];
    if (typeof value === 'string') {
      for (const candidate of key === 'srcSet' ? value.split(',') : [value]) {
        const [address] = candidate.trim().split(/\s+/);
        try {
          const url = new URL(address);
          const file = url.pathname.split('/').pop();
          if (url.origin === SAMPLE_ORIGIN && MEDIA.test(file)) {
            found.set(address, { file, original: `${url.origin}${url.pathname}`, search: url.search });
          }
        } catch {
          // Non-absolute URLs are not collection media.
        }
      }
    }
  }
  node.children?.forEach((child) => collectMedia(child, found));
  return found;
}

function rewriteMedia(node, local) {
  for (const key of ['src', 'srcSet']) {
    const value = node.properties?.[key];
    if (key === 'srcSet' && typeof value === 'string') {
      // eslint-disable-next-line no-param-reassign
      node.properties[key] = value.split(',').map((candidate) => {
        const [address, ...descriptor] = candidate.trim().split(/\s+/);
        return [local.get(address) || address, ...descriptor].join(' ');
      }).join(', ');
    } else if (local.has(value)) {
      // eslint-disable-next-line no-param-reassign
      node.properties[key] = local.get(value);
    }
  }
  node.children?.forEach((child) => rewriteMedia(child, local));
}

export default class StudioBlocks {
  constructor(project) {
    this.project = project;
    this.catalogPromise = null;
    this.pages = new StudioPages(project);
    this.blocksUI = new StudioBlocksUI();
  }

  async safePath(relative, { missing = false } = {}) {
    const root = await fs.realpath(this.project.directory);
    containedPath(root, relative);
    let resolved = root;
    for (const segment of relative.split('/')) {
      resolved = containedPath(root, path.relative(root, resolved), segment);
      // eslint-disable-next-line no-await-in-loop
      const stat = await fs.lstat(resolved).catch((error) => {
        if (missing && error.code === 'ENOENT') {
          return null;
        }
        throw error;
      });
      if (stat?.isSymbolicLink()) {
        fail(403, 'Studio cannot read or install blocks through symbolic links.');
      }
    }
    return resolved;
  }

  async projectBlocks() {
    let directory;
    try {
      directory = await this.safePath('blocks');
    } catch (error) {
      if (error.code === 'ENOENT') {
        return [];
      }
      throw error;
    }
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const blocks = await Promise.all(entries.filter((entry) => entry.isDirectory()
      && NAME.test(entry.name)).map(async ({ name }) => {
      try {
        const file = await this.safePath(`blocks/${name}/${name}.js`);
        return (await fs.lstat(file)).isFile() ? name : null;
      } catch (error) {
        if (error.code === 'ENOENT' || error.status === 403) {
          return null;
        }
        throw error;
      }
    }));
    return blocks.filter(Boolean).sort();
  }

  summary(name, { inProject = false, inCollection = false, origin = null } = {}) {
    return {
      name,
      title: name.split('-').map((word) => word[0].toUpperCase() + word.slice(1)).join(' '),
      description: DESCRIPTIONS[name] || (inProject ? 'Custom block in this project.' : 'Block from the Adobe block collection.'),
      inProject,
      inCollection,
      installed: inProject,
      origin,
      system: SYSTEM.has(name),
      usage: [],
      sourceUrl: inCollection ? `https://github.com/${REPOSITORY}/tree/${this.collectionRef || 'main'}/blocks/${name}` : null,
      exampleUrl: inCollection ? `${SAMPLE_ORIGIN}/block-collection/${name}` : null,
      files: [],
      editorUrl: null,
    };
  }

  async describeProject(name) {
    const root = await fs.realpath(this.project.directory);
    const directory = await this.safePath(`blocks/${name}`);
    const files = (await fs.readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => `blocks/${name}/${entry.name}`).sort();
    let origin = 'project';
    try {
      const provenance = JSON.parse(await fs.readFile(await this.safePath(`blocks/${name}/.aem-collection.json`), 'utf8'));
      if (provenance.repository === REPOSITORY) {
        origin = 'collection';
      }
    } catch {
      // Blocks without provenance are project-authored or copied from the boilerplate.
    }
    let library = {};
    try {
      const provenance = JSON.parse(await fs.readFile(await this.safePath(`blocks/${name}/.aem-blocks-ui.json`), 'utf8'));
      if (provenance.library === 'blocks-ui' && provenance.name === name) {
        origin = 'blocks-ui';
        library = this.blocksUI.describe({
          name, title: provenance.title, description: provenance.description,
        });
      }
    } catch {
      // Other project blocks do not have a Blocks UI source record.
    }
    return {
      files,
      origin,
      ...library,
      editorUrl: `vscode://file${encodeURI(path.join(root, 'blocks', name, `${name}.js`).split(path.sep).join('/'))}`,
    };
  }

  async catalog() {
    if (!this.catalogPromise) {
      this.catalogPromise = this.githubCatalog()
        .catch(async () => JSON.parse(await fetchText(`https://api.github.com/repos/${REPOSITORY}/git/trees/main?recursive=1`, { cache: 'no-store' })))
        .then((catalog) => {
          if (!/^[0-9a-f]{40}$/.test(catalog.sha) || !Array.isArray(catalog.tree)
            || catalog.truncated) {
            fail(502, 'The block collection catalog is incomplete.');
          }
          this.collectionRef = catalog.sha;
          return catalog.tree.filter((entry) => entry.type === 'blob' && ['100644', '100755'].includes(entry.mode))
            .map((entry) => ({ ...entry, ref: catalog.sha }));
        }).catch((error) => {
          this.catalogPromise = null;
          throw error;
        });
    }
    return this.catalogPromise;
  }

  // eslint-disable-next-line class-methods-use-this
  async githubCatalog() {
    // Let gh use the author's existing credentials without copying a token into Studio.
    const { stdout } = await execute('gh', [
      'api', '--hostname', 'github.com',
      `/repos/${REPOSITORY}/git/trees/main?recursive=1`,
    ], {
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat' },
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  }

  async collectionNames() {
    return (await this.catalog()).map(({ path: file }) => {
      const match = /^blocks\/([a-z0-9-]+)\/\1\.js$/.exec(file);
      return match?.[1];
    }).filter(Boolean);
  }

  /**
   * Lists project and collection blocks together, with local usage for each block.
   */
  async list(source = 'all', { refresh = false } = {}) {
    if (refresh) {
      this.catalogPromise = null;
    }
    if (source === 'blocks-ui') {
      return this.listBlocksUI();
    }
    if (!['all', 'project', 'collection'].includes(source)) {
      fail(400, 'Choose all, project or collection blocks.');
    }
    const [installed, usage] = await Promise.all([this.projectBlocks(), this.pages.usage()]);
    let collection = [];
    let collectionError = null;
    try {
      collection = source === 'project' ? [] : await this.collectionNames();
    } catch (error) {
      collectionError = `Adobe block collection unavailable: ${error.message}`;
    }
    const names = new Set(source === 'collection' ? collection : [...installed, ...collection]);
    const blocks = await Promise.all([...names].sort().map(async (name) => {
      const inProject = installed.includes(name);
      const block = this.summary(name, { inProject, inCollection: collection.includes(name) });
      if (inProject) {
        Object.assign(block, await this.describeProject(name));
        // Project blocks render live in the local playground when there is authored content
        // to show: a use on a page, or a sample written next to the block.
        block.livePreview = !SYSTEM.has(name)
          && (usage.has(name) || await this.hasSample(name));
      }
      block.usage = [...(usage.get(name)?.pages || [])].sort();
      return block;
    }));
    return { blocks, collectionError, collectionRef: this.collectionRef || null };
  }

  async hasSample(name) {
    try {
      return (await fs.stat(await this.safePath(`blocks/${name}/${SAMPLE_FILE}`))).isFile();
    } catch {
      return false;
    }
  }

  async listBlocksUI() {
    const [installed, usage] = await Promise.all([this.projectBlocks(), this.pages.usage()]);
    const project = new Map(await Promise.all(installed.map(async (name) => [
      name, await this.describeProject(name),
    ])));
    let entries = [];
    let collectionError = null;
    try {
      entries = await this.blocksUI.entries();
    } catch (error) {
      collectionError = `Blocks UI unavailable: ${error.message}`;
    }
    const names = new Set([
      ...entries.map((entry) => entry.name),
      ...installed.filter((name) => project.get(name).origin === 'blocks-ui'),
    ]);
    const blocks = [...names].sort().map((name) => {
      const local = project.get(name);
      const inProject = local?.origin === 'blocks-ui';
      const entry = entries.find((candidate) => candidate.name === name) || { name };
      return {
        ...this.summary(name, { inProject }),
        ...this.blocksUI.describe(entry),
        ...(inProject ? local : {}),
        conflict: local && !inProject ? `The project already has ${name}. Existing blocks are never overwritten.` : '',
        usage: [...(usage.get(name)?.pages || [])].sort(),
      };
    });
    return { blocks, collectionError };
  }

  /**
   * Copies collection sample images next to the page so local previews render them like
   * pulled content (./media_<hash>.<ext>). Files that cannot be fetched keep their remote URL.
   */
  // eslint-disable-next-line class-methods-use-this
  async localizeMedia(tree, directory) {
    const found = collectMedia(tree);
    const downloads = new Map();
    const local = new Map();
    for (const [value, { file, original, search }] of found) {
      if (!downloads.has(file)) {
        downloads.set(file, (async () => {
          const data = await fetchMedia(original);
          await fs.writeFile(containedPath(directory, file), data, { flag: 'wx' }).catch((error) => {
            // Media names are content hashes, so an existing file already holds this image.
            if (error.code !== 'EEXIST') {
              throw error;
            }
          });
        })().then(() => true, () => false));
      }
      // eslint-disable-next-line no-await-in-loop
      if (await downloads.get(file)) {
        local.set(value, `./${file}${search}`);
      }
    }
    rewriteMedia(tree, local);
    return local.size;
  }

  async sample(name, source, { mediaDirectory } = {}) {
    checkName(name);
    if (source === 'blocks-ui') {
      let html;
      try {
        const record = JSON.parse(await fs.readFile(await this.safePath(`blocks/${name}/.aem-blocks-ui.json`), 'utf8'));
        if (record.library === 'blocks-ui' && record.name === name) {
          html = await fs.readFile(await this.safePath(`blocks/${name}/_blocks-ui/sample.html`), 'utf8');
        }
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw error;
        }
      }
      if (!html) {
        html = (await this.blocksUI.bundle(name)).files.get('_blocks-ui/sample.html');
      }
      const tree = unified().use(rehypeParse, { fragment: true }).parse(html);
      const block = select(`.${name}`, tree);
      if (!block) {
        fail(502, 'Blocks UI sample has no matching block.');
      }
      return {
        html: toHtml(sanitize(block, `https://gargadobe.github.io/blocks-ui/previews/${name}/`)),
        starter: false,
        source: 'blocks-ui',
      };
    }
    const starter = { html: `<div class="${name}"><div><div><p>Edit ${name} content here.</p></div></div></div>`, starter: true };
    if (source === 'project') {
      if (!(await this.projectBlocks()).includes(name)) {
        fail(404, 'Block not found in this project.');
      }
      const used = (await this.pages.usage()).get(name);
      if (used) {
        return { html: used.sample, starter: false, from: used.from };
      }
      const draft = await this.draftSample(name);
      return draft ? { html: draft, starter: false, from: 'sample' } : starter;
    }
    if (source !== 'collection') {
      fail(400, 'Choose project or collection blocks.');
    }
    if (!(await this.collectionNames()).includes(name)) {
      fail(404, 'Block not found in the Adobe collection.');
    }
    try {
      const text = await fetchText(`${SAMPLE_ORIGIN}/block-collection/${name}.plain.html`);
      const tree = unified().use(rehypeParse, { fragment: true }).parse(text);
      const block = select(`.${name}`, tree);
      if (block) {
        // Only authored content belongs in a sample, never active embedded code.
        const clean = sanitize(block, `${SAMPLE_ORIGIN}/block-collection/${name}`);
        const media = mediaDirectory ? await this.localizeMedia(clean, mediaDirectory) : 0;
        return { html: toHtml(clean), starter: false, media };
      }
    } catch {
      // Unavailable sample pages still get an editable starter row.
    }
    return starter;
  }

  /**
   * Sample content written next to a block, for example by the agent that built it from a
   * sketch. Returns sanitized canonical block HTML, or null when the block has no sample.
   */
  async draftSample(name) {
    checkName(name);
    let text;
    try {
      const file = await this.safePath(`blocks/${name}/${SAMPLE_FILE}`);
      text = (await readLocalFile(file, 256 * 1024)).data.toString('utf8');
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code) || error.status) {
        return null;
      }
      throw error;
    }
    const tree = unified().use(rehypeParse, { fragment: true }).parse(text);
    const block = select(`div.${name}`, tree);
    if (!block) {
      return null;
    }
    const clean = sanitize(block, `/blocks/${name}/_studio/`);
    const classes = (clean.properties.className || []).map(String)
      .filter((token, index) => index > 0 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(token));
    clean.properties = { ...clean.properties, className: [name, ...classes] };
    return toHtml(clean);
  }

  async reserve(name) {
    const root = await fs.realpath(this.project.directory);
    await fs.mkdir(path.join(root, 'blocks')).catch((error) => {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    });
    const blocksDirectory = await this.safePath('blocks');
    const destination = containedPath(blocksDirectory, name);
    await fs.mkdir(destination).catch((error) => {
      if (error.code === 'EEXIST') {
        fail(409, `Block "${name}" already exists. Project blocks are never overwritten.`);
      }
      throw error;
    });
    return { blocksDirectory, destination };
  }

  /**
   * Scaffolds a new custom block with a decorate function and stylesheet.
   */
  async create(name) {
    checkName(name);
    if (SYSTEM.has(name)) {
      fail(400, `"${name}" is reserved for the site-wide ${name}.`);
    }
    const { destination } = await this.reserve(name);
    try {
      await fs.writeFile(containedPath(destination, `${name}.js`), `/**
 * Decorates the ${name} block. Each row of the authored block is a direct child div,
 * and each cell of the row is a child of that div.
 * @param {Element} block The block element
 */
export default function decorate(block) {
  [...block.children].forEach((row) => {
    row.classList.add('${name}-row');
    [...row.children].forEach((cell) => cell.classList.add('${name}-cell'));
  });
}
`, { flag: 'wx' });
      await fs.writeFile(containedPath(destination, `${name}.css`), `.${name} .${name}-row {
  display: flex;
  flex-wrap: wrap;
  gap: 24px;
  padding: 16px 0;
}

.${name} .${name}-cell {
  flex: 1 1 240px;
}
`, { flag: 'wx' });
    } catch (error) {
      await fs.rm(destination, { recursive: true, force: true });
      throw error;
    }
    return { ...this.summary(name, { inProject: true }), ...(await this.describeProject(name)) };
  }

  /**
   * Removes an unused project block that no other block imports.
   */
  async remove(name) {
    checkName(name);
    if (SYSTEM.has(name)) {
      fail(409, `The ${name} block is used automatically on every page and cannot be removed.`);
    }
    const installed = await this.projectBlocks();
    if (!installed.includes(name)) {
      fail(404, 'Block not found in this project.');
    }
    const used = (await this.pages.usage()).get(name);
    if (used) {
      fail(409, `Remove ${name} from ${[...used.pages].sort().join(', ')} before deleting its code.`);
    }
    for (const other of installed.filter((candidate) => candidate !== name)) {
      // eslint-disable-next-line no-await-in-loop
      const { files } = await this.describeProject(other);
      for (const file of files.filter((candidate) => candidate.endsWith('.js'))) {
        // eslint-disable-next-line no-await-in-loop
        const source = await fs.readFile(await this.safePath(file), 'utf8');
        if (source.includes(`../${name}/`) || source.includes(`blocks/${name}/`)) {
          fail(409, `The ${other} block depends on ${name}. Remove ${other} first.`);
        }
      }
    }
    await fs.rm(await this.safePath(`blocks/${name}`), { recursive: true });
    return { name, removed: true };
  }

  async install(name, source = 'collection') {
    checkName(name);
    if (source === 'blocks-ui') {
      const installed = await this.projectBlocks();
      if (installed.includes(name)) {
        fail(409, `Block "${name}" already exists. Project blocks are never overwritten.`);
      }
      const { files, entry } = await this.blocksUI.bundle(name);
      const { destination } = await this.reserve(name);
      try {
        for (const [file, text] of files) {
          const output = containedPath(destination, file);
          // eslint-disable-next-line no-await-in-loop
          await fs.mkdir(path.dirname(output), { recursive: true });
          // eslint-disable-next-line no-await-in-loop
          await fs.writeFile(output, text, { flag: 'wx' });
        }
      } catch (error) {
        await fs.rm(destination, { recursive: true, force: true });
        throw error;
      }
      return {
        ...this.summary(name, { inProject: true }),
        ...entry,
        ...(await this.describeProject(name)),
      };
    }
    if (source !== 'collection') {
      fail(400, 'Choose collection or blocks-ui as the install source.');
    }
    const catalog = await this.catalog();
    const ref = catalog[0]?.ref;
    const raw = `https://raw.githubusercontent.com/${REPOSITORY}/${ref}`;
    const prefix = `blocks/${name}/`;
    const entries = catalog.filter(({ path: file }) => file.startsWith(prefix));
    if (!entries.some(({ path: file }) => file === `${prefix}${name}.js`)) {
      fail(404, 'Block not found in the Adobe collection.');
    }
    const resources = new Map();
    const destinations = new Map();
    const fetchResource = async (file) => {
      if (resources.has(file)) {
        return;
      }
      if (!catalog.some((entry) => entry.path === file)) {
        fail(422, `Collection dependency not found: ${file}`);
      }
      const text = /\.(?:js|css|svg|json|html|md|txt)$/i.test(file)
        ? await fetchText(`${raw}/${file}`) : await fetchMedia(`${raw}/${file}`);
      resources.set(file, text);
      destinations.set(file, file.startsWith(prefix) ? file : `${prefix}_collection/${file}`);
      if (file.endsWith('.js')) {
        for (const [, imported] of text.matchAll(IMPORTS)) {
          const dependency = resolveImport(file, imported);
          if (RUNTIME.has(dependency)
            || (dependency.startsWith('blocks/') && !dependency.startsWith(prefix))) {
            // Preserve the site's runtime and dependent blocks, rather than replacing them.
            // eslint-disable-next-line no-await-in-loop
            await this.safePath(dependency).catch(() => fail(422, `Install the required project dependency first: ${dependency}`));
          } else if (dependency.startsWith('scripts/') || dependency.startsWith(prefix)) {
            // eslint-disable-next-line no-await-in-loop
            await fetchResource(dependency);
          } else {
            fail(422, `Unsupported collection dependency: ${dependency}`);
          }
        }
      }
    };
    const root = await fs.realpath(this.project.directory);
    await fs.mkdir(path.join(root, 'blocks')).catch((error) => {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    });
    const blocksDirectory = await this.safePath('blocks');
    const destination = containedPath(blocksDirectory, name);
    try {
      await fs.lstat(destination);
      fail(409, `Block "${name}" already exists. Project blocks are never overwritten.`);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
    for (const entry of entries) {
      // eslint-disable-next-line no-await-in-loop
      await fetchResource(entry.path);
    }
    const license = await fetchText(`${raw}/LICENSE`);
    const temporary = await fs.mkdtemp(containedPath(blocksDirectory, `.aem-install-${name}-`));
    try {
      for (const [file, text] of resources) {
        const relative = destinations.get(file);
        const rewritten = file.endsWith('.js')
          ? text.replace(IMPORTS, (match, imported) => {
            const dependency = resolveImport(file, imported);
            const mapped = destinations.get(dependency) || dependency;
            let local = path.posix.relative(path.posix.dirname(relative), mapped);
            if (!local.startsWith('.')) {
              local = `./${local}`;
            }
            return match.replace(imported, local);
          }) : text;
        const output = containedPath(temporary, relative.slice(prefix.length));
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(path.dirname(output), { recursive: true });
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(output, rewritten);
      }
      await fs.writeFile(path.join(temporary, 'LICENSE'), license);
      await fs.writeFile(path.join(temporary, '.aem-collection.json'), `${JSON.stringify({ repository: REPOSITORY, ref, name }, null, 2)}\n`);
      await fs.mkdir(destination).catch((error) => {
        if (error.code === 'EEXIST') {
          fail(409, `Block "${name}" already exists. Project blocks are never overwritten.`);
        }
        throw error;
      });
      try {
        const options = { recursive: true, force: false, errorOnExist: true };
        await Promise.all((await fs.readdir(temporary)).map((entry) => fs.cp(
          containedPath(temporary, entry),
          containedPath(destination, entry),
          options,
        )));
      } catch (error) {
        // The destination was created by this install, so a partial copy is safe to remove.
        await fs.rm(destination, { recursive: true, force: true });
        throw error;
      }
      return {
        ...this.summary(name, { inProject: true, inCollection: true }),
        ...(await this.describeProject(name)),
      };
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  }
}
