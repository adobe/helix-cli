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
import sinon from 'sinon';
import dotenv from 'dotenv';
import fs from 'fs/promises';
import { UnsecuredJWT } from 'jose';

import path from 'path';
import { clearHelixEnv, createTestRoot } from './utils.js';
import CLI from '../src/cli.js';
import UpCommand from '../src/up.cmd.js';
import { saveSiteTokenToFile } from '../src/config/config-utils.js';

describe('hlx up', () => {
  // mocked command instance
  let mockUp;
  let deleted;
  let cli;

  before(() => {
    sinon.stub(process, 'exit');
  });

  after(() => {
    process.exit.restore();
  });

  beforeEach(async () => {
    deleted = clearHelixEnv();
    mockUp = sinon.createStubInstance(UpCommand);
    mockUp.withDirectory.returnsThis();
    mockUp.withOpen.returnsThis();
    mockUp.withTLS.returnsThis();
    mockUp.withLiveReload.returnsThis();
    mockUp.withForwardBrowserLogs.returnsThis();
    mockUp.withHttpPort.returnsThis();
    mockUp.withBindAddr.returnsThis();
    mockUp.withUrl.returnsThis();
    mockUp.withPrintIndex.returnsThis();
    mockUp.withAllowInsecure.returnsThis();
    mockUp.withKill.returnsThis();
    mockUp.withCache.returnsThis();
    mockUp.withCookies.returnsThis();
    mockUp.withSiteToken.returnsThis();
    mockUp.withHtmlFolder.returnsThis();
    mockUp.withHtmlMount.returnsThis();
    mockUp.withPreferPlainHtml.returnsThis();
    mockUp.withStudio.returnsThis();
    mockUp.withStudioLauncherFallback.returnsThis();
    mockUp.withNew.returnsThis();
    mockUp.withImportContent.returnsThis();
    mockUp.withLocal.returnsThis();
    mockUp.run.returnsThis();
    cli = (await new CLI().initCommands())
      .withCommandExecutor('up', mockUp)
      .withCommandExecutor('studio', mockUp);
  });

  afterEach(() => {
    sinon.assert.notCalled(process.exit);
    clearHelixEnv();
    // restore env
    Object.keys(deleted).forEach((key) => {
      process.env[key] = deleted[key];
    });
  });

  it('hlx up runs w/o arguments', async () => {
    await cli.run(['up']);
    sinon.assert.calledWithExactly(mockUp.withHttpPort, undefined);
    sinon.assert.calledWith(mockUp.withOpen, '/');
    sinon.assert.calledOnce(mockUp.run);
    sinon.assert.calledWithExactly(mockUp.withStudio, false);
    sinon.assert.calledWithExactly(mockUp.withLocal, false);
  });

  it('enables the opt-in content Studio', async () => {
    await cli.run(['up', '--studio']);
    sinon.assert.calledWithExactly(mockUp.withStudio, true);
    sinon.assert.calledWithExactly(mockUp.withOpen, '/.aem/cli/studio?path=/');
  });

  it('opens Studio with a short command on an available port without stopping other servers', async () => {
    await cli.run(['studio']);
    sinon.assert.calledWithExactly(mockUp.withStudio, true);
    sinon.assert.calledWithExactly(mockUp.withStudioLauncherFallback, true);
    sinon.assert.calledWithExactly(mockUp.withOpen, '/.aem/cli/studio?path=/');
    sinon.assert.calledWithExactly(mockUp.withHttpPort, 0);
    sinon.assert.calledWithExactly(mockUp.withKill, false);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('creates a project with the short command and preserves explicit server options', async () => {
    await cli.run(['studio', '--new', 'my-site', '--port', '4321', '--no-open']);
    sinon.assert.calledWithExactly(mockUp.withNew, 'my-site');
    sinon.assert.calledWithExactly(mockUp.withStudio, true);
    sinon.assert.calledWithExactly(mockUp.withHttpPort, 4321);
    sinon.assert.calledWithExactly(mockUp.withOpen, false);
  });

  it('keeps the short command in Studio mode when the environment disables the up option', async () => {
    process.env.AEM_STUDIO = 'false';
    await cli.run(['studio']);
    sinon.assert.calledWithExactly(mockUp.withStudio, true);
    sinon.assert.calledWithExactly(mockUp.withOpen, '/.aem/cli/studio?path=/');
  });

  it('opens an explicit project folder and reads only that project token', async () => {
    const root = await createTestRoot();
    try {
      const mockToken = `hlxtst_${new UnsecuredJWT({ email: 'test@example.com' }).encode()}`;
      await saveSiteTokenToFile(mockToken, root);
      await cli.run(['studio', root, '--local']);
      sinon.assert.calledWithExactly(mockUp.withDirectory, root);
      sinon.assert.calledWithExactly(mockUp.withStudioLauncherFallback, false);
      sinon.assert.calledWithExactly(mockUp.withSiteToken, mockToken);
      sinon.assert.calledWithExactly(mockUp.withLocal, true);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('creates a project with the default folder when --new has no value', async () => {
    await cli.run(['up', '--studio', '--new']);
    sinon.assert.calledWithExactly(mockUp.withNew, '');
    sinon.assert.calledWithExactly(mockUp.withStudio, true);
    sinon.assert.calledWithExactly(mockUp.withOpen, '/.aem/cli/studio?path=/');
  });

  it('passes a custom project folder and server options through --new', async () => {
    await cli.run(['up', '--studio', '--new', 'my-site', '--port', '0']);
    sinon.assert.calledWithExactly(mockUp.withNew, 'my-site');
    sinon.assert.calledWithExactly(mockUp.withHttpPort, 0);
  });

  it('preserves explicit browser paths and --no-open with Studio', async () => {
    await cli.run(['up', '--studio', '--open', '/']);
    sinon.assert.calledWithExactly(mockUp.withOpen, '/');
    mockUp.withOpen.resetHistory();
    await cli.run(['up', '--studio', '--new', '--no-open']);
    sinon.assert.calledWithExactly(mockUp.withOpen, false);
  });

  it('enables local-only development', async () => {
    await cli.run(['up', '--local']);
    sinon.assert.calledWithExactly(mockUp.withLocal, true);
  });

  it('passes explicit missing-content import to Studio', async () => {
    await cli.run(['up', '--studio', '--import-content']);
    sinon.assert.calledWithExactly(mockUp.withImportContent, true);
  });

  it('hlx up can use env', async () => {
    dotenv.config({ path: path.resolve(__rootdir, 'test', 'fixtures', 'all.env') });
    await cli.run(['up']);
    sinon.assert.calledWith(mockUp.withOpen, false);
    sinon.assert.calledWith(mockUp.withLiveReload, false);
    sinon.assert.calledWith(mockUp.withHttpPort, 1234);
    sinon.assert.calledWith(mockUp.withBindAddr, '*');
    sinon.assert.calledWith(mockUp.withPrintIndex, true);
    sinon.assert.calledWith(mockUp.withSiteToken, 'secret-site-token');
    sinon.assert.calledOnce(mockUp.run);
  });

  it('hlx up reads token from .hlx-token', async () => {
    const root = await createTestRoot();
    const cwd = sinon.stub(process, 'cwd').returns(root);
    try {
      const mockToken = `hlxtst_${new UnsecuredJWT({ email: 'test@example.com' }).encode()}`;
      await saveSiteTokenToFile(mockToken);
      await cli.run(['up']);
      sinon.assert.calledWith(mockUp.withSiteToken, mockToken);
    } finally {
      cwd.restore();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('hlx up fails with non env extra argument', async () => {
    let failed = false;
    await cli
      .onFail(() => {
        failed = true;
      })
      .run(['up', '--wsk-auth']);
    sinon.assert.calledOnce(mockUp.run);
    sinon.assert.match(true, failed);
  });

  it('hlx up can disable open browser with --no-open option', async () => {
    await cli.run(['up', '--no-open']);
    sinon.assert.calledWith(mockUp.withOpen, false);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('hlx up can disable live-reload browser with --no-livereload option', async () => {
    await cli.run(['up', '--no-livereload']);
    sinon.assert.calledWith(mockUp.withLiveReload, false);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('hlx up can specify port number to run development server on', async () => {
    await cli.run(['up', '--port', '3210']);
    sinon.assert.calledWith(mockUp.withHttpPort, 3210);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('aem up preserves an explicitly requested port 3000', async () => {
    await cli.run(['up', '--port', '3000']);
    sinon.assert.calledWithExactly(mockUp.withHttpPort, 3000);
  });

  it('aem up preserves port 3000 from the environment', async () => {
    process.env.AEM_PORT = '3000';
    await cli.run(['up']);
    sinon.assert.calledWithExactly(mockUp.withHttpPort, 3000);
  });

  it('aem up preserves port 3000 from a .env file', async () => {
    const testRoot = await createTestRoot();
    try {
      const envPath = path.resolve(testRoot, '.env');
      await fs.writeFile(envPath, 'AEM_PORT=3000\n');
      dotenv.config({ path: envPath, quiet: true });
      await cli.run(['up']);
      sinon.assert.calledWithExactly(mockUp.withHttpPort, 3000);
    } finally {
      await fs.rm(testRoot, { recursive: true, force: true });
    }
  });

  it('aem up lets the command-line port override the environment', async () => {
    process.env.AEM_PORT = '3210';
    await cli.run(['up', '--port=3000']);
    sinon.assert.calledWithExactly(mockUp.withHttpPort, 3000);
  });

  it('aem up preserves port zero for an ephemeral port', async () => {
    await cli.run(['up', '--port', '0']);
    sinon.assert.calledWithExactly(mockUp.withHttpPort, 0);
  });

  it('hlx up can specify bind address to run development server on', async () => {
    await cli.run(['up', '--addr', '192.168.1.7']);
    sinon.assert.calledWith(mockUp.withBindAddr, '192.168.1.7');
    sinon.assert.calledOnce(mockUp.run);
  });

  it('hlx up can set pages url', async () => {
    await cli.run(['up', '--pages-url', 'https://foo--bar.aem.page']);
    sinon.assert.calledWith(mockUp.withUrl, 'https://foo--bar.aem.page');
    sinon.assert.calledOnce(mockUp.run);
  });

  it('hlx up can enable print index', async () => {
    await cli.run(['up', '--print-index']);
    sinon.assert.calledWith(mockUp.withPrintIndex, true);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('hlx up can enable allow insecure', async () => {
    await cli.run(['up', '--allow-insecure']);
    sinon.assert.calledWith(mockUp.withAllowInsecure, true);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('hlx up can enable cache', async () => {
    await cli.run(['up', '--alpha-cache', '.cache/']);
    sinon.assert.calledWith(mockUp.withCache, '.cache/');
    sinon.assert.calledOnce(mockUp.run);
  });

  it('hlx up can disable kill', async () => {
    await cli.run(['up', '--stop-other', 'false']);
    sinon.assert.calledWith(mockUp.withKill, false);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('aem up can set site token', async () => {
    await cli.run(['up', '--site-token', 'secret-site-token']);
    sinon.assert.calledWith(mockUp.withSiteToken, 'secret-site-token');
    sinon.assert.calledOnce(mockUp.run);
  });

  it('hlx up can enable forward browser logs', async () => {
    await cli.run(['up', '--forward-browser-logs']);
    sinon.assert.calledWith(mockUp.withForwardBrowserLogs, true);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('hlx up can use forwardBrowserLogs camelCase option', async () => {
    await cli.run(['up', '--forwardBrowserLogs']);
    sinon.assert.calledWith(mockUp.withForwardBrowserLogs, true);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('aem up can set HTML folder', async () => {
    await cli.run(['up', '--html-folder', 'drafts']);
    sinon.assert.calledWith(mockUp.withHtmlFolder, 'drafts');
    sinon.assert.calledOnce(mockUp.run);
  });

  it('aem up can use htmlFolder camelCase option', async () => {
    await cli.run(['up', '--htmlFolder', 'drafts']);
    sinon.assert.calledWith(mockUp.withHtmlFolder, 'drafts');
    sinon.assert.calledOnce(mockUp.run);
  });

  it('aem up can set --prefer-plain-html', async () => {
    await cli.run(['up', '--prefer-plain-html']);
    sinon.assert.calledWith(mockUp.withPreferPlainHtml, true);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('aem up can use preferPlainHtml camelCase option', async () => {
    await cli.run(['up', '--preferPlainHtml']);
    sinon.assert.calledWith(mockUp.withPreferPlainHtml, true);
    sinon.assert.calledOnce(mockUp.run);
  });

  it('aem up defaults --prefer-plain-html to false', async () => {
    await cli.run(['up']);
    sinon.assert.calledWith(mockUp.withPreferPlainHtml, false);
    sinon.assert.calledOnce(mockUp.run);
  });
});
