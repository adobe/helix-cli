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
import path from 'path';
import fs from 'fs/promises';
import { constants } from 'fs';
import { getFetch } from '../fetch-utils.js';
import { CONTENT_DIR, CONFIG_FILE } from '../content/content-shared.js';
import { contentDirectory } from '../content/studio-workspace.js';

const FILE_LIMIT = 256 * 1024;
const BODY_LIMIT = 2 * 1024 * 1024;
const SCAN_LIMIT = 1000;
const NOTE = 'Published/live index data, including on aem.page. Drafts are not included unless preview indexing is explicitly configured. No credentials are forwarded.';
const LOCAL_FILES = [
  'package.json', '.git/config', 'fstab.yaml', 'helix-query.yaml', 'helix-sitemap.yaml',
  `${CONTENT_DIR}/${CONFIG_FILE}`, `${CONTENT_DIR}/.aem-studio.json`,
];
const LINKS = [
  { title: 'Configuration Service', url: 'https://www.aem.live/docs/config-service-setup' },
  { title: 'Repoless sites', url: 'https://www.aem.live/docs/repoless' },
  { title: 'SharePoint content source setup', url: 'https://www.aem.live/docs/setup-customer-sharepoint' },
  { title: 'Indexing', url: 'https://www.aem.live/developer/indexing' },
  { title: 'AEM developer tools', url: 'https://tools.aem.live/' },
  { title: 'AEM Sidekick', url: 'https://www.aem.live/tools/sidekick/' },
];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function identifier(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,99}$/i.test(value)
    ? value.toLowerCase() : null;
}

function originOf(value) {
  try {
    const url = new URL(String(value));
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function jsonOf(file) {
  try {
    const value = JSON.parse(file.text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Fixed project-relative files only. Neither parent links nor final-file links are read,
 * and the descriptor read stays bounded even if a file grows after stat().
 */
async function localFile(directory, relative) {
  let handle;
  try {
    if ((await fs.lstat(directory)).isSymbolicLink()) {
      return { status: 'unsafe' };
    }
    const root = await fs.realpath(directory);
    const parts = relative.split('/');
    let file = root;
    for (const part of parts) {
      file = path.join(file, part);
      // eslint-disable-next-line no-await-in-loop
      const info = await fs.lstat(file);
      if (info.isSymbolicLink()
        || (part === parts[parts.length - 1] ? !info.isFile() : !info.isDirectory())) {
        return { status: 'unsafe' };
      }
    }
    // O_NOFOLLOW closes the final-component symlink race between lstat() and open().
    // eslint-disable-next-line no-bitwise
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || await fs.realpath(file) !== file) {
      return { status: 'unsafe' };
    }
    if (info.size > FILE_LIMIT) {
      return { status: 'too-large' };
    }
    const buffer = Buffer.alloc(FILE_LIMIT + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return bytesRead > FILE_LIMIT ? { status: 'too-large' }
      : { status: 'present', text: buffer.toString('utf8', 0, bytesRead) };
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'missing' : 'unreadable' };
  } finally {
    await handle?.close();
  }
}

function codeConnection(file) {
  const section = /^\[remote "origin"\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(file.text || '');
  const raw = /^\s*url\s*=\s*(.+?)\s*$/m.exec(section?.[1] || '')?.[1];
  if (!raw) {
    return { kind: 'local', repository: null, url: null };
  }
  let repository;
  const scp = /^git@github\.com:([a-z0-9_.-]+\/[a-z0-9_.-]+?)(?:\.git)?$/i.exec(raw);
  if (scp) {
    [, repository] = scp;
  } else {
    try {
      const url = new URL(raw);
      if (url.hostname === 'github.com' && ['https:', 'ssh:'].includes(url.protocol)) {
        repository = /^\/([a-z0-9_.-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url.pathname)?.[1];
      }
    } catch {
      // Non-GitHub and local remotes are deliberately not exposed.
    }
  }
  return {
    kind: 'git',
    repository: repository || null,
    url: repository ? `https://github.com/${repository}` : null,
  };
}

function indexPath(value) {
  if (typeof value !== 'string' || value.length > 512 || value.startsWith('//')
    || /[%\\?#:\s]/.test(value) || value.includes('..')) {
    fail(400, 'Use a same-origin .json index path without queries, encoding or traversal.');
  }
  const normalized = value.startsWith('/') ? value : `/${value}`;
  if (!normalized.endsWith('.json') || !normalized.slice(1).split('/')
    .every((part) => /^[a-z0-9_-][a-z0-9_.-]*$/i.test(part))) {
    fail(400, 'Use a same-origin .json index path without queries, encoding or traversal.');
  }
  return normalized;
}

function integer(value, fallback, maximum) {
  if (value === undefined) {
    return fallback;
  }
  if ((typeof value !== 'number' && typeof value !== 'string')
    || !/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    fail(400, 'Index offset and limit must be non-negative integers.');
  }
  return Math.min(Number(value), maximum);
}

async function indexJson(sourceUrl) {
  let url = new URL(sourceUrl);
  const source = new URL(sourceUrl);
  const signal = AbortSignal.timeout(15000);
  try {
    for (let count = 0; count < 5; count += 1) {
      // eslint-disable-next-line no-await-in-loop
      const response = await getFetch(false)(url, {
        redirect: 'manual', signal, headers: { accept: 'application/json' },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        response.body?.destroy();
        const location = response.headers.get('location');
        if (!location) {
          fail(502, 'The index redirect has no destination.');
        }
        let next;
        try {
          next = new URL(location, url);
          if (next.origin !== source.origin || next.username || next.password || next.hash
            || (next.search && next.search !== source.search)) {
            fail(502, 'The index redirected outside its configured origin or to an unsafe URL.');
          }
          // Validate the unnormalized location as well as URL.pathname: URL resolves dot segments.
          const rawPath = location.replace(/^https?:\/\/[^/]+/i, '').split('?')[0];
          indexPath(rawPath);
          indexPath(next.pathname);
        } catch {
          fail(502, 'The index redirected outside its configured origin or to an unsafe URL.');
        }
        url = next;
      } else {
        if (!response.ok) {
          response.body?.destroy();
          fail(502, `The public index returned HTTP ${response.status}. Check its published path and public access.`);
        }
        if (Number(response.headers.get('content-length')) > BODY_LIMIT) {
          response.body?.destroy();
          fail(502, 'The index exceeds the 2 MiB response limit.');
        }
        const chunks = [];
        let length = 0;
        // eslint-disable-next-line no-await-in-loop
        for await (const chunk of response.body) {
          const buffer = Buffer.from(chunk);
          length += buffer.length;
          if (length > BODY_LIMIT) {
            response.body.destroy();
            fail(502, 'The index exceeds the 2 MiB response limit.');
          }
          chunks.push(buffer);
        }
        try {
          return JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
        } catch {
          fail(502, 'The index did not return valid JSON. Check for a sign-in page or an unpublished index.');
        }
      }
    }
    fail(502, 'The index returned too many redirects.');
  } catch (error) {
    if (signal.aborted) {
      fail(504, 'The public index request timed out.');
    }
    if (error.status) {
      throw error;
    }
    fail(502, 'Unable to read the public index. Check the configured site source and public access.');
  }
  return null;
}

function sheetOf(json, requested) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    fail(502, 'Unsupported index JSON: expected an object containing a data array.');
  }
  if (Array.isArray(json.data)) {
    if (requested) {
      fail(400, 'This index is single-sheet; omit the sheet selection.');
    }
    return { data: json, sheet: null, sheets: [] };
  }
  const names = Array.isArray(json[':names']) ? json[':names']
    : Object.keys(json).filter((key) => Array.isArray(json[key]?.data));
  const sheets = names.filter((name) => typeof name === 'string'
    && /^[a-z0-9_-]{1,64}$/i.test(name)
    && Object.hasOwn(json, name) && Array.isArray(json[name]?.data)).slice(0, 50);
  const sheet = requested || sheets[0];
  if (!sheets.length) {
    fail(502, 'Unsupported index JSON: expected a single-sheet or named multi-sheet data array.');
  }
  if (!sheets.includes(sheet)) {
    fail(400, 'Select one of the index response sheets.');
  }
  return { data: json[sheet], sheet, sheets };
}

/**
 * Read-only local configuration diagnostics and public, live index inspection.
 * No method reads authentication files, invokes Git, logs in, or calls the Admin API.
 */
export default class StudioDeveloper {
  constructor(project, pages) {
    this.project = project;
    this.pages = pages;
  }

  async #source() {
    if (this.project.proxyUrl) {
      const url = originOf(this.project.proxyUrl);
      return { url, kind: 'configured', status: url ? 'available' : 'invalid' };
    }
    const file = await localFile(contentDirectory(this.project.directory), '.aem-studio.json');
    const url = originOf(jsonOf(file)?.source);
    const status = file.status === 'missing' ? 'missing' : 'invalid';
    return { url, kind: 'imported', status: url ? 'available' : status };
  }

  /**
   * Returns {project, source, configurationMode, connections, checks, links}.
   * All file names are fixed relative names; raw configuration and absolute paths are omitted.
   * configurationMode is evidence, not an assertion about private remote configuration.
   */
  async configuration() {
    const records = await Promise.all(LOCAL_FILES.map(async (name) => [
      name, await (name.startsWith(`${CONTENT_DIR}/`)
        ? localFile(contentDirectory(this.project.directory), name.slice(CONTENT_DIR.length + 1))
        : localFile(this.project.directory, name)),
    ]));
    const files = Object.fromEntries(records);
    const source = await this.#source();
    const content = jsonOf(files[`${CONTENT_DIR}/${CONFIG_FILE}`]);
    const org = identifier(content?.org || content?.owner);
    const site = identifier(content?.site || content?.repo);
    const code = codeConnection(files['.git/config']);
    const legacy = files['fstab.yaml'].status === 'present';
    const checks = [
      {
        severity: 'info',
        title: 'Local evidence only',
        detail: 'No private Admin configuration was fetched or validated. Use the official tools with your own account to verify remote configuration.',
      },
      {
        severity: source.url ? 'info' : 'warning',
        title: source.url ? 'Remote site source available' : 'Remote site source unavailable',
        detail: source.url ? 'The index explorer uses only the configured site origin or saved Studio import source.'
          : 'Supply a site with aem up --studio --url https://your-site.example, or import a site. DA org/site alone does not establish a remote origin.',
      },
      {
        severity: 'info',
        title: 'Code and content are separate connections',
        detail: 'Local workspace files provide code. DA org/site identifies a content destination, not necessarily a Git owner/repository. Imported published HTML is a local snapshot, not the original authoring backend.',
      },
      {
        severity: 'info',
        title: legacy ? 'Legacy local configuration signal detected' : 'Remote configuration mode undetermined',
        detail: legacy ? 'fstab.yaml is a local legacy mountpoint signal, not proof of the active remote configuration. Legacy document mode aggregates sources such as fstab.yaml and .helix/config.xlsx. Configuration Service settings can override these files. Verify the active mode in the official tools.'
          : 'No readable local fstab.yaml was found. Legacy document mode can aggregate fstab.yaml and .helix/config.xlsx; modern Configuration Service settings can replace them. Repoless sites can share a code repository across distinct org/site identities. Missing local files do not establish the active mode.',
      },
      {
        severity: org && site ? 'info' : 'warning',
        title: 'Local content destination',
        detail: org && site ? 'A DA content destination is recorded locally. Its access, authoring backend and relationship to the remote site have not been verified.'
          : 'No valid DA destination is recorded locally. Configure the intended destination using Studio connection controls or aem content clone. Importing published pages alone does not connect an authoring backend.',
      },
      {
        severity: 'info',
        title: 'Live indexing',
        detail: NOTE,
      },
    ];
    for (const [name, file] of records) {
      if (!['present', 'missing'].includes(file.status)) {
        checks.push({
          severity: 'warning',
          title: `${name} was not inspected`,
          detail: 'Use a regular project-local file under 256 KiB. Symbolic links and unreadable files are not followed.',
        });
      }
    }
    if (files[`${CONTENT_DIR}/${CONFIG_FILE}`].status === 'present' && (!org || !site)) {
      checks.push({
        severity: 'warning',
        title: 'Invalid local DA destination',
        detail: 'Review content/.da-config.json locally: org/site (or legacy owner/repo) must be valid identifiers. No values were exposed.',
      });
    }
    checks.push({
      severity: files['helix-query.yaml'].status === 'present' ? 'info' : 'warning',
      title: 'Local index definitions',
      detail: files['helix-query.yaml'].status === 'present'
        ? 'helix-query.yaml is present but has not been semantically validated. Verify definitions and publish/index the affected pages using the official tools.'
        : 'No readable local helix-query.yaml was found. Check the active Configuration Service or legacy index setup before expecting a query-index.json.',
    });
    let backend = null;
    if (org && site) {
      backend = content.daAdmin ? 'configured' : 'unspecified';
    }
    return {
      project: {
        local: true,
        files: records.filter(([name]) => !name.startsWith('.git/'))
          .map(([name, file]) => ({ name, status: file.status })),
      },
      source,
      configurationMode: {
        kind: legacy ? 'legacy-local' : 'undetermined',
        remoteValidated: false,
        servicePossible: true,
        repolessVerified: false,
      },
      connections: {
        code,
        content: {
          kind: org && site ? 'da' : 'local',
          org: org || null,
          site: site || null,
          backend,
        },
        site: {
          org: identifier(this.project.org),
          site: identifier(this.project.site),
          origin: source.url,
        },
      },
      checks,
      links: LINKS.map((link) => ({ ...link })),
    };
  }

  /**
   * offset/limit are non-negative integers (numeric strings accepted); limit is 1..200.
   * With query, pagination/filtering applies locally to at most the first 1000 upstream rows.
   * total is null when that filtered result is incomplete; upstream preserves the real window.
   * sheet optionally selects a named multi-sheet response; otherwise its first sheet is used.
   * Returns {sourceUrl, partition, note, columns, rows, offset, limit, total, complete,
   * filterScope, matchedInWindow, upstream: {offset, limit, total, returned, loaded},
   * sheet, sheets}.
   * complete describes the loaded upstream window, not whether all rows fit on this UI page.
   * Throws status 400 (input), 409 (no source), 502 (upstream/shape), or 504 (timeout).
   */
  async index({
    path: requestedPath = '/query-index.json', offset = 0, limit = 50, query = '', sheet = '',
  } = {}) {
    const pathname = indexPath(requestedPath);
    const start = integer(offset, 0, Number.MAX_SAFE_INTEGER);
    const size = Math.max(1, integer(limit, 50, 200));
    if (typeof query !== 'string' || query.length > 200
      || typeof sheet !== 'string' || (sheet && !/^[a-z0-9_-]{1,64}$/i.test(sheet))) {
      fail(400, 'Use a query of at most 200 characters and a simple sheet name.');
    }
    const filter = query.trim().toLowerCase();
    const source = await this.#source();
    if (!source.url) {
      fail(409, 'No valid remote site source is configured. Start Studio with --url or import a site; DA org/site is not a remote site URL.');
    }
    const url = new URL(pathname, source.url);
    url.searchParams.set('offset', filter ? 0 : start);
    url.searchParams.set('limit', filter ? SCAN_LIMIT : size);
    const selected = sheetOf(await indexJson(url.href), sheet);
    const { data } = selected;
    if (!data.data.every((row) => row && typeof row === 'object' && !Array.isArray(row))) {
      fail(502, 'Unsupported index rows: expected JSON objects.');
    }
    const upstreamOffset = Number.isSafeInteger(data.offset) && data.offset >= 0 ? data.offset : 0;
    const upstreamTotal = Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : null;
    const available = data.data.slice(0, SCAN_LIMIT);
    const complete = upstreamOffset === 0 && upstreamTotal !== null
      && available.length === upstreamTotal;
    const matches = filter
      ? available.filter((row) => JSON.stringify(row).toLowerCase().includes(filter)) : available;
    const localStart = filter ? start : Math.max(0, start - upstreamOffset);
    const rows = !filter && start < upstreamOffset
      ? [] : matches.slice(localStart, localStart + size);
    const columns = [...new Set([
      ...(Array.isArray(data.columns)
        ? data.columns.filter((column) => typeof column === 'string') : []),
      ...available.flatMap((row) => Object.keys(row)),
    ])].slice(0, 200);
    let total = upstreamTotal;
    if (filter) {
      total = complete ? matches.length : null;
    }
    return {
      sourceUrl: url.href,
      partition: 'live',
      note: `${NOTE}${filter ? ' Search and pagination apply only to the loaded upstream window (at most 1000 rows).' : ''}${!complete ? ' The upstream response is a partial or unverified window, not a complete index.' : ''}`,
      columns,
      rows,
      offset: start,
      limit: size,
      total,
      complete,
      filterScope: filter ? 'loaded-window' : 'none',
      matchedInWindow: filter ? matches.length : null,
      upstream: {
        offset: upstreamOffset,
        limit: Number.isSafeInteger(data.limit) && data.limit >= 0 ? data.limit : null,
        total: upstreamTotal,
        returned: data.data.length,
        loaded: available.length,
      },
      sheet: selected.sheet,
      sheets: selected.sheets,
    };
  }
}
