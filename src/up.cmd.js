/*
 * Copyright 2018 Adobe. All rights reserved.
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
import fse from 'fs-extra';
import chalk from 'chalk-template';
import chokidar from 'chokidar';
import { HelixProject } from './server/HelixProject.js';
import GitUtils from './git-utils.js';
import pkgJson from './package.cjs';
import { AbstractServerCommand } from './abstract-server.cmd.js';
import { checkForUpdates } from './update-check.js';
import CreateCommand from './create.cmd.js';
import { contentDirectory, initializeWorkspace } from './content/studio-workspace.js';
import importSiteContent, { askSiteSource, readSiteSource } from './content/site-import.js';
import { getSiteTokenFromFile } from './config/config-utils.js';

export default class UpCommand extends AbstractServerCommand {
  withLocal(value) {
    this._local = value;
    return this;
  }

  withStudio(value) {
    this._studio = value;
    return this;
  }

  withStudioLauncherFallback(value) {
    this._studioLauncherFallback = value;
    return this;
  }

  withNew(value) {
    this._new = value === false ? undefined : value;
    return this;
  }

  withImportContent(value) {
    this._importContent = value;
    return this;
  }

  withLiveReload(value) {
    this._liveReload = value;
    return this;
  }

  withForwardBrowserLogs(value) {
    this._forwardBrowserLogs = value;
    return this;
  }

  withUrl(value) {
    this._originalUrl = value;
    return this;
  }

  withPrintIndex(value) {
    this._printIndex = value;
    return this;
  }

  withAllowInsecure(value) {
    this._allowInsecure = value;
    return this;
  }

  withSiteToken(value) {
    this._siteToken = value;
    return this;
  }

  withCookies(value) {
    this._cookies = value;
    return this;
  }

  withHtmlFolder(value) {
    this._htmlFolder = value;
    return this;
  }

  withHtmlMount(value) {
    this._htmlMount = value;
    return this;
  }

  withPreferPlainHtml(value) {
    this._preferPlainHtml = value;
    return this;
  }

  async doStop() {
    await super.doStop();
    if (this._watcher) {
      const watcher = this._watcher;
      delete this._watcher;
      await watcher.close();
    }
  }

  async initStudio() {
    this._launcher = false;
    if (this._importContent && (!this._studio || this._local || this._new !== undefined)) {
      throw Error('Use --import-content with --studio on an existing connected project, not with --local or --new.');
    }
    if (this._new !== undefined && !this._studio) {
      throw Error('Use --new with --studio: aem up --studio --new [my-site].');
    }
    if (!this._studio) {
      return;
    }
    if (this._bindAddr && !['127.0.0.1', 'localhost', '::1'].includes(this._bindAddr)) {
      throw Error('Studio requires a loopback bind address. Use --addr 127.0.0.1.');
    }
    if (this._new !== undefined) {
      if (this._originalUrl) {
        throw Error('--new and --url cannot be used together. New projects start with local content.');
      }
      const directory = await new CreateCommand(this.log)
        .withDirectory(this.directory)
        .withTarget(this._new || 'my-aem-site')
        .run();
      this.withDirectory(directory);
      this._local = true;
    } else if (!this._local) {
      const [runtime, legacyRuntime, head, content] = await Promise.all(
        ['scripts/aem.js', 'scripts/lib-franklin.js', 'head.html']
          .map((file) => fse.pathExists(path.join(this.directory, file)))
          .concat(fse.pathExists(contentDirectory(this.directory))),
      );
      if (!runtime && !legacyRuntime && !(head && content)) {
        if (this._studioLauncherFallback && !this._originalUrl && !this._importContent
          && !this._htmlFolder) {
          this._launcher = true;
          this._local = true;
          return;
        }
        throw Error(`This is not an AEM/EDS project: ${this.directory}\n`
          + 'Run from an existing EDS project, or create one with:\n'
          + '  aem up --studio --new\n'
          + '  aem up --studio --new my-site');
      }
    }
    await this.checkGit();
    this.withDirectory(await fse.realpath(this.directory));
    const content = await initializeWorkspace(this.directory);
    if (!this._local && !this._originalUrl) {
      this._originalUrl = await readSiteSource(this.directory);
    }
    this.log.info(`Studio content directory: ${content}`);
  }

  async importStudioContent() {
    if (!this._studio || this._local
      || (!this._importContent && await fse.pathExists(contentDirectory(this.directory)))) {
      return;
    }
    const options = {
      directory: this.directory,
      source: this._url,
      log: this.log,
      siteToken: this._siteToken,
      allowInsecure: this._allowInsecure,
    };
    const load = async (source) => {
      try {
        return await importSiteContent({ ...options, source });
      } catch (error) {
        if (error.status !== 401) {
          throw error;
        }
        await this.authenticateStudio().catch((loginError) => {
          throw Object.assign(loginError, { status: 401 });
        });
        return importSiteContent({ ...options, source, siteToken: this._siteToken });
      }
    };
    let result;
    try {
      result = await load(this._url);
    } catch (error) {
      if (error.status === 401 || this._originalUrl
        || await fse.pathExists(contentDirectory(this.directory))) {
        throw Error(`Unable to import site content: ${error.message}`);
      }
      this.log.warn(`The inferred content origin is unavailable: ${error.message}`);
      result = await load(await askSiteSource());
    }
    this._url = result.source;
    this._originalUrl = result.source;
  }

  async authenticateStudio() {
    if (!this._project.siteLoginUrl) {
      throw Error('This site requires authentication, but its EDS org/site could not be determined. Supply its https://main--site--org.aem.page origin with --url.');
    }
    const { server } = this._project;
    const login = `${server.scheme}://localhost:${server.port}/.aem/cli/login`;
    this.log.info(`Site authentication required. Sign in with Adobe/Okta: ${login}`);
    let success;
    let failure;
    let cancelled;
    try {
      await new Promise((resolve, reject) => {
        success = (token) => {
          this._siteToken = token;
          resolve();
        };
        failure = reject;
        cancelled = () => reject(Error('Site authentication cancelled.'));
        server.once('site-token', success);
        server.once('site-token-error', failure);
        this.once('stopped', cancelled);
        this.emit('authentication-required', login);
        if (this._open) {
          this.open('/.aem/cli/login').catch(failure);
        }
      });
    } finally {
      server.off('site-token', success);
      server.off('site-token-error', failure);
      this.off('stopped', cancelled);
    }
  }

  async afterStart() {
    if (!this._studio || this._launcher) {
      return;
    }
    const previous = this._project.proxyUrl;
    const { server } = this._project;
    server.studioImportPending = true;
    try {
      await this.importStudioContent();
      if (previous !== this._url) {
        this._project.withProxyUrl(this._url);
        await this._project.initHeadHtml();
        await this._project.initMetadataSheet();
      }
    } finally {
      server.studioImportPending = false;
    }
  }

  async checkGit() {
    try {
      const stat = await fse.lstat(path.resolve(this.directory, '.git'));
      if (stat.isFile()) {
        // Check if it's a submodule or a worktree
        if (await GitUtils.isGitSubmodule(this.directory)) {
          throw Error('git submodules are not supported.');
        }
        // Verify it's actually a worktree
        if (!await GitUtils.isGitWorktree(this.directory)) {
          throw Error('Unsupported git configuration: .git is a file but not a valid worktree or submodule.');
        }
        // It's a worktree - this is allowed
      }
    } catch (e) {
      if (e.code === 'ENOENT') {
        if (this._studio) {
          throw Error('This EDS project has no local Git repository. Run git init, then aem up --studio.');
        }
        throw Error('aem up needs local git repository.');
      }
      throw e;
    }
  }

  async init() {
    await super.init();
    await this.initStudio();
    if (!this._launcher) {
      if (this._studio && !this._siteToken) {
        this._siteToken = await getSiteTokenFromFile(this.directory);
      }
      await this.checkGit();
    }

    if (this._studio && !this._local && !this._originalUrl
      && !await GitUtils.getOrigin(this.directory)) {
      if (await fse.pathExists(contentDirectory(this.directory))) {
        this._local = true;
        this.log.info('No content origin configured. Starting Studio with local content.');
      } else {
        this._originalUrl = await askSiteSource();
      }
    }

    // Select a default only when no port was explicitly configured.
    if (this._httpPort === undefined || this._httpPort === -1) {
      this._httpPort = 3000;
      if (!this._launcher && await GitUtils.isGitWorktree(this.directory)) {
        const branch = await GitUtils.getBranch(this.directory);
        this._httpPort = GitUtils.hashBranchToPort(branch);
        this.log.info(chalk`Git worktree detected. Using port {cyan ${this._httpPort}} for branch {cyan ${branch}}`);
      }
    }

    // init dev default file params
    this._project = new HelixProject()
      .withCwd(this.directory)
      .withLiveReload(!this._launcher && this._liveReload)
      .withForwardBrowserLogs(this._forwardBrowserLogs)
      .withLogger(this._logger)
      .withKill(this._kill)
      .withPrintIndex(this._printIndex)
      .withAllowInsecure(this._allowInsecure)
      .withSiteToken(this._siteToken)
      .withCookies(this._cookies)
      .withHtmlFolder(this._htmlFolder)
      .withHtmlMount(this._htmlMount)
      .withPreferPlainHtml(this._preferPlainHtml)
      .withStudio(this._launcher ? 'launcher' : this._studio)
      .withLocal(this._local);

    this.log.info(chalk`{yellow     ___    ________  ___                          __      __ v${pkgJson.version}}`);
    this.log.info(chalk`{yellow    /   |  / ____/  |/  /  _____(_)___ ___  __  __/ /___ _/ /_____  _____}`);
    this.log.info(chalk`{yellow   / /| | / __/ / /|_/ /  / ___/ / __ \`__ \\/ / / / / __ \`/ __/ __ \\/ ___/}`);
    this.log.info(chalk`{yellow  / ___ |/ /___/ /  / /  (__  ) / / / / / / /_/ / / /_/ / /_/ /_/ / /}`);
    this.log.info(chalk`{yellow /_/  |_/_____/_/  /_/  /____/_/_/ /_/ /_/\\__,_/_/\\__,_/\\__/\\____/_/}`);
    this.log.info('');

    // Check for updates asynchronously (non-blocking)
    checkForUpdates('@adobe/aem-cli', pkgJson.version, this.log).catch(() => {
      // Silently ignore errors
    });

    const ref = this._local ? null : await GitUtils.getBranch(this.directory).catch((error) => {
      if (this._studio && error.code === 'NotFoundError') {
        return GitUtils.DEFAULT_BRANCH;
      }
      throw error;
    });
    let gitUrlError;
    if (!this._local) {
      try {
        this._gitUrl = await GitUtils.getOriginURL(this.directory, { ref });
      } catch (e) {
        gitUrlError = e;
      }
    }

    if (this._local) {
      if (this._originalUrl) {
        throw Error('--local and --url cannot be used together.');
      }
      this._url = null;
    } else if (!this._gitUrl) {
      if (!gitUrlError && this._studio && this._originalUrl && !this._originalUrl.includes('{{')) {
        this._url = this._originalUrl;
      } else if (gitUrlError) {
        if (this._originalUrl && !this._originalUrl.includes('{{')) {
          this.log.warn(chalk`Could not parse git remote origin URL: {yellow ${gitUrlError.message}}`);
          this.log.warn(chalk`Continuing with the provided {cyan --url} value.`);
          this._url = this._originalUrl;
        } else {
          this.log.error(chalk`Could not parse git remote origin URL: {yellow ${gitUrlError.message}}`);
          this.log.error('The git remote origin uses an SSH URL format that cannot be automatically resolved.');
          this.log.error(chalk`Please specify the content origin URL using the {cyan --url} option:`);
          this.log.error(chalk`  {cyan aem up --url https://main--<repo>--<owner>.aem.page}`);
          throw Error('Invalid git remote origin URL. Use --url to specify the content origin.');
        }
      } else {
        throw Error('No git remote found. Make sure you have a remote "origin" configured.');
      }
    } else {
      await this.initUrl(this._gitUrl, ref);
    }
    this._project.withProxyUrl(this._url);
    const extracted = this._url ? this.extractSiteAndOrg(this._url) : {};
    const site = extracted.site || (this._studio ? this._gitUrl?.repo : null);
    const org = extracted.org || (this._studio ? this._gitUrl?.owner : null);
    if (site && org) {
      this._project
        .withSite(site)
        .withOrg(org)
        .withSiteLoginUrl(
          // TODO switch to production URL
          `https://admin.hlx.page/login/${org}/${site}/main?client_id=aem-cli&redirect_uri=${encodeURIComponent(`http://localhost:${this._httpPort}/.aem/cli/login/ack`)}&selectAccount=true`,
        );
    }

    await this.initServerOptions();

    try {
      await this._project.init();
      if (!this._local) {
        await this.watchGit();
      }
    } catch (e) {
      throw Error(`Unable to start AEM: ${e.message}`);
    }

    this._project.on('stopped', async () => {
      await this.stop();
    });
  }

  // eslint-disable-next-line class-methods-use-this
  extractSiteAndOrg(url) {
    const { hostname } = new URL(url);
    const parts = hostname.split('.');
    const errorResult = { site: null, org: null };
    if (parts.length < 3) {
      return errorResult;
    }
    if (!['live', 'page'].includes(parts[2]) || !['hlx', 'aem'].includes(parts[1])) {
      return errorResult;
    }
    const [, site, org] = parts[0].split('--');
    return { site, org };
  }

  async initUrl(gitUrl, ref) {
    const dnsName = `${ref.replace(/\//g, '-')}--${gitUrl.repo}--${gitUrl.owner}`;
    // check length limit
    if (dnsName.length > 63) {
      this.log.error(chalk`URL {yellow https://${dnsName}.aem.page} exceeds the 63 character limit for DNS labels.`);
      this.log.error(chalk`Please use a shorter branch name or a shorter repository name.`);
      await this.stop();
      throw Error('branch name too long');
    }

    const url = this._originalUrl || 'https://main--{{repo}}--{{owner}}.aem.page';
    this._url = url.replace(/\{\{(owner|repo)\}\}/g, (_, key) => gitUrl[key]);
  }

  /**
   * Watches the git repository for changes and restarts the server if necessary.
   */
  async watchGit() {
    let timer = null;

    // Resolve the actual git directory for worktrees
    const gitDir = await GitUtils.getGitDirectory(this._project.directory);

    this._watcher = chokidar.watch(gitDir, {
      persistent: true,
      ignoreInitial: true,
      // git's fsmonitor daemon creates a unix socket that fs.watch cannot watch
      ignored: /fsmonitor--daemon/,
    });

    this._watcher.on('error', (err) => {
      this.log.warn(`unable to watch git directory: ${err.message}`);
    });

    this._watcher.on('all', (eventType, file) => {
      if (file.endsWith('.git/HEAD') || file.endsWith('.git\\HEAD') || file.match(/\.git[/\\]refs[/\\]heads[/\\].+/)) {
        if (timer) {
          clearTimeout(timer);
        }
        // debounce a bit in case several files are changed at once
        timer = setTimeout(async () => {
          timer = null;
          if (!this._watcher) {
            // watcher was closed in the meantime
            return;
          }
          try {
            // restart if any of the files is not ignored
            const ref = await GitUtils.getBranch(this.directory);
            const gitUrl = await GitUtils.getOriginURL(this.directory, { ref });
            if (gitUrl.toString() !== this._gitUrl.toString()) {
              this.log.info('git HEAD or remotes changed, reconfiguring server...');
              this._gitUrl = gitUrl;
              await this.initUrl(gitUrl, ref);
              this._project.withProxyUrl(this._url);
              await this._project.initHeadHtml();
              this.log.info(`Updated proxy to ${this._url}`);
              this.emit('changed', this);
            }
          } catch {
            // ignore
          }
        }, 100);
      }
    });
  }
}
