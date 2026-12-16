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
import { execFile } from 'child_process';
import { promisify } from 'util';
import git from 'isomorphic-git';
import { diff3Merge } from 'node-diff3'; // eslint-disable-line import/no-unresolved
import { readContentConfig, GIT_AUTHOR } from '../content/content-shared.js';
import { DA_SYNCED_REF, resolveSyncedOid, writeSyncedRef } from '../content/content-git.js';
import {
  DaClient, isSameDaAdmin, resolveDaAdmin, getContentType,
} from '../content/da-api.js';
import { getValidToken } from '../content/da-auth.js';
import StudioDaAuth from './StudioDaAuth.js';
import StudioGitHub from './StudioGitHub.js';
import {
  readImportBaseline, readImportedContent, readContentBaseline, saveContentBaseline, fetchSiteMedia,
} from '../content/site-import.js';
import { localMediaFile, mediaReferences, toDaHtml } from '../content/content-media.js';
import { contentDirectory } from '../content/studio-workspace.js';
import { containedPath, readLocalFile } from '../local-files.js';

const execute = promisify(execFile);
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fail = (status, message) => Object.assign(new Error(message), { status });
const MAX_FILE = 8 * 1024 * 1024;
const MAX_MEDIA = 20 * 1024 * 1024;
const DA_CONNECTION = '.aem-studio-da.json';
const secret = (file) => file.split('/').some((part) => /^\.env(?:\.|$)|^\.hlx$|^\.da-token|^\.hlx-token|^id_(?:rsa|ed25519)|\.(?:pem|key)$/i.test(part));
const excluded = (file) => file === 'content' || file.startsWith('content/') || secret(file);
const contentFile = (file) => !file.split('/').some((part) => part.startsWith('.')) && !secret(file);

function publicRemote(remote) {
  try {
    const url = new URL(remote);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    return remote.replace(/\/\/[^/]+@/, '//');
  }
}

export default class StudioChanges {
  constructor(project, pages, github = new StudioGitHub()) {
    this.directory = project.directory;
    this.pages = pages;
    this.log = project.log || console;
    this.publishing = false;
    this.auth = new StudioDaAuth(this.directory);
    this.github = github;
  }

  // eslint-disable-next-line class-methods-use-this
  async command(directory, args, optional = false, env = {}) {
    try {
      const { stdout } = await execute('git', ['--no-optional-locks', '--literal-pathspecs', ...args], {
        cwd: directory,
        timeout: 120000,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' },
      });
      return stdout;
    } catch (error) {
      if (optional) {
        return null;
      }
      if (/Authentication failed|Permission to .* denied to |unable to get password|could not read Username|Invalid username or (?:password|token)/i.test(error.stderr || '')) {
        throw fail(502, 'GitHub authentication failed or the selected account cannot push to this repository. Check the GitHub account signed in to Studio and its repository access. Local commits are retained and can be reviewed and retried in Changes.');
      }
      throw fail(502, 'Git operation failed. Check repository access, branch protection and Git authentication in your terminal. Local files and commits are retained.');
    }
  }

  // eslint-disable-next-line class-methods-use-this
  async local(directory, file) {
    const segments = file.split('/');
    if (path.isAbsolute(file) || segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) {
      throw fail(400, 'Unsupported project file path.');
    }
    let target = directory;
    try {
      for (const segment of segments) {
        target = containedPath(directory, path.relative(directory, target), segment);
        // eslint-disable-next-line no-await-in-loop
        if ((await fs.promises.lstat(target)).isSymbolicLink()) {
          throw fail(409, 'Review symbolic links in your terminal before publishing.');
        }
      }
      return (await readLocalFile(target, MAX_FILE)).data;
    } catch (error) {
      if (error.code === 'ENOENT') {
        return null;
      }
      if ([403, 413].includes(error.status)) {
        throw fail(409, 'Publishing from Studio supports regular files up to 8 MB. Review larger files in your terminal.');
      }
      throw error;
    }
  }

  async code() {
    const root = await this.command(this.directory, ['rev-parse', '--show-toplevel'], true);
    const directory = await fs.promises.realpath(this.directory);
    if (!root || await fs.promises.realpath(root.trim()) !== directory) {
      return {
        files: [],
        canPublish: false,
        reason: 'Open a project with its own Git repository to publish code.',
      };
    }
    const branch = (await this.command(this.directory, ['symbolic-ref', '--short', 'HEAD'], true))?.trim();
    const head = (await this.command(this.directory, ['rev-parse', '--verify', 'HEAD'], true))?.trim();
    const remote = (branch && (await this.command(this.directory, ['config', '--get', `branch.${branch}.remote`], true))?.trim()) || 'origin';
    const merge = branch && (await this.command(this.directory, ['config', '--get', `branch.${branch}.merge`], true))?.trim();
    const target = merge?.startsWith('refs/heads/') ? merge : `refs/heads/${branch}`;
    const remoteUrl = (await this.command(this.directory, ['remote', 'get-url', '--push', remote], true))?.trim();
    const upstream = (await this.command(this.directory, ['rev-parse', '--abbrev-ref', '@{upstream}'], true))?.trim();
    const ahead = upstream && head ? Number((await this.command(this.directory, ['rev-list', '--count', `${upstream}..HEAD`])).trim()) : 0;
    const raw = await this.command(this.directory, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']);
    const entries = raw.split('\0').filter(Boolean).map((entry) => ({ path: entry.slice(3), state: entry.slice(0, 2) }));
    const files = [];
    let reason = '';
    for (const entry of entries.filter((item) => !excluded(item.path))) {
      // eslint-disable-next-line no-await-in-loop
      const local = await this.local(this.directory, entry.path);
      let status = 'modified';
      if (entry.state.includes('D')) {
        status = 'deleted';
      } else if (/^[?A]/.test(entry.state)) {
        status = 'added';
      }
      files.push({
        path: entry.path,
        status,
        hash: local === null ? null : digest(local),
      });
      if (entry.state.includes('U') || ['AA', 'DD'].includes(entry.state)) {
        reason = 'Resolve Git merge conflicts in your terminal first.';
      } else if (entry.state !== '??' && entry.state[0] !== ' ' && entry.state[1] !== ' ') {
        reason = 'Some files have separately staged and unsaved-to-index edits. Finish staging them in your terminal first.';
      }
    }
    const committed = head && await this.command(this.directory, [
      'log', '--format=', '--name-only', '-z', upstream ? `${upstream}..HEAD` : 'HEAD',
    ]);
    if (committed?.split('\0').some((file) => file.trim() && excluded(file.trim()))) {
      reason = 'This branch has committed content/ or credential files. Review it in your terminal before pushing.';
    }
    if (!branch || !remoteUrl || remote === '.') {
      reason = 'A named branch and a remote repository are required. Configure them in your terminal.';
    }
    const pendingFiles = [];
    if (ahead || (head && !upstream)) {
      const pending = upstream
        ? (await this.command(this.directory, [
          'diff', '--name-status', '-z', '--no-renames', `${upstream}..HEAD`,
        ])).split('\0')
        : (await this.command(this.directory, [
          'ls-tree', '-r', '-z', '--name-only', 'HEAD',
        ])).split('\0').filter(Boolean).flatMap((file) => ['A', file]);
      for (let index = 0; index + 1 < pending.length; index += 2) {
        const file = pending[index + 1];
        if (!excluded(file)) {
          pendingFiles.push({
            path: file,
            status: { A: 'added', D: 'deleted' }[pending[index]] || 'modified',
          });
        }
      }
    }
    const revision = digest(JSON.stringify({
      branch, head, remoteUrl, target, files, pendingFiles, upstream, raw,
    }));
    return {
      branch,
      head,
      destination: remoteUrl ? publicRemote(remoteUrl) : '',
      remote,
      target,
      ahead,
      files,
      pendingFiles,
      upstream,
      revision,
      canPublish: !reason && (files.length > 0 || ahead > 0 || (!!head && !upstream)),
      reason,
    };
  }

  async content() {
    if (await this.httpConfig()) {
      return this.httpContent();
    }
    const directory = contentDirectory(this.directory);
    let config;
    try {
      if ((await fs.promises.lstat(directory)).isSymbolicLink()
        || !(await fs.promises.lstat(path.join(directory, '.git'))).isDirectory()) {
        throw Error('No isolated content repository');
      }
      await this.local(directory, '.da-config.json');
      config = await readContentConfig(directory);
    } catch {
      return this.httpContent();
    }
    const { org, site, daAdmin } = config;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(org)
      || !/^[a-z0-9][a-z0-9-]*$/.test(site)) {
      throw fail(409, 'The DA configuration has an invalid organization or site.');
    }
    const baseline = await resolveSyncedOid(fs, directory);
    const synced = await git.resolveRef({
      fs, dir: directory, ref: DA_SYNCED_REF,
    }).catch(() => null);
    if (!synced) {
      const history = await git.log({ fs, dir: directory, depth: 500 });
      if (!history.some((entry) => /^(?:clone|push):/.test(entry.commit.message))) {
        throw fail(409, 'DA publishing has no verified sync baseline. Connect publishing separately; do not replace or reimport your local documents.');
      }
    }
    const head = await git.resolveRef({ fs, dir: directory, ref: 'HEAD' });
    const tracked = await git.listFiles({ fs, dir: directory, ref: baseline });
    const matrix = await git.statusMatrix({ fs, dir: directory });
    const files = [];
    const candidates = [...new Set([...tracked, ...matrix.map(([name]) => name)])];
    for (const file of candidates.filter(contentFile).sort()) {
      // eslint-disable-next-line no-await-in-loop
      const before = tracked.includes(file) ? (await git.readBlob({
        fs, dir: directory, oid: baseline, filepath: file,
      })).blob : null;
      // eslint-disable-next-line no-await-in-loop
      const local = await this.local(directory, file);
      const hash = local === null ? null : digest(local);
      if (hash !== (before === null ? null : digest(before))) {
        let status = 'modified';
        if (before === null) {
          status = 'added';
        } else if (local === null) {
          status = 'deleted';
        }
        files.push({ path: file, status, hash });
      }
    }
    const reason = daAdmin && !isSameDaAdmin(daAdmin, resolveDaAdmin())
      ? 'The configured DA backend differs from the active CLI backend. Resolve this in your terminal; Studio never forces a cross-backend copy.' : '';
    return {
      files,
      baseline,
      head,
      org,
      site,
      configuration: digest(JSON.stringify(config)),
      destination: `${org}/${site}`,
      revision: digest(JSON.stringify({
        config, baseline, head, files,
      })),
      canPublish: !reason && files.length > 0,
      reason,
    };
  }

  async httpConfig() {
    const directory = contentDirectory(this.directory);
    const stat = await fs.promises.lstat(directory).catch((error) => {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    });
    if (!stat) {
      return null;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw fail(409, 'Content must be a local directory, not a symbolic link.');
    }
    const bytes = await this.local(directory, DA_CONNECTION);
    if (!bytes) {
      return null;
    }
    const config = JSON.parse(bytes.toString());
    if (!/^[a-z0-9][a-z0-9-]*$/.test(config.org)
      || !/^[a-z0-9][a-z0-9-]*$/.test(config.site)
      || !config.synced || typeof config.synced !== 'object') {
      throw fail(409, 'The Studio DA connection is invalid. Review its configuration.');
    }
    try {
      const repository = await fs.promises.lstat(path.join(directory, '.git'));
      if (!repository.isDirectory() || repository.isSymbolicLink()) {
        return config;
      }
      await this.local(directory, '.da-config.json');
      const legacy = await readContentConfig(directory);
      if (legacy.org !== config.org || legacy.site !== config.site
        || (legacy.daAdmin && !isSameDaAdmin(legacy.daAdmin, config.daAdmin || resolveDaAdmin()))) {
        return config;
      }
      // API connections retain the clone's verified sync point, never its current working tree.
      const baseline = await git.resolveRef({ fs, dir: directory, ref: DA_SYNCED_REF });
      const tracked = await git.listFiles({ fs, dir: directory, ref: baseline });
      const recovered = {};
      for (const file of tracked.filter((name) => contentFile(name) && name.endsWith('.html')
        && !Object.hasOwn(config.synced, name))) {
        // eslint-disable-next-line no-await-in-loop
        const { blob } = await git.readBlob({
          fs, dir: directory, oid: baseline, filepath: file,
        });
        recovered[file] = digest(blob);
        // eslint-disable-next-line no-await-in-loop
        await saveContentBaseline(this.directory, Buffer.from(blob).toString('utf8')).catch(() => {});
      }
      if (Object.keys(recovered).length) {
        return {
          ...config,
          synced: { ...recovered, ...config.synced },
          uploaded: { ...recovered, ...config.uploaded },
        };
      }
    } catch {
      // Missing or unverifiable clone history leaves files unverified, not silently clean.
    }
    return config;
  }

  async saveHttpConfig(config) {
    await this.httpConfig();
    const directory = contentDirectory(this.directory);
    const temporary = path.join(directory, `${DA_CONNECTION}.${crypto.randomBytes(8).toString('hex')}`);
    try {
      await fs.promises.writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, {
        flag: 'wx', mode: 0o600,
      });
      await fs.promises.rename(temporary, path.join(directory, DA_CONNECTION));
    } finally {
      await fs.promises.unlink(temporary).catch(() => {});
    }
  }

  publishingToken() {
    if (this.auth.session) {
      throw fail(409, 'Finish or cancel Adobe sign-in before using DA publishing.');
    }
    return getValidToken(this.log, process.env.AEM_DA_TOKEN, this.directory, {
      interactive: false,
    });
  }

  async httpContent() {
    const directory = contentDirectory(this.directory);
    const config = await this.httpConfig();
    const pages = await this.pages.files();
    const pageNames = pages.map((page) => path.relative(directory, page.file).split(path.sep).join('/'));
    if (!this.importBaseline) {
      this.importBaseline = readImportBaseline(
        this.directory,
        pageNames.filter((file) => contentFile(file) && !Object.hasOwn(config?.synced || {}, file)),
      ).finally(() => { this.importBaseline = null; });
    }
    const imported = await this.importBaseline;
    const baseline = { ...imported, ...config?.synced };
    const names = new Set([
      ...pageNames,
      ...Object.keys(baseline),
    ]);
    const files = [];
    for (const file of [...names].filter(contentFile).sort()) {
      // eslint-disable-next-line no-await-in-loop
      const local = await this.local(directory, file);
      const hash = local === null ? null : digest(local);
      const known = Object.hasOwn(baseline, file);
      // Pages uploaded before media addresses were rewritten for DA still need a fixed upload.
      const brokenMedia = known && local !== null && hash === baseline[file]
        && Object.hasOwn(config?.synced || {}, file) && !Object.hasOwn(config?.uploaded || {}, file)
        && mediaReferences(local.toString('utf8'), file).length > 0;
      const resolved = this.contentReview?.files.some((entry) => entry.path === file
        && entry.hash === hash && entry.resolved);
      if (!known || hash !== baseline[file] || brokenMedia || resolved) {
        let status = known ? 'modified' : 'local';
        if (local === null) {
          status = 'deleted';
        }
        files.push({ path: file, status, hash });
      }
    }
    const revision = digest(JSON.stringify({ config, files }));
    const reason = config && !isSameDaAdmin(config.daAdmin, resolveDaAdmin())
      ? 'The configured DA backend differs from the active CLI backend. Studio does not force cross-backend uploads.'
      : '';
    const reviewed = this.contentReview?.revision === revision ? this.contentReview.files : [];
    return {
      mode: 'http',
      files,
      revision,
      configuration: digest(JSON.stringify(config)),
      destination: config ? `${config.org}/${config.site}` : '',
      org: config?.org,
      site: config?.site,
      canConnect: !config,
      canReview: !!config && !reason && files.length > 0,
      canPublish: !!config && !reason && reviewed.length > 0
        && reviewed.every((file) => !file.conflict || file.resolved),
      reviewed: reviewed.map((file) => file.path),
      conflicts: reviewed.filter((file) => file.conflict && !file.resolved)
        .map((file) => file.path),
      reason: reason || (config
        ? 'Select files and review the current DA source before uploading. Unreviewed local documents are never sent.'
        : 'Local HTML documents in content/. Connect DA publishing separately; importing does not require DA cloning or sign-in.'),
    };
  }

  async connectContent(body) {
    if (this.publishing) {
      throw fail(409, 'Another publishing operation is running.');
    }
    if (!(await this.httpContent()).canConnect) {
      throw fail(409, 'DA publishing is already connected. Review the existing destination.');
    }
    const org = String(body?.org || '').trim();
    const site = String(body?.site || '').trim();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(org) || !/^[a-z0-9][a-z0-9-]*$/.test(site)) {
      throw fail(400, 'Enter a DA destination as organization/site.');
    }
    this.publishing = true;
    try {
      const token = await this.publishingToken();
      await new DaClient(token).list(org, site, '/');
      await this.saveHttpConfig({
        org, site, daAdmin: resolveDaAdmin(), synced: {},
      });
      this.contentReview = null;
      return { message: `Connected DA publishing to ${org}/${site}. Local documents were not replaced.` };
    } catch (error) {
      throw error.status ? error : fail(502, 'DA connection failed. Check sign-in and destination access. Local documents are unchanged.');
    } finally {
      this.publishing = false;
    }
  }

  async reviewContent(body) {
    if (this.publishing) {
      throw fail(409, 'Another publishing operation is running.');
    }
    this.publishing = true;
    try {
      const state = await this.httpContent();
      const paths = Array.isArray(body?.paths) ? [...new Set(body.paths)] : [];
      if (!state.canReview || state.revision !== body?.revision || !paths.length
        || paths.length > 100
        || paths.some((file) => !state.files.some((entry) => entry.path === file))) {
        throw fail(409, 'Select up to 100 current saved files and refresh Changes before reviewing.');
      }
      const token = await this.publishingToken();
      const client = new DaClient(token);
      const config = await this.httpConfig();
      const previous = this.contentReview?.revision === state.revision
        ? this.contentReview.files : [];
      const media = this.mediaResolver(client, state);
      const files = [];
      for (const file of state.files.filter((entry) => paths.includes(entry.path))) {
        // eslint-disable-next-line no-await-in-loop
        const remote = await client.getSource(state.org, state.site, `/${file.path}`);
        // eslint-disable-next-line no-await-in-loop
        const before = remote ? Buffer.from(await remote.arrayBuffer()) : null;
        if (before?.length > MAX_FILE) {
          throw fail(409, 'Review large DA files in your editor.');
        }
        const remoteHash = before === null ? null : digest(before);
        const baseline = Object.hasOwn(config.uploaded || {}, file.path)
          ? config.uploaded[file.path] : config.synced[file.path] ?? null;
        let conflict = remoteHash !== baseline;
        if (conflict) {
          // Compare DA-form bytes, not local HTML whose media URLs may be different.
          // eslint-disable-next-line no-await-in-loop
          const local = await this.local(contentDirectory(this.directory), file.path);
          // eslint-disable-next-line no-await-in-loop
          const upload = await this.daForm(state, file.path, local, media.available);
          conflict = remoteHash !== (upload === null ? null : digest(upload));
        }
        const resolved = previous.some((entry) => entry.path === file.path
          && entry.remoteHash === remoteHash && entry.hash === file.hash && entry.resolved);
        files.push({
          ...file, remoteHash, before, conflict, resolved,
        });
      }
      if ((await this.httpContent()).revision !== state.revision) {
        throw fail(409, 'Local files changed during review. Refresh and review again.');
      }
      this.contentReview = { revision: state.revision, files };
      const conflicts = files.filter((file) => file.conflict && !file.resolved)
        .map((file) => file.path);
      return {
        conflicts,
        message: conflicts.length
          ? 'DA has changed. Compare and resolve the remote changes before pushing.'
          : 'DA comparison is ready. Open each selected file to review before confirming the upload.',
      };
    } catch (error) {
      throw error.status ? error : fail(502, 'Unable to review DA source. Check your DA sign-in and access.');
    } finally {
      this.publishing = false;
    }
  }

  async resolveContent(body, savePage) {
    if (this.publishing) {
      throw fail(409, 'Another publishing operation is running.');
    }
    this.publishing = true;
    try {
      const state = await this.httpContent();
      const review = this.contentReview;
      const file = review?.files.find((entry) => entry.path === body?.path);
      if (body?.confirm !== true || !['overwrite', 'merge'].includes(body?.action)
        || state.revision !== body?.revision || review?.revision !== state.revision
        || !file?.conflict || file.remoteHash !== body.remoteHash) {
        throw fail(409, 'Refresh the DA comparison before resolving this conflict.');
      }
      const client = new DaClient(await this.publishingToken());
      const remote = await client.getSource(state.org, state.site, `/${file.path}`);
      const remoteHash = remote ? digest(Buffer.from(await remote.arrayBuffer())) : null;
      if (remoteHash !== file.remoteHash) {
        this.contentReview = null;
        throw fail(409, 'DA changed again during resolution. Compare the latest source and resolve again.');
      }
      const local = await this.local(contentDirectory(this.directory), file.path);
      if ((local === null ? null : digest(local)) !== file.hash
        || (await this.httpContent()).revision !== state.revision) {
        throw fail(409, 'Local content changed. Refresh the comparison before resolving.');
      }
      if (body.action === 'merge') {
        if (typeof body.html !== 'string' || !body.html.trim() || body.html.length > 256000
          || /^(?:<{7}|={7}|>{7})(?: |$)/m.test(body.html) || file.hash === null) {
          throw fail(400, 'Resolve every conflict in a nonempty local HTML page before marking it resolved.');
        }
        await savePage(file.path, body.html, file.hash);
        file.hash = digest(body.html);
      }
      file.resolved = true;
      review.revision = (await this.httpContent()).revision;
      const remaining = review.files.filter((entry) => entry.conflict && !entry.resolved).length;
      return {
        message: remaining
          ? `Conflict resolved locally. Review ${remaining} remaining conflicted file(s) before pushing. DA was not changed.`
          : 'Conflict resolved locally. Review and push the selection when ready. DA was not changed.',
      };
    } finally {
      this.publishing = false;
    }
  }

  async status() {
    const inspect = async (target) => {
      try {
        return await this[target]();
      } catch (error) {
        return { files: [], canPublish: false, reason: error.status ? error.message : 'Unable to inspect this change set. Check the project and content Git repositories in your terminal.' };
      }
    };
    const [code, content] = await Promise.all([inspect('code'), inspect('content')]);
    return {
      code, content, publishing: this.publishing, authentication: await this.auth.snapshot(),
    };
  }

  async signInContent(options) {
    if (this.publishing) {
      throw fail(409, 'Wait for publishing to finish before signing in.');
    }
    return this.auth.start(options);
  }

  async signOutContent() {
    if (this.publishing) {
      throw fail(409, 'Wait for publishing to finish before signing out.');
    }
    this.publishing = true;
    try {
      this.contentReview = null;
      return await this.auth.signOut();
    } finally {
      this.publishing = false;
    }
  }

  async diff(target, file) {
    if (!['code', 'content'].includes(target)) {
      throw fail(400, 'Choose code or content changes.');
    }
    const state = await this[target]();
    const pending = target === 'code' && state.pendingFiles?.some((entry) => entry.path === file);
    if (!pending && !state.files.some((entry) => entry.path === file)) {
      throw fail(404, 'This file is not in the current change set.');
    }
    const directory = target === 'code' ? this.directory : contentDirectory(this.directory);
    let before = '';
    let beforeState = 'unavailable';
    let comparisonOnly = false;
    if (target === 'code') {
      if (!pending || state.upstream) {
        before = await this.command(directory, ['show', `${pending ? state.upstream : 'HEAD'}:${file}`], true) || '';
      }
    } else if (state.mode === 'http') {
      const reviewed = this.contentReview?.revision === state.revision
        ? this.contentReview.files.find((entry) => entry.path === file) : null;
      before = reviewed?.before?.toString('utf8') || '';
      beforeState = 'unreviewed';
      if (reviewed) {
        beforeState = reviewed.before ? 'present' : 'missing';
      } else if (state.canReview) {
        try {
          const token = await this.publishingToken();
          const remote = await new DaClient(token).getSource(state.org, state.site, `/${file}`);
          const bytes = remote ? Buffer.from(await remote.arrayBuffer()) : null;
          if (bytes?.length > MAX_FILE) {
            throw fail(409, 'Review large DA files in your editor.');
          }
          before = bytes?.toString('utf8') || '';
          beforeState = bytes ? 'present' : 'missing';
          comparisonOnly = true;
        } catch (error) {
          if (error.status !== 401) {
            throw error;
          }
        }
      }
    } else if (state.baseline) {
      try {
        before = Buffer.from((await git.readBlob({
          fs, dir: directory, oid: state.baseline, filepath: file,
        })).blob).toString('utf8');
        beforeState = 'present';
      } catch {
        before = '';
        beforeState = 'missing';
      }
    }
    const local = await this.local(directory, file);
    const after = local?.toString('utf8') || '';
    let localBefore = null;
    let localBaseline;
    let resolution;
    if (target === 'content' && state.mode === 'http') {
      const config = await this.httpConfig();
      const uploaded = Object.hasOwn(config?.synced || {}, file);
      localBefore = uploaded
        ? await readContentBaseline(this.directory, config.synced[file])
        : await readImportedContent(this.directory, file);
      localBaseline = uploaded ? 'Last uploaded local version' : 'Originally imported version';
      const reviewed = this.contentReview?.revision === state.revision
        ? this.contentReview.files.find((entry) => entry.path === file) : null;
      if (reviewed?.conflict && !reviewed.resolved
        && Math.max(before.length, localBefore?.length || 0) + after.length <= 256000) {
        const daBase = await readContentBaseline(this.directory, config.uploaded?.[file]);
        const tokens = (html) => html.match(/[\s\S]+?(?:\n|<\/(?:div|p|h[1-6]|table|li|section)>|$)/g) || [];
        const base = daBase ?? (uploaded ? localBefore : '') ?? '';
        const regions = diff3Merge(tokens(after), tokens(base), tokens(before))
          .map((region) => (region.ok ? { text: region.ok.join('') } : {
            local: region.conflict.a.join(''),
            remote: region.conflict.b.join(''),
          }));
        resolution = { remoteHash: reviewed.remoteHash, regions };
      }
    }
    if (before.includes('\0') || after.includes('\0') || localBefore?.includes('\0')
      || Math.max(before.length, localBefore?.length || 0) + after.length > 256000) {
      return { path: file, binary: true };
    }
    let baseline = 'Last local commit';
    if (pending) {
      baseline = state.upstream ? 'Tracked remote branch' : 'No tracked remote branch';
    }
    if (target === 'content') {
      baseline = state.baseline ? 'Last DA sync' : 'No DA baseline';
      if (state.mode === 'http') {
        baseline = state.reviewed.includes(file) ? 'Current DA source (reviewed)' : 'DA source not reviewed yet';
        if (comparisonOnly) {
          baseline = 'Current DA source · upload review still required';
        }
      }
    }
    return {
      path: file,
      before,
      after,
      baseline,
      ...(resolution ? { resolution } : {}),
      ...(target === 'content' ? {
        beforeState,
        afterState: local ? 'present' : 'missing',
        afterRevision: local ? digest(local) : null,
        ...(localBefore !== null ? { localBefore, localBaseline } : {}),
      } : {}),
    };
  }

  /**
   * Returns a content file as DA should store it. Pages reference media by absolute DA URL;
   * the local relative addresses only work on the local server.
   */
  // eslint-disable-next-line class-methods-use-this
  async daForm(state, file, bytes, available) {
    if (bytes === null || !file.endsWith('.html')) {
      return bytes;
    }
    const html = bytes.toString('utf8');
    const converted = await toDaHtml(html, {
      page: file, org: state.org, site: state.site, daAdmin: resolveDaAdmin(), available,
    });
    return converted === html ? bytes : Buffer.from(converted);
  }

  /**
   * Decides which media referenced by pages can be addressed in DA: local files, files that DA
   * already has, and, for imported sites, images downloaded from the published site.
   * upload() sends the media DA is missing; call it before uploading the pages.
   */
  mediaResolver(client, state, { fetchSite = true } = {}) {
    const directory = contentDirectory(this.directory);
    const plan = new Map();
    const resolve = async (daPath) => {
      const file = await localMediaFile(directory, daPath);
      if (file) {
        return { file };
      }
      if (await client.exists(state.org, state.site, daPath)) {
        return { remote: true };
      }
      const data = fetchSite
        ? await fetchSiteMedia(this.directory, daPath).catch(() => null) : null;
      return data ? { data } : null;
    };
    const available = async (daPath) => {
      if (!plan.has(daPath)) {
        plan.set(daPath, resolve(daPath));
      }
      return !!(await plan.get(daPath));
    };
    const upload = async () => {
      for (const [daPath, pending] of plan) {
        // eslint-disable-next-line no-await-in-loop
        const entry = await pending;
        if (entry && !entry.remote) {
          // eslint-disable-next-line no-await-in-loop
          const data = entry.data || await fs.promises.readFile(entry.file);
          if (data.length > MAX_MEDIA) {
            throw fail(409, `${daPath} is larger than 20 MB. DA does not accept images that large.`);
          }
          // eslint-disable-next-line no-await-in-loop
          await client.putSource(state.org, state.site, daPath, data, getContentType(daPath.split('.').pop()));
        }
      }
    };
    return { available, upload };
  }

  async publish(target, body) {
    if (!['code', 'content'].includes(target)) {
      throw fail(400, 'Choose code or content changes.');
    }
    if (this.publishing) {
      throw fail(409, 'A publish is already running. Wait for it to finish.');
    }
    this.publishing = true;
    try {
      const state = await this[target]();
      if (!state.canPublish) {
        throw fail(409, state.conflicts?.length
          ? 'DA has changed. Compare and resolve the remote changes before pushing.'
          : state.reason || 'Nothing to publish.');
      }
      if (body?.revision !== state.revision) {
        throw fail(409, 'Files or the destination changed since review. Refresh Changes and review them again.');
      }
      if (target === 'code') {
        const message = String(body.message || '').trim();
        if (state.files.length) {
          if (!message || message.length > 500) {
            throw fail(400, 'Enter a commit message of up to 500 characters.');
          }
          const files = state.files.map((file) => file.path);
          await this.command(this.directory, ['add', '--', ...files]);
          await this.command(this.directory, ['commit', '--only', '-m', message, '--', ...files]);
        }
        const reviewed = await this.code();
        if (!reviewed.canPublish || reviewed.branch !== state.branch
          || reviewed.destination !== state.destination || reviewed.target !== state.target
          || reviewed.remote !== state.remote || reviewed.files.length
          || (!state.files.length && reviewed.head !== state.head)) {
          throw fail(409, 'Code or its destination changed during commit. The local commit is retained; refresh Changes and review before pushing.');
        }
        if (state.files.length) {
          const changed = await this.command(this.directory, state.head
            ? ['diff', '--name-only', '-z', `${state.head}..HEAD`]
            : ['ls-tree', '-r', '-z', '--name-only', 'HEAD']);
          const expected = new Set(state.files.map((file) => file.path));
          if (changed.split('\0').filter(Boolean).some((file) => !expected.has(file))) {
            throw fail(409, 'The commit contains additional files. Review it in your terminal before pushing.');
          }
          for (const file of state.files) {
            // eslint-disable-next-line no-await-in-loop
            const local = await this.local(this.directory, file.path);
            if ((local === null ? null : digest(local)) !== file.hash) {
              throw fail(409, 'A saved file changed during commit. Refresh Changes and review before pushing.');
            }
          }
        }
        await this.command(this.directory, [
          'push', '--porcelain', '--set-upstream', '--', state.remote, `HEAD:${state.target}`,
        ], false, await this.github.gitEnvironment(state.destination));
      } else if (state.mode === 'http') {
        await this.publishHttpContent(state, body);
      } else {
        await this.publishContent(state);
      }
      return { message: target === 'code' ? 'Code pushed to the Git remote.' : 'Content pushed to DA. The site has not been published live.' };
    } catch (error) {
      throw error.status ? error : fail(502, 'DA request failed. Check your DA sign-in and project access, then refresh Changes. Local content is retained.');
    } finally {
      this.publishing = false;
    }
  }

  async publishHttpContent(state, body) {
    const review = this.contentReview;
    const paths = Array.isArray(body.paths) ? [...new Set(body.paths)].sort() : [];
    if (!review || JSON.stringify(paths) !== JSON.stringify(state.reviewed.slice().sort())) {
      throw fail(409, 'The selection changed. Review the selected DA files again.');
    }
    const config = await this.httpConfig();
    const token = await this.publishingToken();
    const client = new DaClient(token);
    const media = this.mediaResolver(client, state);
    const pending = [];
    for (const file of review.files) {
      // eslint-disable-next-line no-await-in-loop
      const remote = await client.getSource(state.org, state.site, `/${file.path}`);
      // eslint-disable-next-line no-await-in-loop
      const remoteHash = remote ? digest(Buffer.from(await remote.arrayBuffer())) : null;
      // eslint-disable-next-line no-await-in-loop
      const local = await this.local(contentDirectory(this.directory), file.path);
      if ((local === null ? null : digest(local)) !== file.hash) {
        throw fail(409, 'Local content changed after review. Refresh and review it again.');
      }
      // eslint-disable-next-line no-await-in-loop
      const upload = await this.daForm(state, file.path, local, media.available);
      const target = upload === null ? null : digest(upload);
      if (remoteHash !== file.remoteHash && remoteHash !== target) {
        throw fail(409, `DA changed at /${file.path}. Review it again before uploading. Nothing was forced.`);
      }
      pending.push({
        ...file, local, upload, alreadySynced: remoteHash === target,
      });
    }
    if ((await this.httpContent()).revision !== state.revision) {
      throw fail(409, 'The content or DA destination changed. Review the selection again.');
    }
    try {
      await media.upload();
      // Media preparation can take time. Recheck all pages before the first page write.
      for (const file of pending) {
        // eslint-disable-next-line no-await-in-loop
        const remote = await client.getSource(state.org, state.site, `/${file.path}`);
        // eslint-disable-next-line no-await-in-loop
        const hash = remote ? digest(Buffer.from(await remote.arrayBuffer())) : null;
        const target = file.upload === null ? null : digest(file.upload);
        if (hash !== file.remoteHash && hash !== target) {
          throw fail(409, `DA changed at /${file.path}. Compare and resolve the latest source before pushing.`);
        }
      }
      if ((await this.httpContent()).revision !== state.revision) {
        throw fail(409, 'Local content changed while preparing the upload. Review again before pushing.');
      }
      for (const file of pending.filter((entry) => !entry.alreadySynced)) {
        if (file.local === null) {
          // eslint-disable-next-line no-await-in-loop
          await client.deleteSource(state.org, state.site, `/${file.path}`);
        } else {
          // eslint-disable-next-line no-await-in-loop
          await client.putSource(state.org, state.site, `/${file.path}`, file.upload, 'text/html');
        }
      }
    } catch (error) {
      throw error.status ? error : fail(502, 'DA upload did not finish. Refresh and retry the reviewed selection; completed uploads are recognized.');
    }
    if (digest(JSON.stringify(await this.httpConfig())) !== state.configuration) {
      throw fail(409, 'The DA connection changed while uploading. Review before retrying.');
    }
    for (const file of pending) {
      config.synced[file.path] = file.hash;
      config.uploaded = { ...config.uploaded };
      if (file.upload === null) {
        delete config.uploaded[file.path];
      } else {
        config.uploaded[file.path] = digest(file.upload);
      }
      if (file.local !== null) {
        // Keep visual edit history without making an optional cache a publishing gate.
        // eslint-disable-next-line no-await-in-loop
        await saveContentBaseline(this.directory, file.local).catch(() => {});
        // eslint-disable-next-line no-await-in-loop
        await saveContentBaseline(this.directory, file.upload).catch(() => {});
      }
    }
    await this.saveHttpConfig(config);
    this.contentReview = null;
  }

  async publishContent(state) {
    const token = await this.publishingToken();
    if ((await this.content()).revision !== state.revision) {
      throw fail(409, 'Content changed during sign-in. Refresh Changes and review it again.');
    }
    const directory = contentDirectory(this.directory);
    const client = new DaClient(token);
    // Local media is published with the content files themselves; nothing extra is uploaded.
    const { available } = this.mediaResolver(client, state, { fetchSite: false });
    const pending = [];
    for (const file of state.files) {
      // eslint-disable-next-line no-await-in-loop
      const local = await this.local(directory, file.path);
      // eslint-disable-next-line no-await-in-loop
      const remote = await client.getSource(state.org, state.site, `/${file.path}`);
      // eslint-disable-next-line no-await-in-loop
      const remoteHash = remote ? digest(Buffer.from(await remote.arrayBuffer())) : null;
      const before = [];
      if (file.status !== 'added') {
        // eslint-disable-next-line no-await-in-loop
        const blob = Buffer.from((await git.readBlob({
          fs, dir: directory, oid: state.baseline, filepath: file.path,
        })).blob);
        // DA holds the last pushed version in its DA form; older pushes stored it verbatim.
        // eslint-disable-next-line no-await-in-loop
        before.push(digest(blob), digest(await this.daForm(state, file.path, blob, available)));
      }
      // eslint-disable-next-line no-await-in-loop
      const upload = await this.daForm(state, file.path, local, available);
      const target = upload === null ? null : digest(upload);
      const accepted = [target, file.hash, ...(file.status === 'added' ? [null] : before)];
      if (!accepted.includes(remoteHash)) {
        throw fail(409, `DA has newer or different content at /${file.path}. Merge it in your terminal before publishing. Nothing was forced.`);
      }
      if ((local === null ? null : digest(local)) !== file.hash) {
        throw fail(409, 'Content changed during review. Refresh Changes and try again.');
      }
      pending.push({
        ...file, local, upload, alreadySynced: remoteHash === target,
      });
    }
    if ((await this.content()).revision !== state.revision) {
      throw fail(409, 'Content changed during review. Refresh Changes and try again.');
    }
    const files = state.files.map((file) => file.path);
    const changed = await this.command(directory, ['status', '--porcelain=v1', '--untracked-files=all', '--', ...files]);
    if (changed.trim()) {
      await this.command(directory, ['add', '--', ...files]);
      await this.command(directory, ['-c', `user.name=${GIT_AUTHOR.name}`, '-c', `user.email=${GIT_AUTHOR.email}`,
        'commit', '--only', '-m', 'Studio: update local content', '--', ...files]);
    }
    const head = (await this.command(directory, ['rev-parse', 'HEAD'])).trim();
    const snapshot = await this.content();
    if (!snapshot.canPublish || snapshot.configuration !== state.configuration
      || snapshot.baseline !== state.baseline
      || JSON.stringify(snapshot.files) !== JSON.stringify(state.files)) {
      throw fail(409, 'The content snapshot changed during commit. Refresh Changes before uploading.');
    }
    for (const file of pending) {
      let committed = null;
      try {
        // eslint-disable-next-line no-await-in-loop
        committed = digest((await git.readBlob({
          fs, dir: directory, oid: head, filepath: file.path,
        })).blob);
      } catch (error) {
        if (error.code !== 'NotFoundError') {
          throw error;
        }
      }
      if (committed !== file.hash) {
        throw fail(409, 'The content snapshot changed. Refresh Changes before uploading.');
      }
    }
    try {
      for (const file of pending.filter((entry) => !entry.alreadySynced)) {
        if (file.status === 'deleted') {
          // eslint-disable-next-line no-await-in-loop
          await client.deleteSource(state.org, state.site, `/${file.path}`);
        } else {
          // eslint-disable-next-line no-await-in-loop
          await client.putSource(state.org, state.site, `/${file.path}`, file.upload, getContentType(file.path.split('.').pop()));
        }
      }
    } catch {
      throw fail(502, 'DA upload did not finish. The sync baseline was not advanced; refresh and retry. Already uploaded files are recognized on retry.');
    }
    await writeSyncedRef(fs, directory, head);
  }
}
