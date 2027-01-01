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
import path from 'path';
import sinon from 'sinon';
import StudioSiteSetup from '../src/server/StudioSiteSetup.js';
import { createTestRoot } from './utils.js';

describe('Studio new-site content setup', () => {
  let root;
  let directory;
  let sites;
  let auths;
  let token;
  let pull;
  let setup;

  class FakeAuth {
    constructor(folder) {
      this.directory = folder;
      this.session = null;
      this.authenticated = false;
      auths.push(this);
    }

    async snapshot() {
      return {
        state: this.session ? 'waiting' : 'idle',
        authenticated: this.authenticated,
        loginUrl: this.session ? 'https://ims.example/authorize' : null,
      };
    }

    async start(options) {
      this.options = options;
      this.session = {};
    }

    cancel() {
      this.session = null;
    }
  }

  beforeEach(async () => {
    root = await createTestRoot();
    directory = path.join(root, 'projects', 'my-site');
    auths = [];
    sites = {
      githubDirectory: () => directory,
      prepareGitHub: sinon.stub().callsFake(async () => {
        await fs.mkdir(directory, { recursive: true });
        return { directory: await fs.realpath(directory) };
      }),
      running: sinon.stub().resolves(false),
    };
    token = sinon.stub().rejects(Error('missing'));
    pull = sinon.stub().resolves({ downloaded: 3, errors: 0 });
    setup = new StudioSiteSetup(sites, { Auth: FakeAuth, token, pull });
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('reports an uncloned site without starting sign-in', async () => {
    const snapshot = await setup.snapshot('Octo', 'my-site');
    assert.equal(snapshot.cloned, false);
    assert.equal(snapshot.destination, 'octo/my-site');
    assert.equal(snapshot.authentication.authenticated, false);
    assert.equal(auths.length, 0);
  });

  it('clones before Adobe sign-in, then pulls fresh DA content for the site', async () => {
    const waiting = await setup.signIn('Octo', 'my-site', { openBrowser: false, returnTo: 'http://localhost:3000/.aem/cli/studio' });
    sinon.assert.calledWith(sites.prepareGitHub, 'Octo', 'my-site');
    assert.equal(waiting.authentication.state, 'waiting');
    assert.equal(auths[0].options.openBrowser, false);
    await assert.rejects(setup.pull('Octo', 'my-site'), { status: 409 });

    auths[0].session = null;
    auths[0].authenticated = true;
    await assert.rejects(setup.pull('Octo', 'my-site'), { status: 401 });
    token.resolves('da-token');
    const pulled = await setup.pull('Octo', 'my-site');
    assert.deepEqual(pull.firstCall.args[0], {
      directory: await fs.realpath(directory), token: 'da-token', org: 'octo', site: 'my-site',
    });
    assert.equal(pulled.pulled.files, 3);
    assert.equal(pulled.pulled.starter, false);
  });

  it('adds starter pages when DA has no content and explains missing DA sites', async () => {
    token.resolves('da-token');
    pull.resolves({ downloaded: 0, errors: 0 });
    const { pulled } = await setup.pull('octo', 'my-site');
    assert.equal(pulled.starter, true);
    pull.rejects(Error('List failed for /: 404 Not Found'));
    await assert.rejects(setup.pull('octo', 'my-site'), { status: 404, message: /da\.live\/#\/octo\/my-site/ });
    sites.running.resolves(true);
    await assert.rejects(setup.pull('octo', 'my-site'), { status: 409 });
  });
});
