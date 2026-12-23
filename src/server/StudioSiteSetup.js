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
import fs from 'fs/promises';
import CloneCommand from '../content/clone.cmd.js';
import { getValidToken } from '../content/da-auth.js';
import { contentDirectory } from '../content/studio-workspace.js';
import { writeStarterContent } from '../create.cmd.js';
import StudioDaAuth from './StudioDaAuth.js';

const quiet = {
  info() {}, warn() {}, error() {}, debug() {},
};
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};

async function pullContent({
  directory, token, org, site,
}) {
  return new CloneCommand(quiet)
    .withDirectory(directory)
    .withToken(token)
    .withForce(true)
    .withAssumeYes(true)
    .withRootPath('/')
    .withOrg(org)
    .withSite(site)
    .run();
}

/**
 * Connects a new GitHub site to its DA content: signs in with Adobe for the site's workspace
 * and pulls a fresh copy of the content before Studio opens it.
 */
export default class StudioSiteSetup {
  constructor(sites, {
    Auth = StudioDaAuth,
    pull = pullContent,
    token = (directory) => getValidToken(quiet, process.env.AEM_DA_TOKEN, directory, {
      interactive: false,
    }),
  } = {}) {
    this.sites = sites;
    this.Auth = Auth;
    this.pullContent = pull;
    this.token = token;
    this.entries = new Map();
  }

  entry(directory) {
    if (!this.entries.has(directory)) {
      this.entries.set(directory, {
        auth: new this.Auth(directory), pulled: null, pulling: false,
      });
    }
    return this.entries.get(directory);
  }

  async snapshot(owner, repo) {
    const destination = `${owner.toLowerCase()}/${repo.toLowerCase()}`;
    const folder = this.sites.githubDirectory(owner, repo);
    const directory = await fs.realpath(folder).catch(() => null);
    if (!directory) {
      return {
        cloned: false,
        destination,
        authentication: { state: 'idle', authenticated: false, message: '' },
        pulling: false,
        pulled: null,
      };
    }
    const entry = this.entry(directory);
    return {
      cloned: true,
      destination,
      authentication: await entry.auth.snapshot(),
      pulling: entry.pulling,
      pulled: entry.pulled,
    };
  }

  async signIn(owner, repo, options) {
    const { directory } = await this.sites.prepareGitHub(owner, repo);
    const entry = this.entry(directory);
    if (entry.pulling) {
      fail(409, 'Wait for the content pull to finish.');
    }
    if (!(await entry.auth.snapshot()).authenticated) {
      await entry.auth.start(options);
    }
    return this.snapshot(owner, repo);
  }

  async cancel(owner, repo) {
    const directory = await fs.realpath(this.sites.githubDirectory(owner, repo)).catch(() => null);
    if (directory) {
      this.entry(directory).auth.cancel();
    }
    return this.snapshot(owner, repo);
  }

  /**
   * Replaces the site's local workspace content with a fresh copy from DA. Only used while
   * setting up a new site, before Studio has opened it.
   */
  async pull(owner, repo) {
    const { directory } = await this.sites.prepareGitHub(owner, repo);
    const entry = this.entry(directory);
    if (entry.pulling) {
      fail(409, 'Content is already being pulled.');
    }
    if (entry.auth.session) {
      fail(409, 'Finish or cancel Adobe sign-in first.');
    }
    if (await this.sites.running(directory)) {
      fail(409, 'This site is already open in Studio. Pull content from its Changes panel instead.');
    }
    let token;
    try {
      token = await this.token(directory);
    } catch {
      fail(401, 'Sign in with Adobe first.');
    }
    const org = owner.toLowerCase();
    const site = repo.toLowerCase();
    entry.pulling = true;
    try {
      let result;
      try {
        result = await this.pullContent({
          directory, token, org, site,
        });
      } catch (error) {
        const message = String(error.message);
        if (/Unauthorized|: 401/.test(message)) {
          fail(401, 'Your Adobe sign-in expired. Sign in with Adobe again.');
        }
        if (/: 403/.test(message)) {
          fail(403, `Your Adobe account cannot read da.live/#/${org}/${site}. Ask the site owner for access.`);
        }
        if (/: 404/.test(message)) {
          fail(404, `No DA content found at da.live/#/${org}/${site}. Finish the AEM setup page, then pull again.`);
        }
        fail(502, 'Could not pull content from DA. Check your network and try again.');
      }
      const starter = result.downloaded === 0;
      if (starter) {
        await writeStarterContent(directory, repo, contentDirectory(directory));
      }
      entry.pulled = {
        files: result.downloaded,
        errors: result.errors,
        starter,
        at: new Date().toISOString(),
      };
    } finally {
      entry.pulling = false;
    }
    return this.snapshot(owner, repo);
  }

  close() {
    for (const { auth } of this.entries.values()) {
      auth.cancel();
    }
  }
}
