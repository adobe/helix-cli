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
import { renameSync } from 'fs';
import fs from 'fs/promises';
import http from 'http';
import path from 'path';
import open from 'open';
import { ensureGitIgnored } from '../content/content-git.js';
import { stateDirectory } from '../content/studio-workspace.js';
import {
  DA_TOKEN_IGNORE_ENTRY, getValidToken, resolveDaImsClientId, resolveDaImsOrigin,
  resolveDaImsScope, resolveDaTokenFile,
} from '../content/da-auth.js';

const ORIGIN = 'http://localhost:9898';
const fail = (status, message) => Object.assign(new Error(message), { status });

export default class StudioDaAuth {
  constructor(directory) {
    this.directory = directory;
    this.session = null;
    this.state = 'idle';
    this.message = '';
  }

  async snapshot() {
    let authenticated = false;
    try {
      await getValidToken({ info() {} }, process.env.AEM_DA_TOKEN, this.directory, {
        interactive: false,
      });
      authenticated = true;
    } catch {
      // Only expose credential availability, never the token.
    }
    const expired = this.state === 'signed-in' && !authenticated;
    let method = null;
    if (authenticated) {
      method = process.env.AEM_DA_TOKEN ? 'api-token' : 'cached';
    }
    return {
      state: expired ? 'idle' : this.state,
      authenticated,
      method,
      message: expired ? 'DA credentials expired. Sign in with Adobe again.' : this.message,
      loginUrl: this.session?.url || null,
    };
  }

  finish(session, state, message) {
    clearTimeout(session.timeout);
    session.rejectStart?.(fail(409, message));
    session.server.close();
    if (this.session === session) {
      this.session = null;
      this.state = state;
      this.message = message;
    }
  }

  cancel() {
    if (this.session) {
      this.finish(this.session, 'idle', 'Adobe sign-in cancelled. Local content is unchanged.');
    }
  }

  async signOut() {
    if (process.env.AEM_DA_TOKEN) {
      throw fail(409, 'Studio is using AEM_DA_TOKEN. Remove that override and restart Studio before signing out.');
    }
    this.cancel();
    const files = [];
    for (const storage of new Set([stateDirectory(this.directory), this.directory])) {
      const directory = path.join(storage, '.hlx');
      const file = path.join(storage, resolveDaTokenFile());
      for (const target of [directory, file]) {
        // eslint-disable-next-line no-await-in-loop
        const stat = await fs.lstat(target).catch((error) => {
          if (error.code === 'ENOENT') {
            return null;
          }
          throw error;
        });
        if (stat && (stat.isSymbolicLink()
          || (target === directory ? !stat.isDirectory() : !stat.isFile()))) {
          throw fail(409, 'DA credential paths must not be symbolic links or special files. Review them before signing out.');
        }
        if (target === file && stat) {
          files.push(file);
        }
      }
    }
    for (const file of files) {
      // eslint-disable-next-line no-await-in-loop
      await fs.unlink(file).catch((error) => {
        if (error.code !== 'ENOENT') {
          throw error;
        }
      });
    }
    this.state = 'signed-out';
    this.message = 'Signed out of Studio. Local DA credentials removed; other Adobe apps remain signed in. Choose Sign in with Adobe to request login again.';
    return this.snapshot();
  }

  async start({ openBrowser = true, returnTo } = {}) {
    if (this.session) {
      throw fail(409, 'An Adobe sign-in is already waiting.');
    }
    if (process.env.AEM_DA_TOKEN) {
      throw fail(409, 'Studio is using AEM_DA_TOKEN. Remove that override before switching to browser credentials.');
    }
    const origin = new URL(resolveDaImsOrigin());
    if (origin.username || origin.password || (origin.protocol !== 'https:'
      && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)))) {
      throw fail(400, 'Use an HTTPS Adobe IMS origin.');
    }
    let returnUrl = null;
    if (returnTo) {
      returnUrl = new URL(returnTo);
      if (!['http:', 'https:'].includes(returnUrl.protocol)
        || !['localhost', '127.0.0.1', '[::1]'].includes(returnUrl.hostname)
        || returnUrl.pathname !== '/.aem/cli/studio') {
        throw fail(400, 'Return to the local Studio only.');
      }
    }
    const session = {
      state: crypto.randomBytes(32).toString('hex'),
      tokenFile: resolveDaTokenFile(),
      finishing: false,
      returnTo: returnUrl?.href || null,
    };
    session.server = http.createServer((req, res) => {
      this.handle(req, res, session).catch(() => {
        if (!res.headersSent) {
          res.writeHead(500);
        }
        res.end('Could not complete Adobe sign-in. Return to Studio and retry.');
        if (session.finishing) {
          this.finish(session, 'error', 'Could not save Adobe credentials. Check local file permissions and retry.');
        }
      });
    });
    this.session = session;
    this.state = 'waiting';
    this.message = 'Complete Adobe sign-in in your browser. No content will be uploaded.';
    try {
      await new Promise((resolve, reject) => {
        session.rejectStart = reject;
        session.server.once('error', reject);
        session.server.listen(9898, 'localhost', resolve);
      });
    } catch {
      this.finish(session, 'error', 'The Adobe callback port 9898 is unavailable. Finish another CLI sign-in or free that port, then retry.');
      throw fail(409, this.message);
    }
    if (this.session !== session) {
      throw fail(409, 'Adobe sign-in was cancelled.');
    }
    session.timeout = setTimeout(() => {
      this.finish(session, 'error', 'Adobe sign-in timed out. Choose Sign in with Adobe to retry.');
    }, 5 * 60 * 1000);
    const url = new URL('/ims/authorize/v2', origin);
    url.search = new URLSearchParams({
      response_type: 'token',
      client_id: resolveDaImsClientId(),
      scope: resolveDaImsScope(),
      redirect_uri: `${ORIGIN}/callback`,
      state: session.state,
      prompt: 'login',
      profile_filter: 'false',
    }).toString();
    session.url = url.href;
    if (openBrowser) {
      try {
        await open(session.url);
      } catch {
        if (this.session === session) {
          this.message = 'Open the Adobe sign-in link below, then return to Studio.';
        }
      }
    }
    return this.snapshot();
  }

  async handle(req, res, session) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const nonce = crypto.randomBytes(24).toString('base64');
    res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`);
    if (req.headers.host !== 'localhost:9898' || this.session !== session) {
      res.writeHead(403);
      res.end('Invalid callback host or expired sign-in.');
      return;
    }
    const url = new URL(req.url, ORIGIN);
    if (url.pathname === '/callback' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Adobe sign-in</title></head>
<body><h1>Adobe sign-in</h1><p role="status">Completing sign-in...</p>
<p><a id="studio-return" hidden>Return to AEM Studio</a></p><script nonce="${nonce}">
const returnTo = ${JSON.stringify(session.returnTo)};
if (returnTo) {
  const link = document.querySelector('#studio-return');
  link.href = returnTo;
  link.hidden = false;
}
const values = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, '', '/callback');
fetch('/token', {
  method: 'POST',
  credentials: 'omit',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    state: values.get('state'), token: values.get('access_token'),
    expiresIn: values.get('expires_in'), error: values.get('error')
  })
}).then(response => {
  if (!response.ok) throw new Error('Sign-in was not accepted. Return to Studio and retry.');
  document.querySelector('p').textContent = 'Signed in. Return to AEM Studio. No content has been uploaded.';
  if (returnTo) {
    try {
      window.opener?.postMessage({ type: 'aem-studio-da-auth-complete' }, new URL(returnTo).origin);
      window.opener?.focus();
    } catch {}
    window.close();
    setTimeout(() => location.replace(returnTo), 400);
  }
}).catch(() => {
  document.querySelector('p').textContent = 'Sign-in could not finish. Return to Studio and retry.';
});
</script></body></html>`);
      return;
    }
    if (url.pathname !== '/token' || req.method !== 'POST') {
      res.writeHead(404);
      res.end();
      return;
    }
    if (req.headers.origin !== ORIGIN
      || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
      || req.headers['content-type']?.split(';')[0] !== 'application/json') {
      res.writeHead(403);
      res.end('Invalid callback origin or content type.');
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 65536) {
        res.writeHead(413);
        res.end('Callback is too large.');
        return;
      }
      chunks.push(chunk);
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      res.writeHead(400);
      res.end('Invalid callback.');
      return;
    }
    const received = typeof body?.state === 'string' ? Buffer.from(body.state) : Buffer.alloc(0);
    const expected = Buffer.from(session.state);
    if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
      res.writeHead(400);
      res.end('Invalid sign-in state.');
      return;
    }
    if (session.finishing) {
      res.writeHead(409);
      res.end('Sign-in is already completing.');
      return;
    }
    if (body.error) {
      res.writeHead(400);
      res.end('Adobe sign-in was declined or cancelled.');
      this.finish(session, 'error', 'Adobe sign-in was declined or cancelled. You can retry.');
      return;
    }
    const expiresIn = Number(body.expiresIn);
    if (typeof body.token !== 'string' || !body.token || /\s/.test(body.token)
      || !Number.isFinite(expiresIn) || expiresIn <= 60 || expiresIn > 31 * 86400) {
      res.writeHead(400);
      res.end('Invalid token or expiry.');
      return;
    }
    const active = session;
    active.finishing = true;
    await this.cache(session, body.token, expiresIn);
    res.writeHead(200);
    res.end('Signed in.');
    this.finish(session, 'signed-in', 'Signed in with Adobe. DA actions still require your confirmation.');
  }

  async cache(session, token, expiresIn) {
    const storage = stateDirectory(this.directory);
    const directory = path.join(storage, '.hlx');
    await fs.mkdir(directory, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    });
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw Error('The credential directory must not be a symbolic link.');
    }
    const file = path.join(storage, session.tokenFile);
    for (const target of [file, path.join(storage, '.gitignore')]) {
      // eslint-disable-next-line no-await-in-loop
      const current = await fs.lstat(target).catch((error) => {
        if (error.code === 'ENOENT') {
          return null;
        }
        throw error;
      });
      if (current && (!current.isFile() || current.isSymbolicLink())) {
        throw Error('Credential and ignore files must be regular files.');
      }
    }
    await ensureGitIgnored(storage, DA_TOKEN_IGNORE_ENTRY);
    const temporary = `${file.slice(0, -5)}-${crypto.randomBytes(8).toString('hex')}.json`;
    try {
      await fs.writeFile(temporary, JSON.stringify({
        access_token: token, expires_at: Date.now() + expiresIn * 1000,
      }), { flag: 'wx', mode: 0o600 });
      if (this.session !== session) {
        throw Error('Sign-in was cancelled.');
      }
      // Do not yield between checking cancellation and committing the credential file.
      renameSync(temporary, file);
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
  }
}
