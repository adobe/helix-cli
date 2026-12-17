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

/* eslint-env mocha */
import assert from 'assert';
import shell from 'shelljs';
import path from 'path';
import fse from 'fs-extra';
import sinon from 'sinon';
import { clearHelixEnv, createTestRoot } from './utils.js';
import pkgJson from '../src/package.cjs';
import CLI from '../src/cli.js';

import { checkNodeVersion } from '../src/config/config-utils.js';

function runCLI(...args) {
  const cmd = ['node', path.resolve(__rootdir, 'index.js'), ...args].join(' ');
  return shell.exec(cmd);
}

/**
 * Imports src/cli.js in a child process running in `cwd` and reports the AEM_DA_ADMIN
 * variable as seen after the module loaded the project's .env file.
 */
function readDaAdminAfterCliLoad(cwd, env = {}) {
  const cliPath = path.resolve(__rootdir, 'src', 'cli.js').split(path.sep).join('/');
  const script = `import('file://${cliPath}').then(() => {`
    + ' process.stdout.write(String(process.env.AEM_DA_ADMIN)); });';
  return shell.exec(`node -e ${JSON.stringify(script)}`, {
    cwd,
    silent: true,
    env: { ...process.env, ...env },
  });
}

describe('hlx command line', () => {
  let cwd;
  let deleted;

  beforeEach(() => {
    cwd = process.cwd();
    deleted = clearHelixEnv();
  });

  afterEach(() => {
    clearHelixEnv();
    // restore env
    Object.keys(deleted).forEach((key) => {
      process.env[key] = deleted[key];
    });

    shell.cd(cwd);
  });

  it('hlx w/o arguments shows help and exits with != 0', () => {
    const cmd = runCLI();
    assert.notEqual(cmd.code, 0);
    assert.ok(/.*You need at least one command.*/.test(cmd.stderr));
  });

  it('hlx --version shows version', () => {
    const cmd = runCLI('--version');
    assert.equal(cmd.code, 0);
    assert.equal(cmd.stdout.trim(), pkgJson.version);
  });

  it('hlx with unknown command shows help and exists with != 0', () => {
    const cmd = runCLI('foo');
    assert.notEqual(cmd.code, 0);
    assert.ok(/.*Unknown command: foo*/.test(cmd.stderr.toString()));
  });

  it('hlx up with unknown argument shows help and exists with != 0', () => {
    const cmd = runCLI('up', '--foo=bar');
    assert.notEqual(cmd.code, 0);
    assert.ok(/.*Unknown argument: foo*/.test(cmd.stderr.toString()));
  });

  it('not-ignored .env should give warning', async () => {
    const testRoot = await createTestRoot();
    shell.cd(testRoot);
    await fse.writeFile(path.resolve(testRoot, '.env'), '# Helix Env\n', 'utf-8');
    shell.exec('git init');
    shell.exec('git checkout -b master');
    shell.exec('git add -A');
    shell.exec('git commit -m"initial"');
    const cmd = runCLI('--version');
    assert.equal(cmd.code, 0);
    assert.ok(cmd.stdout.trim().indexOf('This is typically not good because it might contain secrets') >= 0);
    shell.cd(cwd);
    await fse.remove(testRoot);
  }).timeout(10000);

  it('loads AEM_ variables from the project .env', async () => {
    const testRoot = await createTestRoot();
    await fse.writeFile(path.resolve(testRoot, '.env'), 'AEM_DA_ADMIN=https://env-file.example.com\n', 'utf-8');
    const cmd = readDaAdminAfterCliLoad(testRoot);
    assert.equal(cmd.code, 0);
    assert.equal(cmd.stdout.trim(), 'https://env-file.example.com');
    await fse.remove(testRoot);
  }).timeout(10000);

  it('lets the real environment win over the .env file', async () => {
    const testRoot = await createTestRoot();
    await fse.writeFile(path.resolve(testRoot, '.env'), 'AEM_DA_ADMIN=https://env-file.example.com\n', 'utf-8');
    const cmd = readDaAdminAfterCliLoad(testRoot, { AEM_DA_ADMIN: 'https://shell.example.com' });
    assert.equal(cmd.code, 0);
    assert.equal(cmd.stdout.trim(), 'https://shell.example.com');
    await fse.remove(testRoot);
  }).timeout(10000);

  it('un-supported node version should give warning', async () => {
    const testVersions = [
      '1.0.0', 0,
      '8.8.0', 0,
      '8.15.0', 0,
      '9.0.0', 0,
      '10.0.0', 0,
      '11.1.0', 0,
      '12.20.1', 0,
      '14.15.4', 0,
      '16.0.4', 0,
      '18.3.1', 1,
      '20.17.0', 1,
    ];
    for (let i = 0; i < testVersions.length; i += 2) {
      let out = '';
      const nodeVersion = testVersions[i];
      const supported = testVersions[i + 1];
      checkNodeVersion(nodeVersion, {
        write: (msg) => {
          out += msg;
        },
      });
      if (supported) {
        assert.equal(out, '');
      } else {
        assert.ok(out.indexOf('does not satisfy \nthe supported version range') >= 0);
      }
    }
  });

  it('can set log-level and log-file', async () => {
    const upCmd = {
      command: 'up',
      desc: 'Test Command.',
      handler: sinon.spy(),
    };
    const cli = new CLI();
    // eslint-disable-next-line no-underscore-dangle
    cli._commands = {
      up: upCmd,
    };
    await cli.run(['up', '--log-level', 'silly', '--log-file', 'foo.log']);
    sinon.assert.calledWith(upCmd.handler, sinon.match({
      $0: 'aem',
      _: ['up'],
      'log-file': ['foo.log'],
      'log-level': 'silly',
      logFile: ['foo.log'],
      logLevel: 'silly',
    }));
  });
});
