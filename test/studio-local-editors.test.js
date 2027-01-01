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
import path from 'path';
import fs from 'fs/promises';
import http from 'http';
import express from 'express';
import sinon from 'sinon';
import { fileURLToPath } from 'url';
import StudioChanges from '../src/server/StudioChanges.js';
import ContentStudio from '../src/server/ContentStudio.js';
import localEditors from '../src/server/StudioLocalEditors.js';
import { createTestRoot } from './utils.js';

describe('Studio local editor links', () => {
  let root;
  let changes;
  let listener;

  beforeEach(async () => {
    root = await createTestRoot();
    changes = new StudioChanges({ directory: root });
    // Keep real change discovery and path guards without invoking any application.
    sinon.stub(changes, 'command').callsFake(async (directory, args) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
        return root;
      }
      if (args[0] === 'status') {
        return ' M app #1%.js\0 D deleted.js\0?? .env.local\0';
      }
      return '';
    });
    await fs.writeFile(path.join(root, 'app #1%.js'), 'export default 1;');
    await fs.writeFile(path.join(root, '.env.local'), 'private');
  });

  afterEach(async () => {
    if (listener) {
      await new Promise((resolve) => {
        listener.close(resolve);
      });
      listener = null;
    }
    sinon.restore();
    await fs.rm(root, { force: true, recursive: true });
  });

  it('encodes only the selected changed file in fixed local-app protocols', async () => {
    const result = await localEditors(changes, 'app #1%.js');
    assert.equal(result.path, 'app #1%.js');
    assert.deepEqual(result.editors.map(({ name }) => name), ['VS Code', 'Cursor', 'Zed']);
    const expected = path.join(await fs.realpath(root), 'app #1%.js');
    for (const [index, scheme] of ['vscode', 'cursor', 'zed'].entries()) {
      const url = new URL(result.editors[index].url);
      assert.equal(url.protocol, `${scheme}:`);
      assert.equal(url.hostname, 'file');
      assert.equal(fileURLToPath(new URL(`file://${url.pathname}`)), expected);
      assert.equal(url.hash, '');
      assert.equal(url.search, '');
    }
  });

  it('rejects credentials, content, traversal, missing selections and deleted files', async () => {
    for (const file of ['.env.local', 'content/index.html', '../app.js', '/app.js', 'missing.js', '']) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(localEditors(changes, file), { status: 404 });
    }
    await assert.rejects(localEditors(changes, undefined), { status: 400 });
    await assert.rejects(localEditors(changes, 'app\0.js'), { status: 400 });
    await assert.rejects(localEditors(changes, 'deleted.js'), { status: 409 });
    await fs.unlink(path.join(root, 'app #1%.js'));
    await assert.rejects(localEditors(changes, 'app #1%.js'), { status: 409 });
  });

  it('opens committed files awaiting push while retaining deletion and path guards', async () => {
    sinon.stub(changes, 'code').resolves({
      files: [],
      pendingFiles: [
        { path: 'app #1%.js', status: 'modified' },
        { path: 'deleted.js', status: 'deleted' },
      ],
    });
    assert.equal((await localEditors(changes, 'app #1%.js')).editors.length, 3);
    await assert.rejects(localEditors(changes, 'deleted.js'), { status: 409 });
    await assert.rejects(localEditors(changes, '../outside.js'), { status: 404 });
  });

  it('rejects symlink files and directories through comparison path guards', async () => {
    await fs.writeFile(path.join(root, 'outside.js'), 'private');
    await fs.symlink(path.join(root, 'outside.js'), path.join(root, 'linked.js'));
    changes.command.callsFake(async (directory, args) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
        return root;
      }
      return args[0] === 'status' ? '?? linked.js\0' : '';
    });
    await assert.rejects(localEditors(changes, 'linked.js'), { status: 409 });
    await fs.mkdir(path.join(root, 'actual'));
    await fs.writeFile(path.join(root, 'actual/app.js'), 'private');
    await fs.symlink(path.join(root, 'actual'), path.join(root, 'linked'));
    changes.command.callsFake(async (directory, args) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
        return root;
      }
      return args[0] === 'status' ? '?? linked/app.js\0' : '';
    });
    await assert.rejects(localEditors(changes, 'linked/app.js'), { status: 409 });
  });

  it('requires the Studio mutation token, JSON and a same-origin local request', async () => {
    const app = express();
    const server = { scheme: 'http', port: 0 };
    const studio = new ContentStudio({ directory: root }, server);
    studio.changes = changes;
    studio.setup(app);
    listener = http.createServer(app);
    await new Promise((resolve) => {
      listener.listen(0, '127.0.0.1', resolve);
    });
    server.port = listener.address().port;
    const base = `http://127.0.0.1:${server.port}/.aem/cli/studio`;
    const send = (headers) => fetch(`${base}/changes/editors`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ path: 'app #1%.js' }),
    });
    assert.equal((await send({ 'Content-Type': 'application/json' })).status, 401);
    const headers = { 'Content-Type': 'application/json', 'x-aem-studio-token': studio.token };
    assert.equal((await send({ ...headers, Origin: 'https://example.com' })).status, 403);
    assert.equal((await send({ ...headers, 'Content-Type': 'text/plain' })).status, 415);
    const response = await send(headers);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).editors.length, 3);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  });
});
