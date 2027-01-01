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
import readline from 'readline';
import path from 'path';
import fse from 'fs-extra';
import git from 'isomorphic-git';
import processQueue from '@adobe/helix-shared-process-queue';
import GitUtils from '../git-utils.js';
import { prompt } from '../cli-util.js';
import { DaClient, resolveDaAdmin } from './da-api.js';
import { getValidToken } from './da-auth.js';
import {
  CONTENT_DIR,
  CONFIG_FILE,
  GIT_AUTHOR,
  LARGE_CLONE_FILE_THRESHOLD,
  CONTENT_IO_CONCURRENCY,
} from './content-shared.js';
import { writeSyncedRef, ensureGitIgnored } from './content-git.js';
import { contentDirectory } from './studio-workspace.js';

/**
 * @param {*} log logger with .warn
 * @param {number} fileCount
 * @param {boolean} assumeYes
 */
async function confirmLargeCloneIfNeeded(log, fileCount, assumeYes) {
  if (fileCount <= LARGE_CLONE_FILE_THRESHOLD) {
    return;
  }
  log.warn(
    `This clone lists ${fileCount} files (more than ${LARGE_CLONE_FILE_THRESHOLD.toLocaleString()}). `
    + 'Downloading may take a long time and use substantial disk space.',
  );
  if (assumeYes) {
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      `Large clone (${fileCount} files) needs confirmation. Re-run with --yes, or clone a smaller path with --path.`,
    );
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt(rl, 'Do you really want to proceed? [y/N] ');
    if (!/^y(es)?$/i.test(String(answer).trim())) {
      throw new Error('Clone cancelled.');
    }
  } finally {
    rl.close();
  }
}

export default class CloneCommand {
  constructor(logger) {
    this.log = logger;
    this._dir = process.cwd();
    this._force = false;
    this._assumeYes = false;
    this._rootPath = null;
    this._org = null;
    this._site = null;
  }

  withDirectory(dir) {
    this._dir = dir;
    return this;
  }

  withToken(token) {
    this._token = token;
    return this;
  }

  withForce(force) {
    this._force = force;
    return this;
  }

  withAssumeYes(yes) {
    this._assumeYes = !!yes;
    return this;
  }

  withRootPath(daPath) {
    this._rootPath = daPath;
    return this;
  }

  withOrg(org) {
    this._org = org ? org.trim() : null;
    return this;
  }

  withSite(site) {
    this._site = site ? site.trim() : null;
    return this;
  }

  async run() {
    const { log } = this;

    if (this._rootPath == null) {
      throw new Error('Clone root path was not set (internal error).');
    }

    // 1. Resolve org/site: explicit --org/--site override, otherwise derive from git remote
    const hasOrg = !!this._org;
    const hasSite = !!this._site;
    let org;
    let site;
    if (hasOrg && hasSite) {
      org = this._org.toLowerCase();
      site = this._site.toLowerCase();
    } else {
      const originUrl = await GitUtils.getOriginURL(this._dir);
      if (!originUrl) {
        throw new Error('No git remote found. Run `aem content clone` inside an AEM project directory.');
      }
      org = originUrl.owner.toLowerCase();
      site = originUrl.repo.toLowerCase();
    }
    log.info(`Cloning content from da.live: ${org}/${site}${this._rootPath === '/' ? '' : ` @ ${this._rootPath}`}`);

    // 2. Ensure target path is available (do not create content/ until after file count is known)
    const contentDir = contentDirectory(this._dir);
    if (await fse.pathExists(contentDir)) {
      if (!this._force) {
        throw new Error(`'${CONTENT_DIR}' already exists. Use --force to overwrite.`);
      }
      await fse.remove(contentDir);
    }

    // 3. Resolve token
    const token = await getValidToken(log, this._token, this._dir);

    // 4. Fetch file list (no local content dir required yet)
    const daAdmin = resolveDaAdmin();
    const client = new DaClient(token, daAdmin);
    log.info('Fetching file list...');
    const showDiscoveryProgress = process.stdout.isTTY;
    const files = await client.listAll(org, site, this._rootPath, showDiscoveryProgress
      ? (n) => {
        process.stdout.write(`\r  ${n} file(s) discovered so far...`);
      }
      : undefined);
    if (showDiscoveryProgress) {
      process.stdout.write('\n');
    }
    log.info(`Found ${files.length} file(s).`);

    await confirmLargeCloneIfNeeded(log, files.length, this._assumeYes);

    // 5. Prepare content directory and project .gitignore
    await fse.ensureDir(contentDir);
    if (contentDir === path.join(this._dir, CONTENT_DIR)) {
      await ensureGitIgnored(this._dir, CONTENT_DIR);
    }

    log.info('Downloading...');

    // 6. Download files (bounded concurrency)
    const downloadResults = await processQueue(
      files,
      async (file) => {
        const prefix = `/${org}/${site}`;
        if (!file.path.startsWith(prefix)) {
          log.warn(`  skip (unexpected path, missing org/site prefix): ${file.path}`);
          return { status: 404 };
        }
        const daPath = file.path.slice(prefix.length) || '/';
        const localPath = path.join(contentDir, ...daPath.split('/').filter(Boolean));
        try {
          const res = await client.getSource(org, site, daPath);
          if (!res) {
            log.warn(`  skip (not found): ${daPath}`);
            return { status: 404 };
          }
          const buffer = await res.buffer();
          await fse.ensureDir(path.dirname(localPath));
          await fse.writeFile(localPath, buffer);
          log.info(`  ✓ ${daPath}`);
          return { status: 200, daPath };
        } catch (err) {
          log.warn(`  ✗ ${daPath}: ${err.message}`);
          return { status: err.status || 500 };
        }
      },
      CONTENT_IO_CONCURRENCY,
    );

    const downloaded = [];
    let errors = 0;
    for (const r of downloadResults) {
      if (r.status === 200) {
        downloaded.push(r.daPath);
      } else if (r.status !== 404) {
        errors += 1;
      }
    }

    // 7. Init git repo and commit as baseline
    await git.init({ fs, dir: contentDir, defaultBranch: 'main' });
    await fse.writeFile(path.join(contentDir, '.gitignore'), `${CONFIG_FILE}\n`);
    for (const daPath of downloaded) {
      // eslint-disable-next-line no-await-in-loop
      await git.add({ fs, dir: contentDir, filepath: daPath.replace(/^\//, '') });
    }
    await git.add({ fs, dir: contentDir, filepath: '.gitignore' });
    await git.commit({
      fs,
      dir: contentDir,
      message: `clone: ${org}/${site}${this._rootPath === '/' ? '' : ` (${this._rootPath})`}`,
      author: GIT_AUTHOR,
    });
    const headOid = await git.resolveRef({ fs, dir: contentDir, ref: 'HEAD' });
    await writeSyncedRef(fs, contentDir, headOid);

    // 8. Write config (not tracked by git). `daAdmin` records the backend this content
    // came from, so push can tell a same-backend sync from a cross-backend copy.
    await fse.writeJson(path.join(contentDir, CONFIG_FILE), {
      org,
      site,
      rootPath: this._rootPath,
      daAdmin,
    }, { spaces: 2 });

    log.info(`\nDone. ${downloaded.length} file(s) downloaded${errors > 0 ? `, ${errors} error(s)` : ''}.`);
    log.info(`Content saved to ${contentDir}/`);
    return {
      org, site, downloaded: downloaded.length, errors,
    };
  }
}
