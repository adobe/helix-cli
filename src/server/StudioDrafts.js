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
import crypto from 'crypto';
import fs from 'fs/promises';
import { containedPath, readLocalFile } from '../local-files.js';

const MAX_VERSIONS = 20;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Pending drafts are recorded in their block folder so they survive a Studio restart.
const MARKER = '_studio/draft.json';
const MAX_FILE = 2 * 1024 * 1024;
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * Renames a block in JS and CSS: `.promo`, `promo-title` and `../promo/promo.js` follow the
 * new name, while longer names such as `promotion` or `x-promo` are left alone.
 */
export function renameTokens(text, from, to) {
  return text.replace(new RegExp(`(^|[^A-Za-z0-9_-])${escape(from)}(?![A-Za-z0-9_])`, 'g'), `$1${to}`);
}

/**
 * Renames a block in authored sample HTML. Only class names change, never visible text.
 */
export function renameClasses(html, from, to) {
  return html.replace(/(\sclass\s*=\s*)(["'])([^"']*)\2/gi, (match, prefix, quote, value) => {
    const classes = value.split(/(\s+)/).map((token) => {
      if (token === from) {
        return to;
      }
      return token.startsWith(`${from}-`) ? `${to}${token.slice(from.length)}` : token;
    });
    return `${prefix}${quote}${classes.join('')}${quote}`;
  });
}

/**
 * Tracks blocks drawn by the agent while the author reviews them. Each draft is a family of
 * versions: the original block and modified copies (blocks/<name>-v2, -v3…), each a complete
 * block that renders on its own. Accepting one version promotes it to blocks/<name> and
 * deletes every other version; discarding deletes them all.
 */
export default class StudioDrafts {
  constructor(project, blocks) {
    this.project = project;
    this.blocks = blocks;
    this.families = new Map();
    this.loaded = null;
  }

  /**
   * Restores drafts that were waiting for review when Studio last stopped.
   */
  load() {
    this.loaded ||= this.restore().catch((error) => {
      this.loaded = null;
      throw error;
    });
    return this.loaded;
  }

  async restore() {
    let entries;
    try {
      entries = await fs.readdir(await this.blocks.safePath('blocks'), { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') {
        return;
      }
      throw error;
    }
    for (const entry of entries.filter((item) => item.isDirectory() && NAME.test(item.name))) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const marker = await this.blocks.safePath(`blocks/${entry.name}/${MARKER}`);
        // eslint-disable-next-line no-await-in-loop
        const record = JSON.parse(await fs.readFile(marker, 'utf8'));
        const versions = Array.isArray(record.versions) ? record.versions : [];
        if (record.name === entry.name && versions[0] === entry.name
          && !this.families.has(entry.name)
          && versions.every((version, index) => !index || (NAME.test(version) && version.startsWith(`${entry.name}-v`)))) {
          const present = [];
          for (const version of versions) {
            // eslint-disable-next-line no-await-in-loop
            if (await this.exists(`blocks/${version}`)) {
              present.push(version);
            }
          }
          this.families.set(entry.name, present);
        }
      } catch {
        // Folders without a valid marker are ordinary project blocks.
      }
    }
  }

  async save(name) {
    const file = await this.blocks.safePath(`blocks/${name}/${MARKER}`, { missing: true });
    await fs.mkdir(path.dirname(file), { recursive: true });
    await this.blocks.safePath(`blocks/${name}/${MARKER}`, { missing: true });
    await fs.writeFile(file, `${JSON.stringify({ name, versions: this.families.get(name) }, null, 2)}\n`);
  }

  async start(name) {
    await this.load();
    this.families.set(name, [name]);
    await fs.mkdir(await this.blocks.safePath(`blocks/${name}`, { missing: true }), { recursive: true });
    await this.save(name);
  }

  async list() {
    await this.load();
    return Promise.all([...this.families.keys()].map((name) => this.describe(name)));
  }

  has(name) {
    return this.families.has(name);
  }

  /** True for every version of every pending draft; these stay out of the Blocks catalog. */
  hidden(blockName) {
    return [...this.families.values()].some((versions) => versions.includes(blockName));
  }

  family(name) {
    const versions = this.families.get(name);
    if (!versions) {
      fail(404, 'This drawn block is no longer waiting for review.');
    }
    return versions;
  }

  async describe(name) {
    await this.load();
    const versions = this.family(name);
    const ready = await this.blocks.projectBlocks();
    return {
      name,
      versions: versions.map((version, index) => ({
        name: version,
        label: index ? `Version ${version.slice(name.length + 2)}` : 'Original',
        ready: ready.includes(version),
      })),
    };
  }

  async exists(relative) {
    try {
      await fs.lstat(containedPath(this.project.directory, relative));
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') {
        return false;
      }
      throw error;
    }
  }

  /**
   * Copies a block folder under a new name, renaming its files and class names.
   */
  async copy(from, to) {
    const root = await fs.realpath(this.project.directory);
    const source = await this.blocks.safePath(`blocks/${from}`);
    const target = containedPath(await this.blocks.safePath('blocks'), to);
    const walk = async (directory, output) => {
      if (output !== target) {
        await fs.mkdir(output);
      }
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        const input = containedPath(source, path.relative(source, directory), entry.name);
        let { name } = entry;
        if (directory === source && name.startsWith(`${from}.`)) {
          name = `${to}${name.slice(from.length)}`;
        }
        const file = containedPath(target, path.relative(target, output), name);
        if (path.relative(source, input) === path.normalize(MARKER)) {
          // The draft record belongs to the original folder only.
        } else if (entry.isSymbolicLink()) {
          fail(403, 'Studio cannot copy blocks that contain symbolic links.');
        } else if (entry.isDirectory()) {
          // eslint-disable-next-line no-await-in-loop
          await walk(input, file);
        } else if (entry.isFile()) {
          // eslint-disable-next-line no-await-in-loop
          const { data } = await readLocalFile(
            // eslint-disable-next-line no-await-in-loop
            await this.blocks.safePath(path.relative(root, input).split(path.sep).join('/')),
            MAX_FILE,
          ).catch((error) => {
            if (error.status === 413) {
              fail(409, `${path.relative(source, input)} is too large to copy into a new version.`);
            }
            throw error;
          });
          let text = null;
          if (/\.(?:js|mjs|css)$/i.test(name)) {
            text = renameTokens(data.toString('utf8'), from, to);
          } else if (/\.html?$/i.test(name)) {
            text = renameClasses(data.toString('utf8'), from, to);
          }
          // eslint-disable-next-line no-await-in-loop
          await fs.writeFile(file, text === null ? data : text, { flag: 'wx' });
        }
      }
    };
    // Never merge into or delete an existing folder: creating the target fails if it exists.
    await fs.mkdir(target);
    try {
      await walk(source, target);
    } catch (error) {
      await fs.rm(target, { recursive: true, force: true });
      throw error;
    }
  }

  /**
   * Creates the next version of a draft as a copy of `from`, ready for the agent to modify.
   */
  async branch(name, from) {
    await this.load();
    const versions = this.family(name);
    if (!versions.includes(from)) {
      fail(400, 'Choose a version of this block to modify.');
    }
    if (versions.length >= MAX_VERSIONS) {
      fail(409, `This block already has ${MAX_VERSIONS} versions. Accept or discard some before making more.`);
    }
    if (!(await this.blocks.projectBlocks()).includes(from)) {
      fail(409, 'This version has no block script yet. Ask the agent to finish it, or choose another version.');
    }
    let number = versions.length + 1;
    // eslint-disable-next-line no-await-in-loop
    while (await this.exists(`blocks/${name}-v${number}`)) {
      number += 1;
    }
    const version = `${name}-v${number}`;
    await this.copy(from, version);
    versions.push(version);
    await this.save(name);
    return version;
  }

  async remove(version) {
    try {
      await fs.rm(await this.blocks.safePath(`blocks/${version}`), { recursive: true, force: true });
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
  }

  /** Forgets a version that could not be started and deletes its copy. */
  async drop(name, version) {
    const versions = this.family(name);
    if (version !== name && versions.includes(version)) {
      versions.splice(versions.indexOf(version), 1);
      await this.remove(version);
      await this.save(name);
    }
  }

  async accept(name, chosen) {
    await this.load();
    const versions = this.family(name);
    const version = chosen ?? versions.at(-1);
    if (!versions.includes(version)) {
      fail(400, 'Choose a version of this block to accept.');
    }
    if (!(await this.blocks.projectBlocks()).includes(version)) {
      fail(409, `The agent did not create blocks/${version}/${version}.js. Choose another version, discard the block, or ask the agent to finish it.`);
    }
    if (version !== name) {
      const backup = `.studio-draft-${crypto.randomBytes(6).toString('hex')}`;
      const original = await this.exists(`blocks/${name}`);
      if (original) {
        await fs.rename(await this.blocks.safePath(`blocks/${name}`), containedPath(this.project.directory, 'blocks', backup));
      }
      try {
        await this.copy(version, name);
      } catch (error) {
        if (original) {
          await fs.rm(containedPath(this.project.directory, 'blocks', name), { recursive: true, force: true });
          await fs.rename(containedPath(this.project.directory, 'blocks', backup), containedPath(this.project.directory, 'blocks', name));
        }
        throw error;
      }
      if (original) {
        await fs.rm(containedPath(this.project.directory, 'blocks', backup), { recursive: true, force: true });
      }
    }
    for (const other of versions.filter((candidate) => candidate !== name)) {
      // eslint-disable-next-line no-await-in-loop
      await this.remove(other);
    }
    await fs.rm(await this.blocks.safePath(`blocks/${name}/${MARKER}`, { missing: true }), { force: true });
    this.families.delete(name);
    return {
      name, accepted: true, version, discarded: versions.length - 1,
    };
  }

  async discard(name) {
    await this.load();
    const versions = this.family(name);
    for (const version of versions) {
      // eslint-disable-next-line no-await-in-loop
      await this.remove(version);
    }
    this.families.delete(name);
    return { name, discarded: true, versions: versions.length };
  }
}
