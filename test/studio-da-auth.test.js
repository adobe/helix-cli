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
import assert from 'assert';
import fs from 'fs/promises';
import http from 'http';
import path from 'path';
import esmock from 'esmock';
import sinon from 'sinon';
import { createTestRoot } from './utils.js';
import { initializeWorkspace, stateDirectory } from '../src/content/studio-workspace.js';

describe('Studio explicit Adobe sign-in', () => {
  let root;
  let auth;
  let callback;
  let authorization;
  let open;
  const keys = ['AEM_DA_TOKEN', 'AEM_DA_ADMIN', 'AEM_DA_IMS_ORIGIN', 'AEM_STUDIO_HOME'];
  let environment;

  beforeEach(async () => {
    environment = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    keys.forEach((key) => {
      delete process.env[key];
    });
    root = await createTestRoot();
    callback = null;
    open = sinon.stub().callsFake(async (url) => {
      assert.equal(callback.listening, true, 'listen before opening the browser');
      authorization = new URL(url);
    });
    const { default: StudioDaAuth } = await esmock('../src/server/StudioDaAuth.js', {
      open,
      http: {
        createServer(handler) {
          callback = http.createServer(handler);
          const listen = callback.listen.bind(callback);
          sinon.stub(callback, 'listen').callsFake((port, host, done) => {
            assert.equal(port, 9898);
            return listen(0, '127.0.0.1', done);
          });
          return callback;
        },
      },
    });
    auth = new StudioDaAuth(root);
  });

  afterEach(async () => {
    auth.cancel();
    if (callback) {
      callback.closeAllConnections();
      await new Promise((resolve) => {
        callback.close(resolve);
      });
      callback = null;
    }
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    sinon.restore();
    await fs.rm(root, { recursive: true, force: true });
  });

  function post(body, headers = {}, resource = '/token', method = 'POST') {
    return new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: callback.address().port,
        path: resource,
        method,
        headers: {
          Host: 'localhost:9898',
          Origin: 'http://localhost:9898',
          'Content-Type': 'application/json',
          ...headers,
        },
      }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => resolve({
          status: response.statusCode,
          text: async () => Buffer.concat(chunks).toString(),
        }));
      });
      request.on('error', reject);
      request.end(method === 'POST' ? JSON.stringify(body) : undefined);
    });
  }

  it('does not open a browser on status and keeps environment tokens headless', async () => {
    assert.equal((await auth.snapshot()).authenticated, false);
    assert.equal(open.called, false);
    process.env.AEM_DA_TOKEN = 'fixture-headless-token';
    const status = await auth.snapshot();
    assert.equal(status.authenticated, true);
    assert.equal(status.method, 'api-token');
    assert.doesNotMatch(JSON.stringify(status), /fixture-headless-token/);
    await assert.rejects(auth.start(), /Remove that override/);
    await assert.rejects(auth.signOut(), /Remove that override/);
    assert.equal(open.called, false);
  });

  it('validates callback state, host, origin and method before privately caching a token', async () => {
    await auth.start();
    const state = authorization.searchParams.get('state');
    const body = { state, token: 'fixture-browser-token', expiresIn: '3600' };
    assert.equal(authorization.searchParams.get('redirect_uri'), 'http://localhost:9898/callback');
    assert.equal(authorization.searchParams.get('prompt'), 'login');
    assert.equal((await post(body, { Origin: 'https://other.example' })).status, 403);
    assert.equal((await post(body, { Host: 'other.example:9898' })).status, 403);
    assert.equal((await post(body, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await post({ ...body, state: 'wrong' })).status, 400);
    assert.equal((await post({ ...body, state: 'é'.repeat(64) })).status, 400);
    assert.equal((await post(null)).status, 400);
    assert.equal((await post({}, {}, '/token?access_token=must-not-be-accepted', 'GET')).status, 404);
    await assert.rejects(fs.access(path.join(root, '.hlx/.da-token.json')));
    const html = await (await post({}, {}, '/callback', 'GET')).text();
    assert.match(html, /history.replaceState/);
    assert.match(html, /method: 'POST'/);
    assert.doesNotMatch(html, /fixture-browser-token|\/token\?/);
    const response = await post(body);
    assert.equal(response.status, 200);
    const file = path.join(root, '.hlx/.da-token.json');
    const stored = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(stored.access_token, body.token);
    assert.ok(stored.expires_at > Date.now());
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(file)).mode % 0o1000, 0o600);
    }
    assert.match(await fs.readFile(path.join(root, '.gitignore'), 'utf8'), /\.da-token/);
    const snapshot = await auth.snapshot();
    assert.equal(snapshot.state, 'signed-in');
    assert.equal(snapshot.authenticated, true);
    assert.equal(snapshot.method, 'cached');
    assert.doesNotMatch(JSON.stringify(snapshot), /fixture-browser-token/);
    assert.equal(callback.listening, false);
  });

  it('rejects duplicate attempts and releases its callback on cancellation', async () => {
    await auth.start();
    await assert.rejects(auth.start(), /already waiting/);
    auth.cancel();
    assert.equal(callback.listening, false);
    assert.equal((await auth.snapshot()).state, 'idle');
    await assert.rejects(fs.access(path.join(root, '.hlx/.da-token.json')));
  });

  it('signs out both workspace and project fallback credentials without touching other DA environments', async () => {
    process.env.AEM_STUDIO_HOME = path.join(root, 'studio-home');
    await initializeWorkspace(root);
    const storage = stateDirectory(root);
    const files = [storage, root].map((directory) => path.join(directory, '.hlx/.da-token.json'));
    for (const file of files) {
      // eslint-disable-next-line no-await-in-loop
      await fs.mkdir(path.dirname(file), { recursive: true });
      // eslint-disable-next-line no-await-in-loop
      await fs.writeFile(file, JSON.stringify({
        access_token: 'fixture-cached-token', expires_at: Date.now() + 3600000,
      }));
    }
    const other = path.join(storage, '.hlx/.da-token-stage.json');
    await fs.writeFile(other, 'keep another environment');
    assert.equal((await auth.snapshot()).authenticated, true);
    const status = await auth.signOut();
    assert.equal(status.authenticated, false);
    assert.equal(status.state, 'signed-out');
    assert.doesNotMatch(JSON.stringify(status), /fixture-cached-token/);
    for (const file of files) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(fs.access(file), { code: 'ENOENT' });
    }
    assert.equal(await fs.readFile(other, 'utf8'), 'keep another environment');
    assert.equal(open.called, false);
    await auth.start();
    assert.equal(authorization.searchParams.get('prompt'), 'login');
    assert.equal((await auth.snapshot()).state, 'waiting');
  });

  it('cancels a pending login on sign-out and refuses to remove credentials through symbolic links', async () => {
    await auth.start();
    await auth.signOut();
    assert.equal(callback.listening, false);
    assert.equal((await auth.snapshot()).authenticated, false);
    const elsewhere = path.join(root, 'elsewhere');
    await fs.mkdir(elsewhere);
    await fs.writeFile(path.join(elsewhere, '.da-token.json'), 'untouched');
    await fs.symlink(elsewhere, path.join(root, '.hlx'), 'dir');
    await assert.rejects(auth.signOut(), /symbolic links/);
    assert.equal(await fs.readFile(path.join(elsewhere, '.da-token.json'), 'utf8'), 'untouched');
  });

  it('handles Adobe cancellation without accepting or storing credentials', async () => {
    await auth.start();
    assert.equal((await post({
      state: authorization.searchParams.get('state'), error: 'access_denied',
    })).status, 400);
    assert.equal((await auth.snapshot()).state, 'error');
    assert.equal(callback.listening, false);
    await assert.rejects(fs.access(path.join(root, '.hlx/.da-token.json')));
  });

  it('rejects symbolic-link credential directories without writing outside the project', async () => {
    const elsewhere = path.join(root, 'elsewhere');
    await fs.mkdir(elsewhere);
    await fs.symlink(elsewhere, path.join(root, '.hlx'), 'dir');
    await auth.start();
    assert.equal((await post({
      state: authorization.searchParams.get('state'), token: 'fixture-token', expiresIn: 3600,
    })).status, 500);
    assert.deepEqual(await fs.readdir(elsewhere), []);
    assert.equal((await auth.snapshot()).state, 'error');
    assert.equal(callback.listening, false);
  });

  it('returns a manual sign-in link when the browser cannot be opened', async () => {
    open.rejects(Error('No browser available'));
    const snapshot = await auth.start();
    assert.equal(snapshot.state, 'waiting');
    assert.match(snapshot.loginUrl, /^https:\/\/ims-na1\.adobelogin\.com\//);
    assert.match(snapshot.message, /Open the Adobe sign-in link/);
  });

  it('rejects insecure non-local identity providers before opening a listener', async () => {
    process.env.AEM_DA_IMS_ORIGIN = 'http://not-local.example';
    await assert.rejects(auth.start(), /HTTPS Adobe IMS/);
    assert.equal(callback, null);
  });

  it('cancels a listener that is still starting without launching a browser', async () => {
    const pending = auth.start();
    auth.cancel();
    await assert.rejects(pending, /cancelled/);
    assert.equal(open.called, false);
    assert.equal((await auth.snapshot()).state, 'idle');
  });

  it('expires the sign-in wait and releases the callback', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await auth.start();
    clock.tick(5 * 60 * 1000);
    assert.equal(callback.listening, false);
    const snapshot = await auth.snapshot();
    assert.equal(snapshot.state, 'error');
    assert.match(snapshot.message, /timed out/);
  });

  it('lets Studio own the popup and returns only to the local Studio', async () => {
    await assert.rejects(auth.start({
      openBrowser: false, returnTo: 'https://other.example/.aem/cli/studio',
    }), /local Studio/);
    await auth.start({
      openBrowser: false, returnTo: 'http://127.0.0.1:54110/.aem/cli/studio?path=%2Fdrafts%2Fproof',
    });
    assert.equal(open.called, false);
    const snapshot = await auth.snapshot();
    assert.equal(snapshot.state, 'waiting');
    const html = await (await post({}, {}, '/callback', 'GET')).text();
    assert.match(html, /window\.close\(\)/);
    assert.match(html, /aem-studio-da-auth-complete/);
    assert.match(html, /location\.replace\(returnTo\)/);
    assert.doesNotMatch(html, /postMessage\(\{[^}]*token/);
  });
});
