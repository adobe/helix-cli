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
import esmock from 'esmock';
import sinon from 'sinon';
import CLI from '../src/cli.js';
import CreateCommand from '../src/create.cmd.js';
import { clearHelixEnv, createTestRoot } from './utils.js';

describe('aem create', () => {
  let root;
  let calls;
  let MockedCreate;
  let deleted;

  beforeEach(async () => {
    root = await createTestRoot();
    calls = [];
    deleted = clearHelixEnv();
    MockedCreate = await esmock('../src/create.cmd.js', {
      child_process: {
        execFile(command, args, callback) {
          calls.push([command, ...args]);
          (async () => {
            if (args[0] === 'clone') {
              const template = args.at(-1);
              await fs.mkdir(path.join(template, '.git'), { recursive: true });
              await fs.mkdir(path.join(template, 'blocks/cards'), { recursive: true });
              await fs.writeFile(path.join(template, 'blocks/cards/cards.js'), 'export default function decorate() {}');
              await fs.writeFile(path.join(template, 'package.json'), JSON.stringify({
                name: 'boilerplate', scripts: { lint: 'eslint .' }, devDependencies: { eslint: '1.0.0' },
              }));
              await Promise.all(['README.md', '.gitignore', '.hlxignore', 'LICENSE', 'package-lock.json'].map((file) => fs.writeFile(path.join(template, file), 'template')));
            } else if (args[0] === 'init') {
              await fs.mkdir(path.join(args.at(-1), '.git'));
            }
          })().then(() => callback(null, '', ''), callback);
        },
      },
    });
  });

  afterEach(async () => {
    clearHelixEnv();
    Object.assign(process.env, deleted);
    await fs.rm(root, { recursive: true, force: true });
    sinon.restore();
  });

  it('creates a fresh Git project, starter content and working Studio scripts', async () => {
    const command = new MockedCreate({ info() {} }).withDirectory(root).withTarget('my-site');
    const target = await command.run();
    const manifest = JSON.parse(await fs.readFile(path.join(target, 'package.json'), 'utf8'));
    assert.equal(manifest.name, 'my-site');
    assert.equal(manifest.scripts.lint, 'eslint .');
    assert.equal(manifest.scripts.studio, 'aem up --studio');
    assert.equal(manifest.scripts.dev, 'aem up --local');
    assert.match(manifest.devDependencies['@adobe/aem-cli'], /^file:/);
    assert.equal(await fs.readFile(path.join(target, 'LICENSE'), 'utf8'), 'template');
    assert.match(await fs.readFile(path.join(target, 'content/index.html'), 'utf8'), /<h1>my-site<\/h1>/);
    assert.match(await fs.readFile(path.join(target, 'content/nav.html'), 'utf8'), /href="\/about"/);
    assert.ok((await fs.stat(path.join(target, '.git'))).isDirectory());
    await assert.rejects(fs.stat(path.join(target, 'package-lock.json')), { code: 'ENOENT' });
    assert.deepEqual((await fs.readdir(root)).sort(), ['my-site']);
    assert.equal(calls.some((call) => call.includes('commit') || call.includes('push')), false);
  });

  it('never replaces an existing directory or its files', async () => {
    await fs.mkdir(path.join(root, 'existing'));
    await fs.writeFile(path.join(root, 'existing/keep.txt'), 'Keep me');
    await assert.rejects(new MockedCreate({ info() {} }).withDirectory(root).withTarget('existing').run(), /already exists/);
    assert.equal(await fs.readFile(path.join(root, 'existing/keep.txt'), 'utf8'), 'Keep me');
    assert.equal(calls.length, 0);
  });

  it('leaves content absent when Studio will import an existing EDS source', async () => {
    const target = await new MockedCreate({ info() {} })
      .withDirectory(root).withTarget('imported-site').withStarterContent(false)
      .run();
    await assert.rejects(fs.stat(path.join(target, 'content')), { code: 'ENOENT' });
    assert.ok((await fs.stat(path.join(target, '.git'))).isDirectory());
    assert.equal(await fs.readFile(path.join(target, 'LICENSE'), 'utf8'), 'template');
  });

  it('cleans staging after a download failure without creating the destination', async () => {
    const BrokenCreate = await esmock('../src/create.cmd.js', {
      child_process: { execFile: (command, args, callback) => callback(new Error('offline')) },
    });
    await assert.rejects(new BrokenCreate({ info() {} }).withDirectory(root).withTarget('new-site').run(), /offline/);
    assert.deepEqual(await fs.readdir(root), []);
  });

  it('passes the positional directory to the command executor', async () => {
    const executor = sinon.createStubInstance(CreateCommand);
    executor.withTarget.returnsThis();
    executor.run.resolves();
    const cli = (await new CLI().initCommands()).withCommandExecutor('create', executor);
    await cli.run(['create', 'my-site']);
    sinon.assert.calledWithExactly(executor.withTarget, 'my-site');
    sinon.assert.calledOnce(executor.run);
  });
});
