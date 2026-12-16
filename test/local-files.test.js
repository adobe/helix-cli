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
import fs from 'fs';
import path from 'path';
import sinon from 'sinon';
import esmock from 'esmock';
import { containedPath, readLocalFile, readLocalFileSync } from '../src/local-files.js';
import { createTestRoot } from './utils.js';

describe('Local file boundaries', () => {
  let root;
  let file;

  beforeEach(async () => {
    root = await createTestRoot();
    file = path.join(root, 'page.html');
    await fs.promises.writeFile(file, 'original');
  });

  afterEach(async () => {
    sinon.restore();
    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('rejects traversal, absolute escapes and sibling prefixes while allowing local paths', () => {
    const directory = root;
    for (const relative of ['..', '../outside', `${directory}-sibling/page.html`, path.resolve(directory, '../outside')]) {
      assert.throws(() => containedPath(directory, relative), { status: 403 });
    }
    assert.equal(containedPath(root, 'nested', '..', 'page.html'), file);
    assert.equal(containedPath(root, '..local'), path.join(root, '..local'));
  });

  it('bounds async and sync reads and rejects symbolic links and directories', async () => {
    const linked = path.join(root, 'linked.html');
    await fs.promises.symlink(file, linked);
    const cases = [[file, 2, 413], [linked, 100, 403], [root, 100, 403]];
    for (const [location, limit, status] of cases) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(readLocalFile(location, limit), { status });
      assert.throws(() => readLocalFileSync(location, limit), { status });
    }
    assert.equal((await readLocalFile(file, 8)).data.toString(), 'original');
    assert.equal(readLocalFileSync(file, 8).data.toString(), 'original');
  });

  it('rejects atomic replacement between lstat and async open, closing the descriptor', async () => {
    const originalOpen = fs.promises.open.bind(fs.promises);
    const replacement = path.join(root, 'replacement.html');
    await fs.promises.writeFile(replacement, 'replaced');
    let closed;
    sinon.stub(fs.promises, 'open').callsFake(async (...args) => {
      await fs.promises.rename(replacement, file);
      const handle = await originalOpen(...args);
      closed = sinon.spy(handle, 'close');
      return handle;
    });
    await assert.rejects(readLocalFile(file, 100), { status: 409 });
    assert.equal(closed.calledOnce, true);
  });

  it('reads on platforms without optional open flags while retaining link and inode checks', async () => {
    const portable = await esmock('../src/local-files.js', {
      fs: { constants: { ...fs.constants, O_NOFOLLOW: undefined, O_NONBLOCK: undefined } },
    });
    assert.equal((await portable.readLocalFile(file, 8)).data.toString(), 'original');
    assert.equal(portable.readLocalFileSync(file, 8).data.toString(), 'original');
    const linked = path.join(root, 'linked.html');
    await fs.promises.symlink(file, linked);
    await assert.rejects(portable.readLocalFile(linked), { status: 403 });
    assert.throws(() => portable.readLocalFileSync(linked), { status: 403 });
    const replacement = path.join(root, 'replacement.html');
    await fs.promises.writeFile(replacement, 'replaced');
    const originalOpen = fs.promises.open.bind(fs.promises);
    sinon.stub(fs.promises, 'open').callsFake(async (...args) => {
      await fs.promises.rename(replacement, file);
      return originalOpen(...args);
    });
    await assert.rejects(portable.readLocalFile(file), { status: 409 });
  });

  it('rejects atomic replacement between lstat and synchronous open', () => {
    const originalOpen = fs.openSync.bind(fs);
    const replacement = path.join(root, 'replacement.html');
    fs.writeFileSync(replacement, 'replaced');
    sinon.stub(fs, 'openSync').callsFake((...args) => {
      fs.renameSync(replacement, file);
      return originalOpen(...args);
    });
    const closed = sinon.spy(fs, 'closeSync');
    assert.throws(() => readLocalFileSync(file, 100), { status: 409 });
    assert.equal(closed.calledOnce, true);
  });

  it('rejects files that grow after descriptor stat without reading beyond the original bound', async () => {
    const originalOpen = fs.promises.open.bind(fs.promises);
    let read;
    sinon.stub(fs.promises, 'open').callsFake(async (...args) => {
      const handle = await originalOpen(...args);
      const originalRead = handle.read.bind(handle);
      read = sinon.stub(handle, 'read').callsFake(async (...parameters) => {
        fs.appendFileSync(file, 'added while reading');
        return originalRead(...parameters);
      });
      return handle;
    });
    await assert.rejects(readLocalFile(file, 8), { status: 409 });
    assert.equal(read.firstCall.args[0].length, 9);
  });
});
