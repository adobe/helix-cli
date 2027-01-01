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
import fs from 'fs/promises';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { studioHome } from '../content/studio-workspace.js';

const exec = promisify(execFile);
// GitHub CLI's public OAuth app, which supports the device flow. Register an Adobe-owned
// OAuth app and set AEM_GITHUB_CLIENT_ID to replace it.
const DEFAULT_CLIENT_ID = '178c6fc778ccc68e1d6a';
const SCOPE = 'repo';
const TEMPLATE = 'adobe/aem-boilerplate';
export const CODE_SYNC_URL = 'https://github.com/apps/aem-code-sync/installations/new';
const API = 'https://api.github.com';
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
// EDS uses main--<repo>--<owner> as a hostname label, so keep repository names DNS friendly.
const REPOSITORY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};

export function previewOrigin(owner, repo) {
  return `https://main--${repo.toLowerCase()}--${owner.toLowerCase()}.aem.page/`;
}

export function validateRepository(owner, repo) {
  if (typeof owner !== 'string' || !OWNER.test(owner)) {
    fail(400, 'Use a valid GitHub account or organization name.');
  }
  if (typeof repo !== 'string' || !REPOSITORY.test(repo) || repo.length > 50
    || `main--${repo}--${owner}`.length > 63) {
    fail(400, 'Name the site with lowercase letters, numbers and single hyphens (up to 50 characters).');
  }
}

export default class StudioGitHub {
  constructor({
    directory = studioHome(),
    fetch: fetchImpl = globalThis.fetch,
    clientId = process.env.AEM_GITHUB_CLIENT_ID || DEFAULT_CLIENT_ID,
    git = (args, env = {}) => exec('git', args, {
      env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' },
    }),
    wait = (ms) => new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
  } = {}) {
    this.file = path.join(directory, 'github.json');
    this.fetch = fetchImpl;
    this.clientId = clientId;
    this.git = git;
    this.wait = wait;
    this.device = null;
    this.user = null;
    this.message = '';
  }

  async token() {
    if (process.env.AEM_GITHUB_TOKEN) {
      return process.env.AEM_GITHUB_TOKEN;
    }
    try {
      const stat = await fs.lstat(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192) {
        return null;
      }
      return JSON.parse(await fs.readFile(this.file, 'utf8')).token || null;
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) {
        return null;
      }
      throw error;
    }
  }

  async store(token) {
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      await fs.writeFile(temporary, `${JSON.stringify({ token, created: new Date().toISOString() })}\n`, { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, this.file);
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
  }

  async api(pathname, { method = 'GET', body, token } = {}) {
    const auth = token || await this.token();
    if (!auth) {
      fail(401, 'Sign in with GitHub first.');
    }
    const response = await this.fetch(`${API}${pathname}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${auth}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'aem-studio',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    }).catch(() => fail(502, 'Cannot reach GitHub. Check your network connection and try again.'));
    const data = await response.json().catch(() => ({}));
    return { status: response.status, ok: response.ok, data };
  }

  async snapshot() {
    if (this.device) {
      if (Date.now() > this.device.expiresAt) {
        this.device = null;
        this.message = 'The GitHub sign-in code expired. Start again.';
      } else {
        return {
          state: 'pending',
          userCode: this.device.userCode,
          verificationUri: this.device.verificationUri,
          expiresAt: new Date(this.device.expiresAt).toISOString(),
          message: this.message,
        };
      }
    }
    if (!this.user && await this.token()) {
      const { ok, status, data } = await this.api('/user').catch(() => ({ ok: false }));
      if (ok) {
        this.user = {
          login: data.login, name: data.name || null, avatarUrl: data.avatar_url || null,
        };
      } else if (status === 401 && !process.env.AEM_GITHUB_TOKEN) {
        await fs.unlink(this.file).catch(() => {});
        this.message = 'Your GitHub sign-in expired. Sign in again.';
      }
    }
    return this.user
      ? { state: 'signed-in', user: this.user, message: '' }
      : { state: 'signed-out', message: this.message };
  }

  async login() {
    if (this.device && Date.now() < this.device.expiresAt) {
      return this.snapshot();
    }
    this.user = null;
    this.message = '';
    const response = await this.fetch('https://github.com/login/device/code', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: this.clientId, scope: SCOPE }),
      signal: AbortSignal.timeout(20000),
    }).catch(() => fail(502, 'Cannot reach GitHub. Check your network connection and try again.'));
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.device_code) {
      fail(502, `GitHub did not start the sign-in${data.error_description ? `: ${data.error_description}` : '.'}`);
    }
    const device = {
      code: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri || 'https://github.com/login/device',
      interval: Math.max(5, Number(data.interval) || 5) * 1000,
      expiresAt: Date.now() + (Number(data.expires_in) || 900) * 1000,
    };
    this.device = device;
    this.poll(device).catch((error) => {
      if (this.device === device) {
        this.device = null;
        this.message = error.message;
      }
    });
    return this.snapshot();
  }

  async poll(device) {
    let { interval } = device;
    while (this.device === device && Date.now() < device.expiresAt) {
      // eslint-disable-next-line no-await-in-loop
      await this.wait(interval);
      if (this.device !== device) {
        return;
      }
      // eslint-disable-next-line no-await-in-loop
      const response = await this.fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: this.clientId,
          device_code: device.code,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }),
        signal: AbortSignal.timeout(20000),
      }).catch(() => null);
      // eslint-disable-next-line no-await-in-loop
      const data = response ? await response.json().catch(() => ({})) : {};
      if (data.access_token) {
        if (this.device !== device) {
          return;
        }
        // eslint-disable-next-line no-await-in-loop
        await this.store(data.access_token);
        this.device = null;
        this.user = null;
        return;
      }
      if (data.error === 'slow_down') {
        interval = Math.max(interval + 5000, (Number(data.interval) || 0) * 1000);
      } else if (data.error === 'access_denied') {
        fail(403, 'GitHub sign-in was cancelled.');
      } else if (data.error === 'expired_token') {
        fail(408, 'The GitHub sign-in code expired. Start again.');
      } else if (data.error && data.error !== 'authorization_pending') {
        fail(502, data.error_description || 'GitHub sign-in failed.');
      }
    }
  }

  cancel() {
    this.device = null;
    this.message = '';
  }

  async logout() {
    this.cancel();
    this.user = null;
    await fs.unlink(this.file).catch((error) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    });
    return this.snapshot();
  }

  async createRepository(body) {
    const { user } = await this.snapshot();
    if (!user) {
      fail(401, 'Sign in with GitHub first.');
    }
    const owner = typeof body?.owner === 'string' && body.owner.trim() ? body.owner.trim() : user.login;
    const repo = typeof body?.name === 'string' ? body.name.trim() : '';
    validateRepository(owner, repo);
    if (body?.private !== undefined && typeof body.private !== 'boolean') {
      fail(400, 'Choose public or private.');
    }
    const { ok, status, data } = await this.api(`/repos/${TEMPLATE}/generate`, {
      method: 'POST',
      body: {
        owner,
        name: repo,
        description: 'Edge Delivery Services site created with AEM Studio',
        private: body?.private === true,
        include_all_branches: false,
      },
    });
    if (!ok) {
      if (status === 422) {
        fail(409, `${owner}/${repo} already exists or cannot be created there. Choose another name.`);
      }
      if (status === 403 || status === 404) {
        fail(403, `GitHub did not allow creating a repository in ${owner}. Check that you can create repositories there.`);
      }
      fail(502, `GitHub could not create the repository${data.message ? `: ${data.message}` : '.'}`);
    }
    return this.describe(data);
  }

  // eslint-disable-next-line class-methods-use-this
  describe(data) {
    const owner = data.owner.login;
    const repo = data.name;
    return {
      owner,
      repo,
      fullName: data.full_name,
      htmlUrl: data.html_url,
      private: !!data.private,
      previewUrl: previewOrigin(owner, repo),
      codeSyncUrl: CODE_SYNC_URL,
    };
  }

  async probe(url) {
    try {
      const response = await this.fetch(url, {
        method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8000),
      });
      return response.status === 200;
    } catch {
      return false;
    }
  }

  /**
   * Reports setup progress for a new site. Code Sync is confirmed once the EDS code bus
   * serves the boilerplate's scripts/aem.js; content is confirmed once the home page renders.
   */
  async status(owner, repo) {
    validateRepository(owner, repo);
    const { ok, status, data } = await this.api(`/repos/${owner}/${repo}`);
    if (!ok) {
      fail(status === 404 ? 404 : 502, status === 404
        ? `${owner}/${repo} was not found on GitHub.` : 'GitHub did not return the repository.');
    }
    const branch = await this.api(`/repos/${owner}/${repo}/branches/${encodeURIComponent(data.default_branch || 'main')}`);
    const preview = previewOrigin(owner, repo);
    const [codeSync, content] = await Promise.all([
      this.probe(`${preview}scripts/aem.js`),
      this.probe(preview),
    ]);
    return {
      ...this.describe(data),
      ready: branch.ok,
      codeSync,
      content,
    };
  }

  // The token is passed through git's environment config, so it is never written to
  // .git/config or exposed in process arguments.
  async gitEnvironment(remote) {
    const ssh = /^(git@github\.com:|ssh:\/\/git@github\.com\/)[\w.-]+\/[\w.-]+$/i.exec(remote);
    if (!ssh && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/i.test(remote)) {
      return {};
    }
    const token = await this.token();
    if (!token) {
      return {};
    }
    const config = [
      ['credential.helper', ''],
      ['http.https://github.com/.extraheader', ''],
      ['http.https://github.com/.extraheader', `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`],
    ];
    if (ssh) {
      config.push(['url.https://github.com/.insteadOf', ssh[1]]);
    }
    const offset = Number(process.env.GIT_CONFIG_COUNT || 0);
    const env = { GIT_CONFIG_COUNT: String(offset + config.length) };
    config.forEach(([key, value], index) => {
      env[`GIT_CONFIG_KEY_${offset + index}`] = key;
      env[`GIT_CONFIG_VALUE_${offset + index}`] = value;
    });
    return env;
  }

  async clone(owner, repo, target) {
    validateRepository(owner, repo);
    const token = await this.token();
    if (!token) {
      fail(401, 'Sign in with GitHub first.');
    }
    for (let attempt = 0; ; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { ok } = await this.api(`/repos/${owner}/${repo}/branches/main`, { token });
      if (ok) {
        break;
      }
      if (attempt >= 14) {
        fail(504, 'GitHub is still preparing the new repository. Try again in a minute.');
      }
      // eslint-disable-next-line no-await-in-loop
      await this.wait(2000);
    }
    const header = Buffer.from(`x-access-token:${token}`).toString('base64');
    try {
      await this.git(['clone', '--quiet', '--', `https://github.com/${owner}/${repo}.git`, target], {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
        GIT_CONFIG_VALUE_0: `Authorization: Basic ${header}`,
      });
    } catch {
      await fs.rm(target, { recursive: true, force: true }).catch(() => {});
      fail(502, `Could not clone ${owner}/${repo}. Check your network and GitHub access, then try again.`);
    }
  }
}
