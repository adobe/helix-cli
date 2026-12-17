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
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import processQueue from '@adobe/helix-shared-process-queue';
import CloneCommand from '../content/clone.cmd.js';
import {
  CONTENT_DIR, CONFIG_FILE, CONTENT_IO_CONCURRENCY, readContentConfig,
} from '../content/content-shared.js';
import { DaClient, isSameDaAdmin, resolveDaAdmin } from '../content/da-api.js';
import importSiteContent, {
  fetchImportedPage, readImportBaseline, readSiteSource, recordImportedPages, saveContentBaseline,
} from '../content/site-import.js';
import { contentDirectory } from '../content/studio-workspace.js';

export const RESET_TARGETS = ['content', 'code', 'both'];
const STAGING = '.aem-studio-reset-';
const MAX_FILE = 8 * 1024 * 1024;
const fail = (status, message) => Object.assign(new Error(message), { status });
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const random = () => crypto.randomBytes(8).toString('hex');
const page = (file) => /\.html$/.test(file) && !file.split('/').some((part) => !part || part.startsWith('.') || part === '..');

// Untracked files that `git clean` must never remove: local content, credentials and Studio state.
const PRESERVED = [
  '/content/', '.env', '.env.*', '.hlx/', '.da-token*', '.hlx-token*', 'id_rsa*', 'id_ed25519*',
  '*.pem', '*.key', '.aem*', `/${STAGING}*`,
];

async function exists(file) {
  try {
    return await fs.promises.lstat(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

/**
 * Discards local code and content changes and replaces them with the remote versions.
 */
export default class StudioReset {
  constructor(project, changes) {
    this.directory = project.directory;
    this.log = project.log || console;
    this.changes = changes;
  }

  async run(target) {
    if (!RESET_TARGETS.includes(target)) {
      throw fail(400, 'Choose content, code or both.');
    }
    if (this.changes.publishing) {
      throw fail(409, 'Another publishing or reset operation is running. Wait for it to finish.');
    }
    this.changes.publishing = true;
    try {
      // Check and fetch code first so a bad remote never leaves content reset on its own.
      const code = target === 'content' ? null : await this.prepareCode();
      const messages = [];
      if (target !== 'code') {
        messages.push(await this.content());
      }
      if (code) {
        messages.push(await this.applyCode(code));
      }
      return { target, message: messages.join(' ') };
    } finally {
      this.changes.publishing = false;
      this.changes.contentReview = null;
    }
  }

  git(args, optional) {
    return this.changes.command(this.directory, args, optional);
  }

  async prepareCode() {
    const root = await this.git(['rev-parse', '--show-toplevel'], true);
    if (!root || await fs.promises.realpath(root.trim())
      !== await fs.promises.realpath(this.directory)) {
      throw fail(409, 'Open a project with its own Git repository to reset code.');
    }
    const branch = (await this.git(['symbolic-ref', '--short', 'HEAD'], true))?.trim();
    if (!branch) {
      throw fail(409, 'Check out a named branch before resetting code.');
    }
    const remote = (await this.git(['config', '--get', `branch.${branch}.remote`], true))?.trim() || 'origin';
    const merge = (await this.git(['config', '--get', `branch.${branch}.merge`], true))?.trim();
    const name = merge?.startsWith('refs/heads/') ? merge.slice('refs/heads/'.length) : branch;
    if (remote === '.' || !(await this.git(['remote', 'get-url', '--', remote], true))?.trim()) {
      throw fail(409, 'A remote repository is required to reset code. Configure it in your terminal.');
    }
    const listed = await this.git(['ls-remote', '--heads', '--', remote, `refs/heads/${name}`], true);
    if (listed === null) {
      throw fail(502, `Could not reach ${remote}. Check repository access and Git authentication in your terminal. Nothing was reset.`);
    }
    if (!listed.trim()) {
      throw fail(409, `${remote}/${name} does not exist on the remote. Nothing was reset.`);
    }
    const ref = `refs/remotes/${remote}/${name}`;
    await this.git(['fetch', '--no-tags', '--', remote, `+refs/heads/${name}:${ref}`]);
    const oid = (await this.git(['rev-parse', '--verify', `${ref}^{commit}`])).trim();
    return { remote, name, oid };
  }

  async applyCode({ remote, name, oid }) {
    await this.git(['reset', '--hard', oid]);
    await this.git(['clean', '-fd', ...PRESERVED.flatMap((pattern) => ['-e', pattern])]);
    return `Code reset to ${remote}/${name} (${oid.slice(0, 7)}).`;
  }

  async content() {
    const directory = contentDirectory(this.directory);
    const connection = await this.changes.httpConfig();
    if (connection) {
      return this.resetPages(connection);
    }
    const stat = await exists(directory);
    if (stat && (await exists(path.join(directory, '.git')))?.isDirectory()
      && (await exists(path.join(directory, CONFIG_FILE)))?.isFile()) {
      return this.resetClone(directory);
    }
    let source = null;
    try {
      source = await readSiteSource(this.directory);
    } catch (error) {
      throw fail(409, error.message);
    }
    if (source) {
      return this.resetPages(null, source);
    }
    throw fail(409, 'No remote content source is configured. Clone content with aem content clone, import a site, or connect DA publishing first.');
  }

  async resetClone(directory) {
    const config = await readContentConfig(directory);
    if (config.daAdmin && !isSameDaAdmin(config.daAdmin, resolveDaAdmin())) {
      throw fail(409, 'The configured DA backend differs from the active CLI backend. Reset content in your terminal.');
    }
    const token = await this.changes.publishingToken();
    const staging = path.join(path.dirname(directory), `${STAGING}${random()}`);
    try {
      const result = await new CloneCommand({ info() {}, warn: (text) => this.log.warn?.(text) })
        .withDirectory(staging)
        .withOrg(config.org)
        .withSite(config.site)
        .withRootPath(config.rootPath || '/')
        .withToken(token)
        .withForce(true)
        .withAssumeYes(true)
        .run();
      if (result.errors) {
        throw fail(502, `${result.errors} file(s) could not be downloaded from DA. Local content is unchanged.`);
      }
      await this.swap(path.join(staging, CONTENT_DIR), directory);
      return `Content reset to DA ${config.org}/${config.site} (${result.downloaded} file${result.downloaded === 1 ? '' : 's'}).`;
    } catch (error) {
      throw error.status ? error : fail(502, 'Could not download content from DA. Check your DA sign-in and access. Local content is unchanged.');
    } finally {
      await fs.promises.rm(staging, { recursive: true, force: true });
    }
  }

  // eslint-disable-next-line class-methods-use-this
  async swap(fresh, current) {
    const previous = path.join(path.dirname(current), `${STAGING}${random()}`);
    await fs.promises.rename(current, previous);
    try {
      await fs.promises.rename(fresh, current);
    } catch (error) {
      await fs.promises.rename(previous, current);
      throw error;
    }
    await fs.promises.rm(previous, { recursive: true, force: true });
  }

  /**
   * Resets local HTML pages to DA when connected, otherwise to the published site they were
   * imported from. Pages that exist in neither place are removed as local-only.
   */
  async resetPages(connection, source) {
    const directory = contentDirectory(this.directory);
    if (connection && !isSameDaAdmin(connection.daAdmin, resolveDaAdmin())) {
      throw fail(409, 'The configured DA backend differs from the active CLI backend. Reset content in your terminal.');
    }
    const client = connection ? new DaClient(await this.changes.publishingToken()) : null;
    const local = (await this.changes.pages.files())
      .map((entry) => path.relative(directory, entry.file).split(path.sep).join('/'));
    const imported = await readImportBaseline(this.directory, local);
    const files = [...new Set([
      ...local, ...Object.keys(connection?.synced || {}), ...Object.keys(imported),
    ])].filter(page).sort();
    const results = await processQueue(files, async (file) => {
      try {
        if (client) {
          const remote = await client.getSource(connection.org, connection.site, `/${file}`);
          if (remote) {
            const bytes = Buffer.from(await remote.arrayBuffer());
            if (bytes.length > MAX_FILE) {
              throw fail(409, `/${file} is larger than 8 MB. Reset it in your terminal.`);
            }
            return { file, bytes, from: 'da' };
          }
        }
        const html = await fetchImportedPage(this.directory, file);
        return { file, bytes: typeof html === 'string' ? Buffer.from(html) : null, from: 'site' };
      } catch (error) {
        return { file, error };
      }
    }, CONTENT_IO_CONCURRENCY);
    const failed = results.find((result) => result.error);
    if (failed) {
      if (failed.error.status === 409) {
        throw failed.error;
      }
      throw fail(502, `Could not download /${failed.file} (${failed.error.message}). Check your sign-in and access. Local content is unchanged.`);
    }
    const synced = { ...connection?.synced };
    const baselines = {};
    let restored = 0;
    let removed = 0;
    for (const { file, bytes, from } of results) {
      if (bytes) {
        // eslint-disable-next-line no-await-in-loop
        await this.write(directory, file, bytes);
        const hash = digest(bytes);
        if (from === 'da') {
          synced[file] = hash;
        } else {
          delete synced[file];
          baselines[file] = hash;
        }
        // eslint-disable-next-line no-await-in-loop
        await saveContentBaseline(this.directory, bytes.toString('utf8')).catch(() => {});
        restored += 1;
      } else {
        // eslint-disable-next-line no-await-in-loop
        removed += await this.remove(directory, file) ? 1 : 0;
        delete synced[file];
        baselines[file] = null;
      }
    }
    if (connection) {
      await this.changes.saveHttpConfig({ ...connection, synced });
    }
    await recordImportedPages(this.directory, baselines);
    let added = 0;
    const origin = source || await readSiteSource(this.directory).catch(() => null);
    if (origin) {
      try {
        ({ imported: added } = await importSiteContent({
          directory: this.directory, source: origin, log: { info() {}, warn() {} },
        }));
      } catch (error) {
        this.log.warn?.(`Studio reset could not import new pages: ${error.message}`);
      }
    }
    const destination = connection ? `DA ${connection.org}/${connection.site}` : origin;
    const parts = [`${restored} page${restored === 1 ? '' : 's'} restored`];
    if (added) {
      parts.push(`${added} new page${added === 1 ? '' : 's'} added`);
    }
    if (removed) {
      parts.push(`${removed} local-only page${removed === 1 ? '' : 's'} removed`);
    }
    return `Content reset to ${destination}: ${parts.join(', ')}.`;
  }

  // eslint-disable-next-line class-methods-use-this
  async resolve(directory, file) {
    let target = directory;
    const segments = file.split('/');
    for (const [index, segment] of segments.entries()) {
      target = path.join(target, segment);
      // eslint-disable-next-line no-await-in-loop
      const stat = await exists(target);
      if (stat?.isSymbolicLink()) {
        throw fail(409, 'Studio cannot reset content through symbolic links.');
      }
      if (!stat && index < segments.length - 1) {
        // eslint-disable-next-line no-await-in-loop
        await fs.promises.mkdir(target);
      }
    }
    return target;
  }

  async write(directory, file, bytes) {
    const target = await this.resolve(directory, file);
    const temporary = `${target}.${random()}.tmp`;
    try {
      await fs.promises.writeFile(temporary, bytes, { flag: 'wx' });
      await fs.promises.rename(temporary, target);
    } finally {
      await fs.promises.unlink(temporary).catch(() => {});
    }
  }

  async remove(directory, file) {
    const stat = await exists(path.join(directory, file));
    if (!stat) {
      return false;
    }
    await fs.promises.unlink(await this.resolve(directory, file));
    return true;
  }
}
