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
import crypto from 'crypto';
import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { fork } from 'child_process';
import { fileURLToPath } from 'url';
import { readSiteSource, siteOrigin } from '../content/site-import.js';
import {
  contentDirectory, initializeWorkspace, studioHome, workspaceDirectory,
} from '../content/studio-workspace.js';
import { writeStarterContent } from '../create.cmd.js';
import GitUtils from '../git-utils.js';
import { validateRepository } from './StudioGitHub.js';
import { readContentConfig } from '../content/content-shared.js';
import { containedPath, readLocalFile } from '../local-files.js';

const ROUTE = '/.aem/cli/studio';
const WORKER = fileURLToPath(new URL('./StudioSiteWorker.js', import.meta.url));
const identifier = (directory) => crypto.createHash('sha256').update(directory).digest('hex');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const exists = (file) => fs.lstat(file).catch((error) => {
  if (error.code === 'ENOENT') {
    return null;
  }
  throw error;
});

function localUrl(value) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol)
      && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      && url.port && url.pathname === ROUTE && !url.search && !url.hash
      && !url.username && !url.password) {
      return url.href;
    }
  } catch { /* Invalid or stale registry entry. */ }
  return null;
}

async function privateDirectory(directory) {
  const stat = await exists(directory);
  if (!stat) {
    await fs.mkdir(directory, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    });
  }
  const current = await fs.lstat(directory);
  if (!current.isDirectory() || current.isSymbolicLink()) {
    fail(403, 'The Studio registry must use real directories, not symbolic links.');
  }
}

function launchWorker(options, created, started) {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER, [], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    started(child);
    let finished = false;
    const timer = setTimeout(() => {
      finished = true;
      child.kill('SIGTERM');
      reject(Error('Site startup timed out. Any created project files have been kept; use Open existing folder to retry.'));
    }, 180000);
    const finish = (error, result) => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      if (error) {
        child.kill('SIGTERM');
        reject(error);
      } else {
        resolve({ ...result, child });
      }
    };
    child.on('message', (message) => {
      if (message.type === 'created') {
        created().catch(() => {});
      }
      if (message.type === 'ready') {
        finish(null, message);
      }
      if (message.type === 'error') {
        finish(Error(message.message));
      }
    });
    child.once('error', (error) => finish(error));
    child.once('exit', () => finish(Error('The site stopped before it was ready. Project files have been kept.')));
    child.send(options, (error) => {
      if (error) {
        finish(error);
      }
    });
  });
}

export default class StudioSites {
  constructor(project, server, {
    directory = studioHome(),
    launch = launchWorker,
    launcher = false,
    github = null,
  } = {}) {
    this.project = project;
    this.server = server;
    this.directory = directory;
    this.launch = launch;
    this.launcher = launcher;
    this.github = github;
    this.children = new Set();
    this.pending = null;
    this.closed = false;
  }

  get id() {
    return this.launcher ? null : identifier(this.project.directory);
  }

  async initialize() {
    if (!this.initialized) {
      this.initialized = (async () => {
        await privateDirectory(path.dirname(this.directory));
        await privateDirectory(this.directory);
        await privateDirectory(path.join(this.directory, 'sites'));
      })().catch((error) => {
        this.initialized = null;
        throw error;
      });
    }
    await this.initialized;
  }

  async remember(directory, values = {}) {
    await this.initialize();
    const id = identifier(directory);
    const file = containedPath(this.directory, 'sites', `${id}.json`);
    const old = await this.readRecord(file) || {};
    const record = {
      ...old,
      id,
      name: path.basename(directory),
      directory,
      workspace: workspaceDirectory(directory),
      source: old.source || null,
      url: old.url || null,
      lastOpened: new Date().toISOString(),
      ...values,
    };
    const temporary = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      await fs.writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, file);
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
    return record;
  }

  // Registry records never contain tokens; endpoints are probed before reuse.
  async readRecord(file) {
    const root = containedPath(this.directory, 'sites');
    const location = containedPath(root, path.relative(root, file));
    const saved = await readLocalFile(location, 65536).catch((error) => {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    });
    if (!saved) {
      return null;
    }
    const record = JSON.parse(saved.data.toString('utf8'));
    if (!path.isAbsolute(record.directory || '') || record.id !== identifier(record.directory)
      || typeof record.lastOpened !== 'string') {
      fail(400, 'A Studio site record is invalid. Project files have not been changed.');
    }
    record.url = localUrl(record.url);
    record.source = record.source ? siteOrigin(record.source) : null;
    return record;
  }

  async registerCurrent() {
    if (this.launcher) {
      await this.initialize();
      return null;
    }
    if (!this.registration) {
      this.registration = (async () => {
        const source = this.project.proxyUrl
          ? siteOrigin(String(this.project.proxyUrl))
          : await readSiteSource(this.project.directory);
        const url = `${this.server.scheme}://${this.server.hostname}:${this.server.port}${ROUTE}`;
        return this.remember(this.project.directory, { source, url: localUrl(url) });
      })().catch((error) => {
        this.registration = null;
        throw error;
      });
    }
    return this.registration;
  }

  // eslint-disable-next-line class-methods-use-this
  async online(record) {
    if (!record.url) {
      return false;
    }
    try {
      const response = await fetch(`${record.url}/session`, {
        signal: AbortSignal.timeout(1200), redirect: 'error',
      });
      return response.ok && (await response.json()).project?.id === record.id;
    } catch {
      return false;
    }
  }

  async list() {
    await this.registerCurrent();
    const files = (await fs.readdir(path.join(this.directory, 'sites')))
      .filter((name) => /^[a-f0-9]{64}\.json$/.test(name));
    const sites = await Promise.all(files.map(async (file) => {
      const record = await this.readRecord(containedPath(this.directory, 'sites', file));
      if (!record) {
        return null;
      }
      const available = !!(await exists(record.directory))?.isDirectory();
      if (!available) {
        return null;
      }
      return {
        ...record,
        ...await this.links(record.directory),
        current: record.id === this.id,
        available,
        running: available && await this.online(record),
      };
    }));
    return {
      sites: sites.filter(Boolean).sort((a, b) => b.lastOpened.localeCompare(a.lastOpened)),
      registry: this.directory,
      defaultDirectory: path.join(this.directory, 'projects'),
    };
  }

  // eslint-disable-next-line class-methods-use-this
  async links(directory) {
    const remote = await GitUtils.getOrigin(directory);
    const match = remote.match(/^(?:https?:\/\/(?:[^/@]+@)?github\.com\/|ssh:\/\/(?:git@)?github\.com\/|git@github\.com:)([a-z0-9-]+)\/([a-z0-9_.-]+?)(?:\.git)?\/?(?:[?#].*)?$/i);
    const githubUrl = match ? `https://github.com/${match[1]}/${match[2]}` : null;
    const content = contentDirectory(directory);
    let config;
    try {
      config = JSON.parse(await fs.readFile(path.join(content, '.aem-studio-da.json'), 'utf8'));
    } catch {
      config = await readContentConfig(content).catch(() => null);
    }
    if (!config) {
      const metadata = await fs.readFile(path.join(workspaceDirectory(directory), 'project.json'), 'utf8').catch(() => null);
      config = metadata ? JSON.parse(metadata).da : null;
    }
    const daUrl = /^[a-z0-9][a-z0-9-]*$/.test(config?.org || '')
      && /^[a-z0-9][a-z0-9-]*$/.test(config?.site || '')
      ? `https://da.live/#/${config.org}/${config.site}` : null;
    return { githubUrl, daUrl };
  }

  async configureDa(body) {
    if (this.launcher) {
      fail(400, 'Open a project before configuring DA.');
    }
    if ((await this.links(this.project.directory)).daUrl) {
      fail(409, 'This project already has a DA connection.');
    }
    let destination = typeof body?.destination === 'string' ? body.destination.trim() : '';
    if (destination.includes('://')) {
      let url;
      try {
        url = new URL(destination);
      } catch {
        fail(400, 'Enter a DA organization/site or DA URL.');
      }
      if (url.protocol !== 'https:' || !['da.live', 'content.da.live', 'admin.da.live'].includes(url.hostname)
        || url.username || url.password) {
        fail(400, 'Use a DA URL such as https://da.live/#/organization/site.');
      }
      destination = (url.hostname === 'da.live' ? url.hash.replace(/^#/, '') : url.pathname)
        .split('/').filter(Boolean).slice(0, 2).join('/');
    }
    const match = destination.toLowerCase().match(/^\/?([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)\/?$/);
    if (!match) {
      fail(400, 'Enter a DA destination as organization/site.');
    }
    await initializeWorkspace(this.project.directory);
    const file = path.join(workspaceDirectory(this.project.directory), 'project.json');
    const metadata = JSON.parse(await fs.readFile(file, 'utf8'));
    metadata.da = { org: match[1], site: match[2] };
    const temporary = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      await fs.writeFile(temporary, `${JSON.stringify(metadata, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, file);
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
    return this.links(this.project.directory);
  }

  async open(body) {
    if (this.closed) {
      fail(503, 'Studio is shutting down.');
    }
    if (this.pending) {
      fail(409, 'Another site is starting. Wait for it to finish.');
    }
    this.pending = this.openSite(body);
    try {
      return await this.pending;
    } finally {
      this.pending = null;
    }
  }

  async openSite(body) {
    await this.initialize();
    let directory;
    let source;
    let create = false;
    let github = false;
    if (body?.id) {
      if (typeof body.id !== 'string' || !/^[a-f0-9]{64}$/.test(body.id)) {
        fail(400, 'Choose a known Studio site.');
      }
      const record = await this.readRecord(containedPath(this.directory, 'sites', `${body.id}.json`));
      if (!record) {
        fail(404, 'This site is not in the local registry.');
      }
      if (await this.online(record)) {
        await this.remember(record.directory);
        return { url: record.url, id: record.id };
      }
      ({ directory, source } = record);
    } else if (body?.mode === 'github') {
      ({ directory, source } = await this.cloneGitHub(body));
      github = true;
    } else {
      if (!['create', 'existing'].includes(body?.mode)) {
        fail(400, 'Choose Create new site or Open existing folder.');
      }
      if (typeof body.directory !== 'string' || body.directory.length > 4096 || body.directory.includes('\0')) {
        fail(400, 'Enter an absolute local project path.');
      }
      directory = body.directory.trim().replace(/^~(?=\/|$)/, os.homedir());
      if (!path.isAbsolute(directory)) {
        fail(400, 'Enter an absolute local project path, or use ~/.');
      }
      directory = path.resolve(directory);
      try {
        if (body.source !== undefined && typeof body.source !== 'string') {
          throw Error('Invalid URL.');
        }
        source = body.source?.trim() ? siteOrigin(body.source.trim()) : null;
      } catch {
        fail(400, 'Use an HTTP(S) EDS URL without credentials.');
      }
      create = body.mode === 'create';
    }
    const stat = await exists(directory);
    if (create && stat) {
      fail(409, 'That folder already exists. Choose Open existing folder or a new path.');
    }
    if (!create) {
      if (!stat?.isDirectory()) {
        fail(404, 'The project folder is missing or is not a directory.');
      }
      directory = await fs.realpath(directory);
      const [runtime, legacy, head, git] = await Promise.all(
        ['scripts/aem.js', 'scripts/lib-franklin.js', 'head.html', '.git']
          .map((name) => exists(path.join(directory, name))),
      );
      const content = await exists(contentDirectory(directory));
      if ((!runtime && !legacy && !(head && content)) || !git) {
        fail(400, 'Choose an EDS code project with a local Git repository. This action does not clone code.');
      }
      const record = await this.readRecord(containedPath(this.directory, 'sites', `${identifier(directory)}.json`));
      if (record && (!source || source === record.source) && await this.online(record)) {
        await this.remember(directory);
        return { url: record.url, id: record.id };
      }
      source ||= await readSiteSource(directory);
      if (!source && !content) {
        fail(400, 'Provide the EDS preview/live URL to import this project’s pages.');
      }
    }
    let result;
    try {
      result = await this.launch(
        { directory, source, create },
        async () => this.remember(await fs.realpath(directory), { source, url: null }),
        (child) => this.trackChild(child),
      );
    } catch (error) {
      // A new GitHub site may not serve its pages yet; open it with starter pages instead.
      const pages = github ? contentDirectory(directory) : null;
      if (!pages || this.closed || await exists(pages)) {
        throw error;
      }
      await writeStarterContent(directory, path.basename(directory), pages);
      result = await this.launch(
        { directory, source, create },
        async () => {},
        (child) => this.trackChild(child),
      );
    }
    if (this.closed) {
      result.child?.kill('SIGTERM');
      fail(503, 'Studio stopped while the site was starting. Project files have been kept.');
    }
    const url = localUrl(result.url);
    if (!url) {
      result.child?.kill('SIGTERM');
      fail(502, 'The new Studio did not return a local workspace URL.');
    }
    if (result.child) {
      this.trackChild(result.child);
    }
    const canonical = await fs.realpath(directory);
    const record = await this.remember(canonical, { source, url });
    if (!await this.online(record)) {
      fail(502, 'The site started but did not answer its readiness check. Retry Open site.');
    }
    return { url, id: record.id };
  }

  /**
   * Returns the local folder for a GitHub site in the projects folder.
   */
  githubDirectory(owner, repo) {
    validateRepository(owner, repo);
    return containedPath(this.directory, 'projects', repo);
  }

  /**
   * Clones a GitHub repository into the projects folder, or reuses an earlier clone of the same
   * repository, and prepares its private Studio workspace. Repeated calls share one clone.
   */
  async prepareGitHub(owner, repo) {
    if (!this.github) {
      fail(501, 'GitHub setup is not available.');
    }
    const directory = this.githubDirectory(owner, repo);
    this.preparing ||= new Map();
    if (!this.preparing.has(directory)) {
      const task = (async () => {
        await this.initialize();
        await fs.mkdir(path.dirname(directory), { recursive: true, mode: 0o700 });
        const status = await this.github.status(owner, repo);
        if (await exists(directory)) {
          const origin = (await GitUtils.getOrigin(directory)).replace(/\.git$/, '').toLowerCase();
          if (!origin.endsWith(`github.com/${owner}/${repo}`.toLowerCase())
            && !origin.endsWith(`github.com:${owner}/${repo}`.toLowerCase())) {
            fail(409, `${directory} already exists and is not a clone of ${owner}/${repo}. Open it with Open existing project instead.`);
          }
        } else {
          await this.github.clone(owner, repo, directory);
        }
        const canonical = await fs.realpath(directory);
        await initializeWorkspace(canonical);
        await this.remember(canonical, { source: status.previewUrl, url: null });
        return { directory: canonical, source: status.previewUrl, content: status.content };
      })();
      this.preparing.set(directory, task);
      task.finally(() => this.preparing.delete(directory)).catch(() => {});
    }
    return this.preparing.get(directory);
  }

  /**
   * Prepares a GitHub site for opening. Sites without pulled or published content get local
   * starter pages so Studio can open them.
   */
  async cloneGitHub(body) {
    const { owner, repo } = body || {};
    const { directory, source, content } = await this.prepareGitHub(owner, repo);
    if (!content && !await exists(contentDirectory(directory))) {
      await writeStarterContent(directory, repo, contentDirectory(directory));
    }
    return { directory, source };
  }

  /**
   * Whether the Studio for a project folder is already running.
   */
  async running(directory) {
    await this.initialize();
    const record = await this.readRecord(containedPath(this.directory, 'sites', `${identifier(directory)}.json`));
    return !!record && this.online(record);
  }

  close() {
    this.closed = true;
    for (const child of this.children) {
      child.kill('SIGTERM');
    }
    this.children.clear();
  }

  trackChild(child) {
    if (!this.children.has(child)) {
      this.children.add(child);
      child.once('exit', () => this.children.delete(child));
    }
  }
}
