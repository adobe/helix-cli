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
import path from 'path';
import readline from 'readline';
import crypto from 'crypto';
import { gunzipSync } from 'zlib';
import { SaxesParser } from 'saxes';
import processQueue from '@adobe/helix-shared-process-queue';
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import { select } from 'hast-util-select';
import { toHtml } from 'hast-util-to-html';
import { getFetch } from '../fetch-utils.js';
import { sanitize } from '../server/StudioPages.js';
import { CONTENT_DIR, CONTENT_IO_CONCURRENCY } from './content-shared.js';
import { ensureGitIgnored } from './content-git.js';
import { contentDirectory } from './studio-workspace.js';

const SOURCE_FILE = '.aem-studio.json';
const XML_LIMIT = 50 * 1024 * 1024;
const HTML_LIMIT = 2 * 1024 * 1024;
const MEDIA_LIMIT = 20 * 1024 * 1024;
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');

export function siteOrigin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw Error('Use an HTTP(S) site URL without embedded credentials.');
  }
  return `${url.origin}/`;
}

async function stat(file) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

async function readSiteManifest(directory) {
  const root = contentDirectory(directory);
  const rootStat = await stat(root);
  if (!rootStat) {
    return null;
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw Error('Studio content/ must be a directory, not a symbolic link.');
  }
  const file = path.join(root, SOURCE_FILE);
  const fileStat = await stat(file);
  if (!fileStat) {
    return null;
  }
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
    throw Error('Studio import source must be a regular file.');
  }
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
  return { ...manifest, source: siteOrigin(manifest.source) };
}

export async function readSiteSource(directory) {
  return (await readSiteManifest(directory))?.source || null;
}

async function saveSiteManifest(directory, manifest) {
  await readSiteManifest(directory);
  const file = path.join(contentDirectory(directory), SOURCE_FILE);
  const temporary = `${file}.${crypto.randomBytes(8).toString('hex')}`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: 'wx', mode: 0o600,
    });
    await fs.rename(temporary, file);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

export async function askSiteSource() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw Error('Cannot determine an accessible content source. Supply the site URL: aem up --studio --url https://your-site.example');
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise((resolve, reject) => {
      rl.once('close', () => reject(Error('Site URL entry cancelled.')));
      rl.question('Preview or live EDS site URL: ', resolve);
    });
    return siteOrigin(answer.trim());
  } finally {
    rl.close();
  }
}

function sitemapEntries(xml) {
  const entries = { pages: [], sitemaps: [] };
  const stack = [];
  let root;
  let text = '';
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => {
    throw Error('Sitemap document types are not supported.');
  });
  parser.on('opentag', (tag) => {
    root ||= tag.local;
    stack.push(tag.local);
    if (tag.local === 'loc') {
      text = '';
    }
  });
  const append = (value) => {
    if (stack.at(-1) === 'loc') {
      text += value;
    }
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    if (stack.at(-1) === 'loc' && text.trim()) {
      if (stack.at(-2) === 'url') {
        entries.pages.push(text.trim());
      }
      if (stack.at(-2) === 'sitemap') {
        entries.sitemaps.push(text.trim());
      }
    }
    stack.pop();
  });
  parser.write(xml).close();
  if (!['urlset', 'sitemapindex'].includes(root)) {
    throw Error('The site did not return a sitemap urlset or sitemap index.');
  }
  return entries;
}

function pageFile(value, source) {
  let url;
  let decoded;
  try {
    url = new URL(value, source);
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    return null;
  }
  const clean = decoded.endsWith('.html') ? decoded.slice(0, -5) : decoded;
  if (/[\\?#%:]/.test(clean) || clean.includes('//')
    || [...clean].some((char) => char.charCodeAt(0) < 32)) {
    return null;
  }
  const segments = clean.slice(1).split('/').filter(Boolean);
  if (segments.some((segment) => segment.startsWith('.') || segment.includes('.'))) {
    return null;
  }
  if (!segments.length || clean.endsWith('/')) {
    segments.push('index');
  }
  return `${segments.join('/')}.html`;
}

function authoringHtml(html, source) {
  if (/<(?:!doctype|html|head|body)\b/i.test(html)) {
    throw Error('Expected undecorated EDS .plain.html, not a full page or sign-in screen.');
  }
  const tree = unified().use(rehypeParse, { fragment: true }).parse(html);
  const main = select('main', tree) || tree;
  if (!main.children.some((node) => node.tagName === 'div')) {
    throw Error('No editable EDS sections were found.');
  }
  const clean = sanitize({
    type: 'element', tagName: 'main', properties: {}, children: main.children,
  });
  const localLinks = (node) => {
    if (typeof node.properties?.href === 'string') {
      const url = new URL(node.properties.href, source);
      if (url.origin === new URL(source).origin) {
        // Keep navigation and fragment references on the local site.
        // eslint-disable-next-line no-param-reassign
        node.properties.href = `${url.pathname}${url.search}${url.hash}`;
      }
    }
    node.children?.forEach(localLinks);
  };
  localLinks(clean);
  return `<body>${toHtml(clean)}</body>\n`;
}

async function writePage(directory, file, html) {
  const root = contentDirectory(directory);
  const parts = [path.basename(root), ...file.split('/')];
  const name = parts.pop();
  let parent = await fs.realpath(path.dirname(root));
  for (const part of parts) {
    parent = path.join(parent, part);
    // eslint-disable-next-line no-await-in-loop
    await fs.mkdir(parent, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    });
    // eslint-disable-next-line no-await-in-loop
    const current = await fs.lstat(parent);
    if (current.isSymbolicLink() || !current.isDirectory()) {
      throw Error('Import cannot write through symbolic links or non-directory paths.');
    }
  }
  try {
    await fs.writeFile(path.join(parent, name), html, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') {
      return false;
    }
    throw error;
  }
}

function siteReader(origin, siteToken, allowInsecure) {
  const fetchText = async (value, limit, binary = false) => {
    let url = new URL(value, origin);
    // Canonical sitemap hosts may differ from the project's preview host.
    url = new URL(`${url.pathname}${url.search}`, origin);
    for (let redirects = 0; redirects < 5; redirects += 1) {
      // eslint-disable-next-line no-await-in-loop
      const response = await getFetch(allowInsecure)(url, {
        redirect: 'manual',
        cache: binary ? 'default' : 'no-store',
        headers: siteToken ? { authorization: `token ${siteToken}` } : {},
        signal: AbortSignal.timeout(20000),
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) {
          throw Error('The site returned a redirect without a location.');
        }
        const next = new URL(location, url);
        if (next.origin !== new URL(origin).origin) {
          throw Error('The source redirects to another origin. Separate website sign-in sessions cannot be imported using an EDS site token.');
        }
        url = next;
      } else {
        if (!response.ok) {
          throw Object.assign(Error(`HTTP ${response.status} for ${url.pathname}`), { status: response.status });
        }
        if (Number(response.headers.get('content-length')) > limit) {
          throw Error('Site resource is too large.');
        }
        const chunks = [];
        let length = 0;
        // eslint-disable-next-line no-await-in-loop
        for await (const chunk of response.body) {
          length += chunk.length;
          if (length > limit) {
            throw Error('Site resource is too large.');
          }
          chunks.push(chunk);
        }
        let data = Buffer.concat(chunks, length);
        if (data[0] === 0x1f && data[1] === 0x8b) {
          data = gunzipSync(data, { maxOutputLength: limit });
        }
        if (data.length > limit) {
          throw Error('Site resource is too large.');
        }
        return binary ? { data, type: response.headers.get('content-type') || '' } : data.toString('utf8');
      }
    }
    throw Error('Too many site redirects.');
  };
  return fetchText;
}

export async function saveContentBaseline(directory, html) {
  const hash = digest(html);
  const cache = path.join(contentDirectory(directory), '.aem-studio-baselines');
  await fs.mkdir(cache, { mode: 0o700 }).catch((error) => {
    if (error.code !== 'EEXIST') {
      throw error;
    }
  });
  const info = await stat(cache);
  if (!info?.isDirectory() || info.isSymbolicLink()) {
    throw Error('Studio baselines must be a local directory.');
  }
  await fs.writeFile(path.join(cache, `${hash}.html`), html, { flag: 'wx', mode: 0o600 })
    .catch((error) => {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    });
  return hash;
}

export async function readContentBaseline(directory, hash) {
  if (!/^[a-f0-9]{64}$/.test(hash || '')) {
    return null;
  }
  const cache = path.join(contentDirectory(directory), '.aem-studio-baselines');
  const root = await stat(cache);
  if (!root || root.isSymbolicLink() || !root.isDirectory()) {
    return null;
  }
  const file = path.join(cache, `${hash}.html`);
  const info = await stat(file);
  if (!info?.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) {
    return null;
  }
  const bytes = await fs.readFile(file).catch(() => null);
  return bytes && digest(bytes) === hash ? bytes.toString('utf8') : null;
}

export async function readImportedContent(directory, file) {
  if (typeof file !== 'string') {
    return null;
  }
  const manifest = await readSiteManifest(directory);
  const hash = manifest?.files?.[file];
  if (!hash) {
    return null;
  }
  const cached = await readContentBaseline(directory, hash);
  if (cached !== null) {
    return cached;
  }
  try {
    const html = authoringHtml(
      await siteReader(manifest.source)(`/${file.slice(0, -5)}.plain.html`, HTML_LIMIT),
      new URL(file, manifest.source).href,
    );
    if (digest(html) === hash) {
      await saveContentBaseline(directory, html);
      return html;
    }
  } catch {
    // A changed or unavailable source must never replace a verified edit baseline.
  }
  return null;
}

/**
 * Fetches the current published version of a local page from the import source.
 * Returns undefined without an import source and null when the page is gone.
 */
export async function fetchImportedPage(directory, file) {
  const manifest = await readSiteManifest(directory);
  if (!manifest) {
    return undefined;
  }
  try {
    return authoringHtml(
      await siteReader(manifest.source)(`/${file.slice(0, -5)}.plain.html`, HTML_LIMIT),
      new URL(file, manifest.source).href,
    );
  } catch (error) {
    if (error.status === 404) {
      return null;
    }
    throw error;
  }
}

/**
 * Records page hashes as the imported baseline. A null hash forgets the page.
 */
export async function recordImportedPages(directory, hashes) {
  const manifest = await readSiteManifest(directory);
  if (!manifest) {
    return;
  }
  const files = { ...manifest.files };
  for (const [file, hash] of Object.entries(hashes)) {
    if (hash) {
      files[file] = hash;
    } else {
      delete files[file];
    }
  }
  await saveSiteManifest(directory, { ...manifest, files });
}

/**
 * Downloads an image the imported pages reference from the published site (for example
 * /media_1.png). Returns null when the site has no such image.
 */
export async function fetchSiteMedia(directory, daPath) {
  const manifest = await readSiteManifest(directory);
  if (!manifest) {
    return null;
  }
  try {
    const { data, type } = await siteReader(manifest.source)(encodeURI(daPath), MEDIA_LIMIT, true);
    return /^image\//i.test(type) ? data : null;
  } catch (error) {
    if (error.status === 404) {
      return null;
    }
    throw error;
  }
}

export async function readImportBaseline(directory, candidates) {
  const manifest = await readSiteManifest(directory);
  if (!manifest || manifest.files) {
    return manifest?.files || {};
  }
  // Older imports stored only the URL. Recover source hashes, never bless local edits.
  const files = {};
  const fetchText = siteReader(manifest.source);
  await processQueue(candidates, async (file) => {
    try {
      const html = authoringHtml(
        await fetchText(`/${file.slice(0, -5)}.plain.html`, HTML_LIMIT),
        new URL(file, manifest.source).href,
      );
      files[file] = await saveContentBaseline(directory, html);
    } catch {
      // Unknown baselines stay unverified; no authentication or content overwrite.
    }
  }, CONTENT_IO_CONCURRENCY);
  await saveSiteManifest(directory, { ...manifest, files });
  return files;
}

export default async function importSiteContent({
  directory, source, log, siteToken, allowInsecure,
}) {
  const origin = siteOrigin(source);
  const manifest = await readSiteManifest(directory);
  const files = { ...manifest?.files };
  const fetchText = siteReader(origin, siteToken, allowInsecure);
  log.info(`Importing local HTML over HTTP from ${origin}sitemap.xml`);
  const pending = [new URL('sitemap.xml', origin).href];
  const visited = new Set();
  const pages = new Map();
  while (pending.length) {
    const next = new URL(pending.shift(), origin);
    const url = new URL(`${next.pathname}${next.search}`, origin).href;
    if (!visited.has(url)) {
      visited.add(url);
      if (visited.size > 1000) {
        throw Error('The sitemap contains too many nested sitemap files.');
      }
      // eslint-disable-next-line no-await-in-loop
      const entries = sitemapEntries(await fetchText(url, XML_LIMIT));
      pending.push(...entries.sitemaps.map((entry) => new URL(entry, origin).href));
      for (const entry of entries.pages) {
        const file = pageFile(entry, origin);
        if (file) {
          pages.set(file, true);
        }
      }
    }
  }
  if (!pages.size) {
    throw Error('The sitemap contains no editable EDS pages.');
  }
  const discovered = pages.size;
  ['index.html', 'nav.html', 'footer.html'].forEach((file) => {
    if (!pages.has(file)) {
      pages.set(file, false);
    }
  });
  if (contentDirectory(directory) === path.join(directory, CONTENT_DIR)) {
    await ensureGitIgnored(directory, CONTENT_DIR);
  }
  let imported = 0;
  let skipped = 0;
  const failed = [];
  await processQueue([...pages], async ([file, required]) => {
    try {
      const existing = await stat(path.join(contentDirectory(directory), file));
      if (existing) {
        if (!existing.isFile() || existing.isSymbolicLink()) {
          throw Error('Local page is not a regular file.');
        }
        if (!manifest?.files) {
          try {
            const html = authoringHtml(
              await fetchText(`/${file.slice(0, -5)}.plain.html`, HTML_LIMIT),
              new URL(file, origin).href,
            );
            files[file] = await saveContentBaseline(directory, html);
          } catch {
            // Preserve existing content even when its old source is unavailable.
          }
        }
        skipped += 1;
        return;
      }
      const plain = `/${file.slice(0, -5)}.plain.html`;
      const html = authoringHtml(await fetchText(plain, HTML_LIMIT), new URL(file, origin).href);
      if (await writePage(directory, file, html)) {
        files[file] = await saveContentBaseline(directory, html);
        imported += 1;
      } else {
        skipped += 1;
      }
    } catch (error) {
      if (required || error.status === 401) {
        failed.push({
          file, message: error.message, ...(error.status ? { status: error.status } : {}),
        });
      }
    }
  }, CONTENT_IO_CONCURRENCY);
  if (failed.some((failure) => failure.status === 401)) {
    if (Object.keys(files).length) {
      await saveSiteManifest(directory, { ...manifest, source: manifest?.source || origin, files });
    }
    throw Object.assign(Error('Site authentication is required to import the protected pages.'), { status: 401 });
  }
  if (!imported && !skipped) {
    throw Error('No pages could be imported. Check site access and EDS .plain.html support.');
  }
  await saveSiteManifest(directory, { ...manifest, source: manifest?.source || origin, files });
  log.info(`Sitemap import: ${imported} imported, ${skipped} kept locally, ${failed.length} failed.`);
  for (const failure of failed) {
    log.warn(`Could not import /${failure.file}: ${failure.message}`);
  }
  if (failed.length) {
    log.warn('Retry missing pages with aem up --studio --import-content. Local pages will not be overwritten.');
  }
  return {
    source: origin, discovered, imported, skipped, failed,
  };
}
