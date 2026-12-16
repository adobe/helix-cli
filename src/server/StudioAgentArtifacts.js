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
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import { select } from 'hast-util-select';
import { textOf } from './StudioPages.js';
import { contentDirectory } from '../content/studio-workspace.js';
import { readLocalFile } from '../local-files.js';

const BLOCK = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PAGE_TOOLS = ['create_page', 'open_page', 'save_page', 'push_to_da', 'eds_preview', 'publish_page'];

/**
 * Resolves actual project outputs, including transcripts saved before artifact events existed.
 * Historical references never execute tools; previews and sources show the current local files.
 */
export default class StudioAgentArtifacts {
  constructor(studio) {
    this.studio = studio;
  }

  // eslint-disable-next-line class-methods-use-this
  references(record) {
    const found = new Map();
    const add = (kind, value, operation) => {
      if (!['page', 'block'].includes(kind) || typeof value !== 'string' || (kind === 'block' && !BLOCK.test(value))
        || (kind === 'page' && (!value.startsWith('/') || value.startsWith('//')))) {
        return;
      }
      const id = `${kind}:${value}`;
      if (!found.has(id)) {
        found.set(id, {
          id, kind, value, operations: new Set(),
        });
      }
      if (operation) {
        found.get(id).operations.add(operation);
      }
    };
    let page;
    for (const event of record.events) {
      if (event.type === 'artifact') {
        add(event.kind, event.kind === 'page' ? event.path : event.name, event.operation);
      } else if (event.type === 'tool' && event.status === 'completed') {
        const operation = event.title?.replace(/^aem-studio[-_]/, '');
        if (['create_page', 'open_page'].includes(operation)) {
          [page] = event.files || [];
        }
        if (PAGE_TOOLS.includes(operation) && page) {
          add('page', page, operation);
        }
      } else if (event.type === 'turn') {
        for (const file of event.files || []) {
          const match = /^blocks\/([a-z0-9]+(?:-[a-z0-9]+)*)\//.exec(file);
          if (match) {
            add('block', match[1]);
          }
        }
      }
    }
    return [...found.values()].slice(0, 50);
  }

  async describe(record) {
    const artifacts = await Promise.all(this.references(record).map(async (reference) => {
      const {
        id, kind, value, operations,
      } = reference;
      try {
        if (kind === 'page') {
          const file = await this.studio.resolvePage(value);
          const html = await readLocalFile(file, 1024 * 1024)
            .then(({ data }) => data.toString('utf8')).catch((error) => {
              if (error.status === 413) {
                return '';
              }
              throw error;
            });
          const tree = unified().use(rehypeParse).parse(html);
          const heading = select('h1', tree) || select('title', tree);
          const state = await this.studio.eds.status(value);
          return {
            id,
            kind,
            path: value,
            title: heading ? textOf(heading).trim().slice(0, 200) : value,
            files: [path.relative(contentDirectory(this.studio.project.directory), file).split(path.sep).join('/')],
            daUrl: operations.has('push_to_da') || operations.has('publish_page') ? state.daUrl : null,
            previewUrl: state.available && (operations.has('eds_preview') || operations.has('publish_page'))
              ? new URL(value, state.previewOrigin).href : null,
            liveUrl: state.available && operations.has('publish_page')
              ? new URL(value, state.liveOrigin).href : null,
          };
        }
        const files = [`blocks/${value}/${value}.js`, `blocks/${value}/${value}.css`, `blocks/${value}/_studio/sample.html`];
        const snapshot = record.events.findLast((event) => event.type === 'artifact'
          && event.kind === 'block' && event.name === value
          && (event.sources?.length || event.image));
        const present = [];
        for (const relative of files) {
          try {
            // eslint-disable-next-line no-await-in-loop
            const file = await this.studio.blocks.safePath(relative);
            // eslint-disable-next-line no-await-in-loop
            if ((await fs.lstat(file)).isFile()) {
              present.push(relative);
            }
          } catch {
            // A scaffold or removed sample may not have all three files.
          }
        }
        const localAvailable = present.includes(`blocks/${value}/${value}.js`);
        return localAvailable || snapshot ? {
          id,
          kind,
          name: value,
          title: value.replace(/-/g, ' '),
          localAvailable,
          archivedSources: Boolean(snapshot?.sources?.length),
          image: snapshot?.image,
          files: snapshot?.sources?.length ? snapshot.sources.map((file) => file.path) : present,
        } : null;
      } catch {
        // Removed or linked outputs do not become broken or unsafe artifact controls.
        return null;
      }
    }));
    return artifacts.filter(Boolean);
  }

  async source(record, id) {
    const artifact = (await this.describe(record)).find((entry) => entry.id === id);
    if (!artifact) {
      throw Object.assign(Error('This conversation artifact is no longer available.'), { status: 404 });
    }
    if (artifact.archivedSources) {
      return {
        files: record.events.findLast((event) => event.type === 'artifact'
          && event.kind === 'block' && event.name === artifact.name && event.sources?.length).sources,
      };
    }
    const files = await Promise.all(artifact.files.map(async (relative) => {
      const file = artifact.kind === 'page' ? await this.studio.resolvePage(artifact.path)
        : await this.studio.blocks.safePath(relative);
      const { data } = await readLocalFile(file, 1024 * 1024);
      return {
        path: artifact.kind === 'page' ? `content/${relative}` : relative,
        content: data.toString('utf8'),
      };
    }));
    return { files };
  }
}
