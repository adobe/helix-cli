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
import path from 'path';
import { contentDirectory } from '../content/studio-workspace.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');

export default class StudioEds {
  constructor(project, changes) {
    this.project = project;
    this.changes = changes;
  }

  configuration() {
    let source;
    try {
      source = new URL(this.project.proxyUrl);
      if (source.protocol !== 'https:' || source.username || source.password || source.port
        || source.hostname.split('.').length !== 3
        || !/\.(?:aem|hlx)\.(?:page|live)$/.test(source.hostname)) {
        throw new Error();
      }
      const parts = source.hostname.split('.')[0].split('--');
      const org = parts.pop();
      const site = parts.pop();
      const ref = parts.join('--');
      if (![org, site, ref].every((value) => typeof value === 'string'
        && /^[a-z0-9][a-z0-9-]*$/.test(value))) {
        throw new Error();
      }
      const family = source.hostname.includes('.hlx.') ? 'hlx' : 'aem';
      return {
        available: true,
        org,
        site,
        ref,
        previewOrigin: `https://${ref}--${site}--${org}.${family}.page`,
        liveOrigin: `https://${ref}--${site}--${org}.${family}.live`,
      };
    } catch {
      return {
        available: false,
        ...(source?.protocol === 'https:' && !source.username && !source.password && !source.port
          ? { liveOrigin: source.origin } : {}),
        reason: 'Start Studio with the canonical EDS URL (--url https://main--site--org.aem.page). Custom domains and Git/DA names are not used to guess a publishing destination.',
      };
    }
  }

  async pageState(pagePath, revision) {
    const entry = (await this.changes.pages.files()).find((page) => page.path === pagePath);
    if (!entry) {
      throw fail(404, 'Open an existing local page before using EDS delivery.');
    }
    const directory = contentDirectory(this.project.directory);
    const file = path.relative(directory, entry.file).split(path.sep).join('/');
    const current = await this.changes.local(directory, file);
    if (current === null || (revision !== undefined && digest(current) !== revision)) {
      throw fail(409, 'The saved page changed. Reload and review it before using EDS delivery.');
    }
    const content = await this.changes.content();
    const state = {
      file,
      revision: digest(current),
      connected: !!content.destination && !content.canConnect,
      daUrl: /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(content.destination || '')
        ? `https://da.live/#/${content.destination}` : null,
      synced: false,
    };
    if (!state.connected) {
      return { ...state, reason: 'Connect DA in Changes, then push this page. Saving locally does not upload content.' };
    }
    const connection = content.mode === 'http' ? await this.changes.httpConfig() : null;
    if (content.files.some((change) => change.path === file)
      || (content.mode === 'http' && connection?.synced?.[file] !== state.revision)) {
      return { ...state, reason: 'Push the saved changes for this page to DA before previewing or publishing it.' };
    }
    return { ...state, synced: true, reason: '' };
  }

  async status(pagePath) {
    const configuration = this.configuration();
    try {
      const state = await this.pageState(pagePath);
      return {
        ...configuration,
        ...state,
        ready: configuration.available && state.synced && !this.changes.publishing,
        reason: this.changes.publishing
          ? 'Wait for the current upload or publishing operation to finish.'
          : state.reason || configuration.reason || '',
      };
    } catch (error) {
      return { ...configuration, ready: false, reason: error.message };
    }
  }

  // eslint-disable-next-line class-methods-use-this
  async request(target, operation, pagePath, token) {
    const encoded = [target.org, target.site, target.ref, ...pagePath.slice(1).split('/')]
      .map(encodeURIComponent).join('/');
    let response;
    try {
      response = await fetch(`https://admin.hlx.page/${operation}/${encoded}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw fail(502, 'EDS did not confirm the operation. Check the remote page before retrying; its state may have changed.');
    }
    if ([401, 403].includes(response.status)) {
      throw fail(response.status, response.status === 401
        ? 'EDS rejected the Adobe credentials. Sign in with Adobe again in Changes.'
        : `Your Adobe account does not have EDS ${operation === 'live' ? 'publish' : 'preview'} permission for ${target.org}/${target.site}. DA upload access alone does not grant EDS access.`);
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.[operation]
      || result[operation].status < 200 || result[operation].status >= 300
      || !Number.isInteger(result[operation].status)) {
      throw fail(502, `EDS ${operation === 'live' ? 'publish' : 'preview'} failed (HTTP ${response.status}). Verify that this page exists in DA and the site's content connection is correct.`);
    }
  }

  async run(operation, body) {
    if (!['preview', 'publish'].includes(operation)) {
      throw fail(400, 'Choose EDS preview or publish.');
    }
    if (operation === 'publish' && body?.confirm !== true) {
      throw fail(400, 'Explicit confirmation is required to publish a page live.');
    }
    const target = this.configuration();
    if (!target.available) {
      throw fail(409, target.reason);
    }
    // eslint-disable-next-line no-control-regex
    const unsafePath = typeof body?.path === 'string' && /[*?%#\\\u0000-\u001f]/.test(body.path);
    if (typeof body?.path !== 'string' || !body.path.startsWith('/') || body.path.startsWith('//')
      || unsafePath || typeof body.revision !== 'string') {
      throw fail(400, 'The current page path and saved revision are required.');
    }
    if (this.changes.publishing) {
      throw fail(409, 'Wait for the current publishing operation to finish.');
    }
    this.changes.publishing = true;
    let previewed = false;
    try {
      const state = await this.pageState(body.path, body.revision);
      if (!state.synced) {
        throw fail(409, state.reason);
      }
      const token = await this.changes.publishingToken();
      await this.request(target, 'preview', body.path, token);
      previewed = true;
      if (operation === 'publish') {
        const latest = await this.changes.local(
          contentDirectory(this.project.directory),
          state.file,
        );
        if (latest === null || digest(latest) !== body.revision) {
          throw fail(409, 'The local page changed during preview. Push and review its changes before publishing live.');
        }
        await this.request(target, 'live', body.path, token);
      }
      const origin = operation === 'publish' ? target.liveOrigin : target.previewOrigin;
      return {
        path: body.path,
        url: new URL(body.path, origin).href,
        message: operation === 'publish'
          ? 'The latest DA page was previewed and published live.'
          : 'EDS preview updated from the latest DA source. The live site is unchanged.',
      };
    } catch (error) {
      if (previewed && operation === 'publish') {
        throw fail(error.status || 502, `Preview was updated, but live publishing was not confirmed. ${error.message}`);
      }
      throw error;
    } finally {
      this.changes.publishing = false;
    }
  }
}
