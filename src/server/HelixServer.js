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
import crypto from 'crypto';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { promisify } from 'util';
import path from 'path';
import { lstat, readFile } from 'fs/promises';
import compression from 'compression';
import utils from './utils.js';
import RequestContext from './RequestContext.js';
import { asyncHandler, BaseServer } from './BaseServer.js';
import LiveReload from './LiveReload.js';
import { saveSiteTokenToFile } from '../config/config-utils.js';
import { CONTENT_DIR } from '../content/content-shared.js';
import { contentDirectory } from '../content/studio-workspace.js';
import { renderContentHtml } from '../content/content-html-pipeline.js';
import { resolveDaImsClientId, resolveDaImsScope, startDaLoginRedirect } from '../content/da-auth.js';
import ContentStudio from './ContentStudio.js';

const LOGIN_ROUTE = '/.aem/cli/login';
const LOGIN_ACK_ROUTE = '/.aem/cli/login/ack';
const DA_LOGIN_ROUTE = '/.aem/cli/da-login';

// Local dev-server only, but both routes trigger real side effects (a live server
// bind on :9898, an outbound redirect to IMS) — cap abuse from a runaway page/script.
const daContentAuthRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
});

// HTML folder candidate extensions, in lookup order.
// First entry takes precedence when multiple candidates exist on disk.
const HTML_FOLDER_EXTENSIONS = ['.html', '.plain.html'];
const HTML_FOLDER_EXTENSIONS_PREFER_PLAIN = [...HTML_FOLDER_EXTENSIONS].reverse();

export class HelixServer extends BaseServer {
  /**
   * Creates a new HelixServer for the given project.
   * @param {HelixProject} project
   */
  constructor(project) {
    super(project);
    this._liveReload = null;
    this._enableLiveReload = false;
    this._forwardBrowserLogs = false;
    this._app.use(compression());
    this._autoLogin = true;
    this._cookies = false;
  }

  withLiveReload(value) {
    this._enableLiveReload = value;
    return this;
  }

  withStudio(value) {
    this._enableStudio = value;
    return this;
  }

  withForwardBrowserLogs(value) {
    this._forwardBrowserLogs = value;
    return this;
  }

  get forwardBrowserLogs() {
    return this._forwardBrowserLogs;
  }

  withSiteToken(value) {
    this._siteToken = value;
    return this;
  }

  withCookies(value) {
    this._cookies = value;
    return this;
  }

  withHtmlFolder(folder, mount) {
    this._htmlFolder = folder;
    this._htmlMount = mount;
    this._mountPrefix = mount.endsWith('/') ? mount : `${mount}/`;
    return this;
  }

  withPreferPlainHtml(value) {
    this._preferPlainHtml = value;
    return this;
  }

  get mountPrefix() {
    return this._mountPrefix;
  }

  async handleLogin(req, res) {
    const userAgent = req.headers['user-agent']?.toLowerCase();
    if (userAgent?.includes('safari') && !userAgent?.includes('chrome')) {
      res.status(403).send(`
<p>It looks like you are using Safari to login via the AEM CLI...</p>
<p>Unfortunately, the login flow is not supported at the moment in Safari. You can follow the progress at the following <a href="https://github.com/adobe/helix-cli/issues/2498">Github issue</a>.</p>
<p>Please use Google Chrome or Mozilla Firefox in the meantime for login.</p>
<p>To avoid changing your default browser, you can:</p>
<ol>
  <li>Start the CLI with the <strong>--no-open</strong> option to avoid opening the browser automatically</li>
  <li>Open  Chrome or Firefox and login via the CLI</li>
  <li>Close the CLI and start it again normally</li>
</ol>
<p>Once you are logged in, the token is available for 24h and you can do the rest of your work in your favorite browser.</p>
`);
      return;
    }

    // disable autologin if login was called at least once
    this._autoLogin = false;
    // clear any previous login errors
    delete this.loginError;

    if (!this._project.siteLoginUrl) {
      res.status(404).send('Login not supported. Could not extract site and org information.');
      return;
    }

    this.log.info(`Starting login process for : ${this._project.org}/${this._project.site}. Redirecting...`);
    this._loginState = crypto.randomUUID();
    const loginUrl = new URL(this._project.siteLoginUrl);
    loginUrl.searchParams.set('redirect_uri', `${this.scheme}://localhost:${this.port}${LOGIN_ACK_ROUTE}`);
    loginUrl.searchParams.set('state', this._loginState);
    res.status(302).set('location', loginUrl.href).send('');
  }

  /**
   * Kicks off the IMS login flow for a page that needs the da.live preview cookie
   * (see {@link utils.injectDaContentAuthScript}). Redirects to IMS; the browser comes
   * back to the `return` url (validated same-origin, to avoid leaking the token via an
   * open redirect) with `#access_token=...` once the fixed :9898 callback catches it.
   */
  handleDaLogin(req, res) {
    if (!req.query.return) {
      res.status(400).send('Invalid or missing return url.');
      return;
    }
    const expectedOrigin = `${req.protocol}://${req.get('host')}`;
    let target;
    try {
      const parsed = new URL(req.query.return, expectedOrigin);
      if (parsed.origin !== expectedOrigin) {
        throw new Error('cross-origin return url');
      }
      target = parsed.href;
    } catch (e) {
      res.status(400).send('Invalid or missing return url.');
      return;
    }
    this.log.debug(`Starting da.live login, returning to ${target} when done.`);
    const authUrl = startDaLoginRedirect(target);
    res.status(302).set('location', authUrl).send('');
  }

  async handleLoginAck(req, res) {
    const CACHE_CONTROL = 'no-store, private, must-revalidate';
    const CORS_HEADERS = {
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    };

    const { origin } = req.headers;
    if (['https://admin.hlx.page', 'https://admin-ci.hlx.page'].includes(origin)) {
      CORS_HEADERS['access-control-allow-origin'] = origin;
    }

    if (req.method === 'OPTIONS') {
      res.status(200).set(CORS_HEADERS).send('');
      return;
    }

    if (req.method === 'POST') {
      const { state, siteToken } = req.body;
      try {
        if (!this._loginState || this._loginState !== state) {
          this.loginError = { message: 'Login Failed: We received an invalid state.' };
          this.log.warn('State mismatch. Discarding site token.');
          res.status(400)
            .set(CORS_HEADERS)
            .set('cache-control', CACHE_CONTROL)
            .send('Invalid state');
          return;
        }

        if (!siteToken) {
          this.loginError = { message: 'Login Failed: Missing site token.' };
          res.status(400)
            .set('cache-control', CACHE_CONTROL)
            .set(CORS_HEADERS)
            .send('Missing site token');
          return;
        }

        this.withSiteToken(siteToken);
        this._project.siteToken = siteToken;
        this._project.headHtml.setSiteToken(siteToken);
        this._project.metadataSheet?.setSiteToken(siteToken);
        try {
          await saveSiteTokenToFile(siteToken, this._project.directory);
        } catch (error) {
          this.emit('site-token-error', error);
          throw error;
        }
        this.log.info('Site token received and saved to file.');
        this.emit('site-token', siteToken);

        res.status(200)
          .set('cache-control', CACHE_CONTROL)
          .set(CORS_HEADERS)
          .send('Login successful.');
        return;
      } finally {
        delete this._loginState;
      }
    }

    if (this.loginError) {
      res.status(400)
        .set('cache-control', CACHE_CONTROL)
        .send(this.loginError.message);
      delete this.loginError;
      return;
    }

    if (this.studioImportPending) {
      res.status(200).set('cache-control', CACHE_CONTROL).type('html')
        .send('<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="2"><title>AEM Studio</title><p>Signed in. Importing site content into your local workspace...</p></html>');
      return;
    }

    res.status(302)
      .set('cache-control', CACHE_CONTROL)
      .set('location', this._enableStudio ? '/.aem/cli/studio?path=/' : '/')
      .send('');
  }

  /**
   * Resolves a candidate file inside the HTML folder, returning its absolute path
   * if it exists and passes the security check, or null otherwise.
   * @param {string} relativePath path relative to HTML folder
   * @returns {Promise<string|null>} absolute path, or null if missing/invalid
   */
  async resolveCandidate(relativePath) {
    const file = path.resolve(
      this._project.directory,
      this._htmlFolder,
      relativePath,
    );

    if (!utils.validatePathSecurity(file, this._project.directory)) {
      return null;
    }

    try {
      const stats = await lstat(file);
      if (stats.isFile()) {
        return file;
      }
    } catch (e) {
      // not found
    }
    return null;
  }

  /**
   * Resolves which HTML file to serve from the HTML folder
   * @param {string} relativePath path relative to HTML folder
   * @returns {Promise<{file: string, isPlain: boolean}|null>} resolved file info or null
   */
  async resolveHtmlFolderFile(relativePath) {
    // Don't process if it already has an extension
    if (relativePath.includes('.')) {
      return null;
    }

    const candidates = this._preferPlainHtml
      ? HTML_FOLDER_EXTENSIONS_PREFER_PLAIN
      : HTML_FOLDER_EXTENSIONS;

    for (const ext of candidates) {
      // eslint-disable-next-line no-await-in-loop
      const file = await this.resolveCandidate(`${relativePath}${ext}`);
      if (file) {
        return { file, isPlain: ext === '.plain.html' };
      }
    }

    return null;
  }

  /**
   * Transforms .plain.html content into complete HTML with head.html
   * @param {string} plainHtmlFile path to .plain.html file
   * @returns {Promise<string>} complete HTML document
   */
  async transformPlainHtml(plainHtmlFile) {
    const plainContent = await readFile(plainHtmlFile, 'utf-8');

    // Extract metadata and clean content
    const { content, metadata } = utils.extractMetadataBlock(plainContent);

    // Extract default metadata values from content
    const defaults = utils.extractDefaultMetadata(content);

    // Get head HTML using existing HeadHtmlSupport
    await this._project.headHtml.update();
    const headHtml = this._project.headHtml.localHtml || '';

    // Generate meta tags from metadata with defaults
    const metaTags = utils.generateMetaTags(metadata, defaults);

    // Wrap in complete HTML structure
    return utils.wrapPlainHtml(content, headHtml, metaTags);
  }

  /**
   * HTML Folder handler - serves HTML files without extensions
   * @param {Express.Request} req request
   * @param {Express.Response} res response
   * @param {Function} next next middleware
   */
  async handleHtmlFolderRequest(req, res, next) {
    const pathname = req.path;

    let relativePath;
    if (pathname.startsWith(this._mountPrefix)) {
      relativePath = pathname.slice(this._mountPrefix.length);
    } else {
      return next();
    }

    // Handle directory requests (trailing slash) by appending 'index'
    if (relativePath === '' || relativePath.endsWith('/')) {
      relativePath = `${relativePath}index`.replace(/\/+/g, '/');
    }

    // Resolve which file to serve (.html or .plain.html)
    const resolvedFile = await this.resolveHtmlFolderFile(relativePath);
    if (!resolvedFile) {
      // Serve static assets (e.g. .json) from the html-folder as-is
      if (relativePath.includes('.')) {
        return this.serveHtmlFolderStaticFile(req, res, next, relativePath);
      }
      return next();
    }

    const { log } = this;
    const liveReload = this._liveReload;

    // Register for live reload if enabled
    if (liveReload) {
      liveReload.startRequest(req.id, req.url);
    }

    // Load content (handle .plain.html transformation)
    let htmlContent;
    if (resolvedFile.isPlain) {
      htmlContent = await this.transformPlainHtml(resolvedFile.file);
    } else {
      htmlContent = await readFile(resolvedFile.file, 'utf-8');
    }

    // Inject live reload script
    if (liveReload) {
      htmlContent = utils.injectLiveReloadScript(htmlContent, this);
    }

    // Send response
    res.set({
      'content-type': 'text/html; charset=utf-8',
      'access-control-allow-origin': '*',
    });
    res.send(htmlContent);

    // Register with live reload
    if (liveReload) {
      liveReload.registerFile(req.id, resolvedFile.file);
      liveReload.endRequest(req.id);
    }

    log.debug(`served HTML file ${resolvedFile.file} for ${req.url}`);
    return undefined;
  }

  /**
   * Serves static files from the HTML folder as-is
   * @param {Express.Request} req request
   * @param {Express.Response} res response
   * @param {Function} next next middleware
   * @param {string} relativePath path relative to HTML folder
   */
  async serveHtmlFolderStaticFile(req, res, next, relativePath) {
    if (relativePath.includes('/../') || relativePath.includes('..')) {
      return next();
    }

    const filePath = path.resolve(
      this._project.directory,
      this._htmlFolder,
      relativePath,
    );

    if (!utils.validatePathSecurity(
      filePath,
      this._project.directory,
    )) {
      return next();
    }

    try {
      const stats = await lstat(filePath);
      if (!stats.isFile()) {
        return next();
      }
    } catch (e) {
      return next();
    }

    const sendFile = promisify(res.sendFile).bind(res);
    try {
      await sendFile(filePath, {
        dotfiles: 'allow',
        headers: { 'access-control-allow-origin': '*' },
      });
      this.log.debug(
        `served static file ${filePath} for ${req.url}`,
      );
    } catch (e) {
      return next();
    }
    return undefined;
  }

  /**
   * Proxy Mode route handler
   * @param {Express.Request} req request
   * @param {Express.Response} res response
   */
  async handleProxyModeRequest(req, res) {
    const sendFile = promisify(res.sendFile).bind(res);
    const ctx = new RequestContext(req, this._project);
    const { id } = ctx;
    const { log } = this;
    const proxyUrl = this._project.proxyUrl ? new URL(this._project.proxyUrl) : null;

    const filePath = path.join(this._project.directory, ctx.path);
    if (path.relative(this._project.directory, filePath).startsWith('..')) {
      log.info(`refuse to serve file outside the project directory: ${filePath}`);
      res.status(403).send('');
      return;
    }

    // Check if the file is ignored by .hlxignore
    if (this._project.hlxIgnore) {
      // IgnoreConfig expects relative paths from project root
      const relativePath = path.relative(this._project.directory, filePath);
      const isIgnored = this._project.hlxIgnore.ignores(relativePath);
      if (isIgnored) {
        log.warn(`Warning: Proxying ignored file: ${ctx.path} (matched by .hlxignore)`);
      }
    }

    const liveReload = this._liveReload;
    if (liveReload) {
      liveReload.startRequest(ctx.requestId, ctx.path);
    }
    const pfx = log.level === 'silly' ? `[${id}] ` : '';

    if (log.level === 'silly') {
      log.trace(`${pfx}>>>--------------------------`);
      log.trace(`${pfx}> ${req.method} ${req.url}`);
      Object.entries(req.headers).forEach(([name, value]) => {
        log.trace(`${pfx}> ${name}: ${value}`);
      });
      log.trace(`[${id}]`);
    }

    // try to serve static
    try {
      // Check content/ first — prefer local content checkout over proxy
      const contentDir = contentDirectory(this._project.directory);
      const contentFilePath = path.join(contentDir, ctx.path);
      if (!path.relative(contentDir, contentFilePath).startsWith('..')) {
        try {
          if (contentFilePath.endsWith('.html')) {
            // readFile throws EISDIR for directories and ENOENT for missing files
            // .plain.html is a virtual URL convention — AEM never stores .plain.html files,
            // so always read the corresponding .html file and serve the <main> fragment.
            const isPlainFallback = contentFilePath.endsWith('.plain.html');
            const servedFilePath = isPlainFallback
              ? `${contentFilePath.slice(0, -'.plain.html'.length)}.html`
              : contentFilePath;
            let htmlContent = await readFile(servedFilePath, 'utf-8');
            htmlContent = utils.rewriteDaContentImageUrls(
              htmlContent,
              this._project.org,
              this._project.site,
            );
            const previewOrigin = this._project.org && this._project.site
              ? `https://main--${this._project.site}--${this._project.org}.preview.da.live`
              : null;
            // Content may already reference the preview host directly (not just via
            // the content.da.live rewrite above), so gate on presence, not on rewrite.
            const needsDaContentAuth = !!previewOrigin && htmlContent.includes(previewOrigin);
            if (this._project.metadataSheet) {
              this._project.metadataSheet.setCookie(req.headers.cookie || '');
              await this._project.metadataSheet.ensureLoaded();
            }
            const metadataSheetRows = this._project.metadataSheet?.getRows();
            if (isPlainFallback) {
              if (liveReload) {
                liveReload.registerFile(ctx.requestId, servedFilePath);
              }
              const rendered = await renderContentHtml(htmlContent, {
                path: ctx.path,
                log,
                metadataSheetRows,
                headers: req.headers,
                org: this._project.org,
                site: this._project.site,
              });
              const fragment = rendered ?? utils.extractMainContent(htmlContent);
              res.set({
                'content-type': 'text/html; charset=utf-8',
                'access-control-allow-origin': '*',
              });
              res.send(fragment);
              log.debug(`${pfx}served from ${CONTENT_DIR}/: ${ctx.path}`);
              return;
            }
            await this._project.headHtml.update();
            const headHtml = this._project.headHtml.localHtml || '';
            const rendered = await renderContentHtml(htmlContent, {
              path: ctx.path,
              log,
              headHtml,
              metadataSheetRows,
              headers: req.headers,
              org: this._project.org,
              site: this._project.site,
            });
            if (rendered !== null) {
              htmlContent = rendered;
            } else if (!htmlContent.includes('<head>')) {
              // pipeline failed to render -- fall back to a minimal wrap so local dev never
              // breaks outright on a rendering bug.
              htmlContent = `<html><head>${headHtml}</head>${htmlContent}</html>`;
            } else {
              // content already had its own <head> -- still merge in the local head.html
              htmlContent = htmlContent.replace(/<\/head>/i, `${headHtml}</head>`);
            }
            if (proxyUrl) {
              const proxyPageUrl = new URL(ctx.url, proxyUrl);
              for (const [key, value] of proxyUrl.searchParams.entries()) {
                proxyPageUrl.searchParams.append(key, value);
              }
              htmlContent = utils.injectMeta(htmlContent, {
                'hlx:proxyUrl': proxyPageUrl.href,
              });
            }
            if (needsDaContentAuth) {
              htmlContent = utils.injectDaContentAuthScript(htmlContent, {
                previewOrigin,
                probePath: utils.findDaPreviewProbePath(htmlContent, previewOrigin),
                clientId: resolveDaImsClientId(),
                scope: resolveDaImsScope(),
              });
            }
            if (liveReload) {
              htmlContent = utils.injectLiveReloadScript(htmlContent, this);
              liveReload.registerFile(ctx.requestId, contentFilePath);
            }
            res.set({
              'content-type': 'text/html; charset=utf-8',
              'access-control-allow-origin': '*',
            });
            res.send(htmlContent);
            log.debug(`${pfx}served from ${CONTENT_DIR}/: ${ctx.path}`);
            return;
          }
          // sendFile throws EISDIR for directories and ENOENT for missing files
          await sendFile(contentFilePath, {
            dotfiles: 'allow',
            headers: { 'access-control-allow-origin': '*' },
          });
          if (liveReload) {
            liveReload.registerFile(ctx.requestId, contentFilePath);
          }
          log.debug(`${pfx}served from ${CONTENT_DIR}/: ${ctx.path}`);
          return;
        } catch (e) {
          log.debug(`${pfx}${CONTENT_DIR}/ miss for ${ctx.path}: ${e.code}`);
        }
      }

      // Check if it's an HTML file and live reload is enabled
      if (liveReload && filePath.endsWith('.html')) {
        // Read the HTML file and inject the livereload script
        let htmlContent = await readFile(filePath, 'utf-8');
        htmlContent = utils.injectLiveReloadScript(htmlContent, this);

        res.set({
          'content-type': 'text/html; charset=utf-8',
          'access-control-allow-origin': '*',
        });
        res.send(htmlContent);
        liveReload.registerFile(ctx.requestId, filePath);
        log.debug(`${pfx}served local HTML file with livereload: ${filePath}`);
      } else {
        // Serve other files normally
        await sendFile(filePath, {
          dotfiles: 'allow',
          headers: {
            'access-control-allow-origin': '*',
          },
        });
        if (liveReload) {
          liveReload.registerFile(ctx.requestId, filePath);
        }
        log.debug(`${pfx}served local file ${filePath}`);
      }
      return;
    } catch (e) {
      log.debug(`${pfx}unable to deliver local file ${ctx.path} - ${e.stack || e}`);
      if (res.headersSent) {
        return;
      }
    } finally {
      if (liveReload) {
        liveReload.endRequest(ctx.requestId);
      }
    }

    if (!proxyUrl) {
      res.status(404).type('text').send('Local file not found.');
      return;
    }

    try {
      // use proxy
      const url = new URL(ctx.url, proxyUrl);
      for (const [key, value] of proxyUrl.searchParams.entries()) {
        url.searchParams.append(key, value);
      }

      await utils.proxyRequest(ctx, url.href, req, res, {
        injectLiveReload: this._project.liveReload,
        headHtml: this._project.headHtml,
        indexer: this._project.indexer,
        cacheDirectory: this._project.cacheDirectory,
        file404html: this._project.file404html,
        siteToken: this._siteToken,
        loginPath: LOGIN_ROUTE,
        autoLogin: this._autoLogin,
        cookies: this._cookies,
      });
    } catch (err) {
      log.error(`${pfx}failed to proxy AEM request ${ctx.path}: ${err.message}`);
      res.status(502).send(`Failed to proxy AEM request: ${err.message}`);
    }

    this.emit('request', req, res, ctx);
  }

  async setupApp() {
    if (this._enableStudio && !['127.0.0.1', 'localhost', '::1'].includes(this.addr)) {
      throw new Error('Studio requires a loopback bind address. Use --addr 127.0.0.1.');
    }
    await super.setupApp();
    if (this._enableStudio) {
      const launcher = this._enableStudio === 'launcher';
      const studio = new ContentStudio(this._project, this, { launcher });
      studio.setup(this.app);
      this.log.info('Local content Studio: /.aem/cli/studio?path=/');
      if (launcher) {
        return;
      }
    }
    if (this._enableLiveReload) {
      this._liveReload = new LiveReload(this.log);
      this._liveReload.withForwardBrowserLogs(this._forwardBrowserLogs);
      await this._liveReload.init(this.app, this._server);
    }

    this.app.get(LOGIN_ROUTE, asyncHandler(this.handleLogin.bind(this)));
    this.app.get(LOGIN_ACK_ROUTE, asyncHandler(this.handleLoginAck.bind(this)));
    this.app.post(LOGIN_ACK_ROUTE, express.json(), asyncHandler(this.handleLoginAck.bind(this)));
    this.app.options(LOGIN_ACK_ROUTE, asyncHandler(this.handleLoginAck.bind(this)));
    this.app.get(
      '/__internal__/da-content-auth.js',
      daContentAuthRateLimit,
      (req, res) => utils.serveDaContentAuthScript(res),
    );
    this.app.get(DA_LOGIN_ROUTE, daContentAuthRateLimit, this.handleDaLogin.bind(this));

    // Add HTML folder handler before the general proxy handler
    if (this._htmlFolder) {
      const mountPattern = new RegExp(`^${this._mountPrefix}.*`);
      this.app.get(mountPattern, asyncHandler(this.handleHtmlFolderRequest.bind(this)));
      this.log.info(`Serving HTML files from folder: ${this._htmlFolder} at ${this._htmlMount}`);
    }

    const handler = asyncHandler(this.handleProxyModeRequest.bind(this));
    this.app.get(/.*/, handler);
    this.app.post(/.*/, handler);
  }

  async doStop() {
    await super.stop();
    if (this._liveReload) {
      await this._liveReload.stop();
      delete this._liveReload;
    }
  }
}
