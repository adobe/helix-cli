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
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import { select } from 'hast-util-select';
import { toHtml } from 'hast-util-to-html';
import { contentDirectory } from '../content/studio-workspace.js';

const MAX_PAGES = 2000;
const ACTIVE = new Set(['script', 'style', 'iframe', 'object', 'embed', 'form', 'link', 'meta', 'base']);
const PROTOCOLS = ['http:', 'https:', 'mailto:', 'tel:'];

export const FRAGMENTS = new Set(['/nav', '/footer']);

export function textOf(node) {
  if (node.type === 'text') {
    return node.value;
  }
  return (node.children || []).map(textOf).join('');
}

export function toBlockName(text) {
  return text.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Reads the block name and variants of a canonical div or authoring table block.
 */
export function blockOf(node) {
  if (node.type !== 'element') {
    return null;
  }
  const classes = node.properties?.className;
  if (node.tagName === 'div' && Array.isArray(classes) && classes.length) {
    return { name: String(classes[0]), variants: classes.slice(1).map(String) };
  }
  if (node.tagName === 'table') {
    const cell = select('th, td', node);
    const match = /^([^(]*)(?:\(([^)]*)\))?/.exec(cell ? textOf(cell) : '');
    const name = toBlockName(match[1]);
    return name ? {
      name,
      variants: (match[2] || '').split(',').map(toBlockName).filter(Boolean),
    } : null;
  }
  return null;
}

/**
 * Removes active markup and unsafe URLs from authored HTML copied between pages.
 */
export function sanitize(node, base) {
  const properties = { ...node.properties };
  if (node.properties) {
    for (const key of Object.keys(properties)) {
      if (/^on/i.test(key) || key === 'id' || key === 'style') {
        delete properties[key];
      }
    }
    const resolveUrl = (value) => {
      const local = base?.startsWith('/');
      const url = new URL(value, local ? `http://studio.local${base}` : base || 'http://localhost/');
      if (!PROTOCOLS.includes(url.protocol)) {
        throw new Error('unsupported protocol');
      }
      if (!base) {
        return value;
      }
      return local && url.origin === 'http://studio.local'
        ? `${url.pathname}${url.search}${url.hash}` : url.href;
    };
    for (const key of ['src', 'href']) {
      if (typeof properties[key] === 'string') {
        try {
          properties[key] = resolveUrl(properties[key]);
        } catch {
          delete properties[key];
        }
      }
    }
    if (typeof properties.srcSet === 'string') {
      properties.srcSet = properties.srcSet.split(',').flatMap((candidate) => {
        const [url, descriptor, ...extra] = candidate.trim().split(/\s+/);
        try {
          if (extra.length || (descriptor && !/^(?:\d+w|(?:\d*\.)?\d+x)$/.test(descriptor))) {
            return [];
          }
          return [[resolveUrl(url), descriptor].filter(Boolean).join(' ')];
        } catch {
          return [];
        }
      }).join(', ');
    }
  }
  const children = node.children?.filter((child) => !ACTIVE.has(child.tagName))
    .map((child) => sanitize(child, base));
  return { ...node, properties, ...(children ? { children } : {}) };
}

export function pathOf(relative) {
  const page = relative.split(path.sep).join('/').replace(/\.html$/, '');
  if (page === 'index') {
    return '/';
  }
  return page.endsWith('/index') ? `/${page.slice(0, -5)}` : `/${page}`;
}

/**
 * Walks local content/ pages for the Studio page list and block usage.
 */
export default class StudioPages {
  constructor(project) {
    this.project = project;
  }

  async files() {
    const root = contentDirectory(await fs.realpath(this.project.directory));
    try {
      if ((await fs.lstat(root)).isSymbolicLink()) {
        return [];
      }
    } catch (error) {
      if (error.code === 'ENOENT') {
        return [];
      }
      throw error;
    }
    const found = [];
    const walk = async (directory) => {
      const entries = await fs.readdir(directory, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const file = path.join(directory, entry.name);
        if (found.length >= MAX_PAGES || entry.name.startsWith('.') || entry.isSymbolicLink()) {
          // Hidden files, symbolic links and oversized trees are not Studio pages.
        } else if (entry.isDirectory() && !entry.name.includes('.')) {
          // eslint-disable-next-line no-await-in-loop
          await walk(file);
        } else if (entry.isFile() && /^[^.]+\.html$/.test(entry.name)) {
          found.push(file);
        }
      }
    };
    await walk(root);
    return found.map((file) => ({ file, path: pathOf(path.relative(root, file)) }));
  }

  async scan() {
    const files = await this.files();
    return Promise.all(files.map(async ({ file, path: pagePath }) => {
      const tree = unified().use(rehypeParse).parse(await fs.readFile(file, 'utf8'));
      const main = select('main', tree) || select('body', tree) || tree;
      const heading = select('h1', main) || select('title', tree);
      const blocks = [];
      for (const section of main.children.filter((node) => node.tagName === 'div')) {
        for (const child of section.children) {
          const block = blockOf(child);
          if (block) {
            blocks.push({ ...block, node: child });
          }
        }
      }
      return {
        path: pagePath,
        title: (heading && textOf(heading).trim()) || pagePath,
        fragment: FRAGMENTS.has(pagePath),
        blocks,
      };
    }));
  }

  async list() {
    return (await this.scan()).map(({
      path: pagePath, title, fragment, blocks,
    }) => ({
      path: pagePath, title, fragment, blocks: [...new Set(blocks.map(({ name }) => name))],
    }));
  }

  async usage() {
    const usage = new Map();
    for (const page of await this.scan()) {
      for (const { name, node } of page.blocks) {
        if (!usage.has(name)) {
          usage.set(name, {
            pages: new Set(), sample: toHtml(sanitize(node, page.path)), from: page.path,
          });
        }
        usage.get(name).pages.add(page.path);
      }
    }
    return usage;
  }
}
