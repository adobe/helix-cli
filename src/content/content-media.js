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
import { resolveDaAdmin } from './da-api.js';

const MEDIA_TAG = /<(?:img|source)\b[^>]*>/gi;
const MEDIA_ATTRIBUTE = /(\s(?:src|srcset)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;
const BASE = 'https://page.invalid';

/**
 * The host that serves DA source files, e.g. https://content.da.live for admin.da.live.
 */
export function resolveDaContentOrigin(daAdmin) {
  const { hostname } = new URL(resolveDaAdmin(daAdmin));
  const [first, ...rest] = hostname.toLowerCase().split('.');
  if (rest.join('.') === 'da.live' && /(?:^|-)admin$/.test(first)) {
    return `https://${first.replace(/admin$/, 'content')}.da.live`;
  }
  return 'https://content.da.live';
}

/**
 * Resolves a relative or root-relative media address in a page to a DA path
 * (e.g. ./media_1.png on /blog/post.html is /blog/media_1.png). Other addresses return null.
 */
export function mediaPath(value, page) {
  const address = value.trim();
  if (!address || /^[a-z][a-z0-9+.-]*:/i.test(address) || address.startsWith('//') || address.startsWith('#')) {
    return null;
  }
  try {
    const { pathname } = new URL(address, `${BASE}/${page.replace(/^\/+/, '')}`);
    const decoded = decodeURIComponent(pathname);
    const segments = decoded.split('/').slice(1);
    if (!segments.length || segments.some((segment) => !segment || segment === '..' || segment.includes('\\'))) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function rewrite(html, page, convert) {
  const attribute = (match, prefix, double, single) => {
    const quote = double !== undefined ? '"' : "'";
    const value = double ?? single;
    const isSet = /srcset/i.test(prefix);
    const candidates = isSet ? value.split(',') : [value];
    let changed = false;
    const next = candidates.map((candidate) => {
      const trimmed = candidate.trim();
      const [address, ...descriptor] = isSet ? trimmed.split(/\s+/) : [trimmed];
      const replacement = convert(address, mediaPath(address, page));
      if (replacement === null || replacement === address) {
        return isSet ? trimmed : candidate;
      }
      changed = true;
      return [replacement, ...descriptor].join(' ');
    });
    return changed ? `${prefix}${quote}${next.join(isSet ? ', ' : '')}${quote}` : match;
  };
  return html.replace(MEDIA_TAG, (tag) => tag.replace(MEDIA_ATTRIBUTE, attribute));
}

/**
 * Lists the DA paths of media that a page references with relative or root-relative addresses.
 */
export function mediaReferences(html, page) {
  const found = new Set();
  rewrite(html, page, (address, daPath) => {
    if (daPath) {
      found.add(daPath);
    }
    return null;
  });
  return [...found];
}

/**
 * Rewrites relative media addresses in page HTML to absolute DA content URLs, which is how
 * DA documents reference images. Relative addresses resolve against the DA editor and break.
 * Only media that `available` confirms (for example, present locally) is rewritten.
 */
export async function toDaHtml(html, {
  page, org, site, daAdmin, available,
}) {
  const origin = resolveDaContentOrigin(daAdmin);
  const ready = new Set();
  for (const daPath of mediaReferences(html, page)) {
    // eslint-disable-next-line no-await-in-loop
    if (await available(daPath)) {
      ready.add(daPath);
    }
  }
  if (!ready.size) {
    return html;
  }
  return rewrite(html, page, (address, daPath) => (ready.has(daPath)
    ? `${origin}/${org}/${site}${new URL(daPath, BASE).pathname}` : null));
}

/**
 * Returns the local file for a DA path inside content/ when it is a regular file that does
 * not escape content/ through symbolic links.
 */
export async function localMediaFile(contentDir, daPath) {
  const file = path.join(contentDir, ...daPath.split('/').filter(Boolean));
  try {
    const [root, real, stat] = await Promise.all([
      fs.realpath(contentDir), fs.realpath(file), fs.lstat(file),
    ]);
    return stat.isFile() && real.startsWith(`${root}${path.sep}`) ? file : null;
  } catch {
    return null;
  }
}
