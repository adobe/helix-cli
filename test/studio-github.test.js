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
import StudioGitHub, { previewOrigin } from '../src/server/StudioGitHub.js';
import { createTestRoot } from './utils.js';

const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

describe('Studio GitHub site setup', () => {
  let root;
  let calls;
  let routes;
  let github;
  let gitCalls;
  let saved;

  const fetch = async (url, options = {}) => {
    calls.push({ url, ...options });
    const handler = routes[`${options.method || 'GET'} ${url}`];
    if (!handler) {
      return json(404, { message: 'Not Found' });
    }
    return typeof handler === 'function' ? handler(options) : handler;
  };

  const settle = async (done) => {
    const deadline = Date.now() + 2000;
    // eslint-disable-next-line no-await-in-loop
    while (!await done()) {
      if (Date.now() > deadline) {
        throw Error('GitHub sign-in did not finish.');
      }
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
    }
  };

  beforeEach(async () => {
    root = await createTestRoot();
    saved = process.env.AEM_GITHUB_TOKEN;
    delete process.env.AEM_GITHUB_TOKEN;
    calls = [];
    gitCalls = [];
    routes = {
      'GET https://api.github.com/user': json(200, { login: 'octo', name: 'Octo Cat', avatar_url: 'https://avatars.example/octo' }),
    };
    github = new StudioGitHub({
      directory: root,
      fetch,
      clientId: 'client-id',
      wait: async () => {},
      git: async (args, env) => {
        gitCalls.push({ args, env });
        await fs.mkdir(args.at(-1), { recursive: true });
      },
    });
  });

  afterEach(async () => {
    github.cancel();
    if (saved === undefined) {
      delete process.env.AEM_GITHUB_TOKEN;
    } else {
      process.env.AEM_GITHUB_TOKEN = saved;
    }
    await fs.rm(root, { recursive: true, force: true });
  });

  it('signs in with the device flow and stores the token privately without exposing it', async () => {
    let polls = 0;
    routes['POST https://github.com/login/device/code'] = json(200, {
      device_code: 'device', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900,
    });
    routes['POST https://github.com/login/oauth/access_token'] = () => {
      polls += 1;
      return json(200, polls < 2 ? { error: 'authorization_pending' } : { access_token: 'gho_secret' });
    };
    assert.equal((await github.snapshot()).state, 'signed-out');
    const pending = await github.login();
    assert.equal(pending.state, 'pending');
    assert.equal(pending.userCode, 'ABCD-1234');
    assert.equal(JSON.parse(calls[0].body).client_id, 'client-id');
    await settle(async () => !github.device);
    const signedIn = await github.snapshot();
    assert.deepEqual(signedIn.user, { login: 'octo', name: 'Octo Cat', avatarUrl: 'https://avatars.example/octo' });
    assert.ok(!JSON.stringify(signedIn).includes('gho_secret'));
    const file = path.join(root, 'github.json');
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(file)).mode.toString(8).slice(-3), '600');
    }
    assert.equal(calls.at(-1).headers.Authorization, 'Bearer gho_secret');
    await github.logout();
    assert.equal((await github.snapshot()).state, 'signed-out');
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  });

  it('reports a denied sign-in', async () => {
    routes['POST https://github.com/login/device/code'] = json(200, { device_code: 'device', user_code: 'X', interval: 5 });
    routes['POST https://github.com/login/oauth/access_token'] = json(200, { error: 'access_denied' });
    await github.login();
    await settle(async () => !github.device);
    const snapshot = await github.snapshot();
    assert.equal(snapshot.state, 'signed-out');
    assert.match(snapshot.message, /cancelled/);
  });

  it('creates a repository from the AEM boilerplate and reports Code Sync progress', async () => {
    process.env.AEM_GITHUB_TOKEN = 'token';
    const repository = {
      name: 'my-site', full_name: 'octo/my-site', html_url: 'https://github.com/octo/my-site', private: false, owner: { login: 'octo' }, default_branch: 'main',
    };
    routes['POST https://api.github.com/repos/adobe/aem-boilerplate/generate'] = (options) => {
      assert.deepEqual(JSON.parse(options.body), {
        owner: 'octo', name: 'my-site', description: 'Edge Delivery Services site created with AEM Studio', private: false, include_all_branches: false,
      });
      return json(201, repository);
    };
    routes['GET https://api.github.com/repos/octo/my-site'] = json(200, repository);
    routes['GET https://api.github.com/repos/octo/my-site/branches/main'] = json(200, {});
    await assert.rejects(github.createRepository({ name: 'My_Site' }), { status: 400 });
    const created = await github.createRepository({ name: 'my-site' });
    assert.equal(created.previewUrl, 'https://main--my-site--octo.aem.page/');
    assert.equal(created.codeSyncUrl, 'https://github.com/apps/aem-code-sync/installations/new');

    let status = await github.status('octo', 'my-site');
    assert.deepEqual([status.ready, status.codeSync, status.content], [true, false, false]);
    routes['HEAD https://main--my-site--octo.aem.page/scripts/aem.js'] = json(200, '');
    status = await github.status('octo', 'my-site');
    assert.deepEqual([status.codeSync, status.content], [true, false]);

    routes['POST https://api.github.com/repos/adobe/aem-boilerplate/generate'] = json(422, { message: 'Name already exists' });
    await assert.rejects(github.createRepository({ name: 'my-site' }), { status: 409 });
  });

  it('clones with a transient auth header that is not part of the command line', async () => {
    process.env.AEM_GITHUB_TOKEN = 'token';
    routes['GET https://api.github.com/repos/octo/my-site/branches/main'] = json(200, {});
    const target = path.join(root, 'my-site');
    await github.clone('octo', 'my-site', target);
    assert.deepEqual(gitCalls[0].args, ['clone', '--quiet', '--', 'https://github.com/octo/my-site.git', target]);
    assert.ok(!gitCalls[0].args.join(' ').includes('token'));
    assert.equal(gitCalls[0].env.GIT_CONFIG_VALUE_0, `Authorization: Basic ${Buffer.from('x-access-token:token').toString('base64')}`);
  });

  it('uses the currently selected Studio account for Git without persisting or falling back to another credential', async () => {
    const remote = 'https://github.com/team/my-site.git';
    await github.store('first-account');
    const first = await github.gitEnvironment(remote);
    await github.store('second-account');
    const second = await github.gitEnvironment(remote);
    const config = (env) => Object.keys(env).filter((key) => key.startsWith('GIT_CONFIG_KEY_'))
      .map((key) => [env[key], env[key.replace('_KEY_', '_VALUE_')]]);
    assert.ok(config(first).some(([key, value]) => key.endsWith('.extraheader')
      && value === `Authorization: Basic ${Buffer.from('x-access-token:first-account').toString('base64')}`));
    assert.ok(config(second).some(([key, value]) => key.endsWith('.extraheader')
      && value === `Authorization: Basic ${Buffer.from('x-access-token:second-account').toString('base64')}`));
    assert.ok(config(second).some(([key, value]) => key === 'credential.helper' && value === ''));
    assert.deepEqual(await github.gitEnvironment('https://other.example/team/my-site.git'), {});
    assert.deepEqual(await github.gitEnvironment('https://github.com.other.example/team/my-site.git'), {});
    assert.deepEqual(await github.gitEnvironment('/local/remote.git'), {});
    for (const prefix of ['git@github.com:', 'ssh://git@github.com/']) {
      // eslint-disable-next-line no-await-in-loop
      const env = await github.gitEnvironment(`${prefix}team/my-site.git`);
      assert.ok(config(env).some(([key, value]) => key === 'url.https://github.com/.insteadOf' && value === prefix));
    }
    await github.logout();
    assert.deepEqual(await github.gitEnvironment(remote), {});
    assert.deepEqual(gitCalls, []);
  });

  it('builds EDS preview origins in lowercase', () => {
    assert.equal(previewOrigin('OctoOrg', 'site'), 'https://main--site--octoorg.aem.page/');
  });
});
