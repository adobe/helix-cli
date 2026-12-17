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
import fs from 'fs/promises';
import { lstatSync, realpathSync } from 'fs';
import { studioHome, workspaceDirectory } from '../content/studio-workspace.js';
import { containedPath, readLocalFile, readLocalFileSync } from '../local-files.js';

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const MAX_FILE = 16 * 1024 * 1024;
const TYPES = ['user', 'assistant', 'tool', 'plan', 'turn', 'status', 'error', 'artifact'];
const clip = (value, limit = 32000) => (typeof value === 'string' ? value.slice(0, limit) : '');
const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string').slice(0, 50).map((item) => clip(item, 1000)) : []);

// Persist display data only, never prompts with editor context, approvals or executable actions.
function displayEvent(event) {
  const saved = { type: event.type, text: clip(event.text) };
  if (['user', 'artifact'].includes(event.type) && typeof event.image === 'string' && event.image.length <= 4 * 1024 * 1024
    && /^[A-Za-z0-9+/]+={0,2}$/.test(event.image)) {
    saved.image = event.image;
  }
  if (event.type === 'artifact') {
    saved.kind = event.kind === 'block' ? 'block' : 'page';
    saved.path = clip(event.path, 2000);
    saved.name = clip(event.name, 100);
    saved.operation = clip(event.operation, 40);
    if (saved.kind === 'block' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(saved.name)) {
      const allowed = [`blocks/${saved.name}/${saved.name}.js`, `blocks/${saved.name}/${saved.name}.css`, `blocks/${saved.name}/_studio/sample.html`];
      saved.sources = (Array.isArray(event.sources) ? event.sources : []).slice(0, 3)
        .filter((file) => file && allowed.includes(file.path) && typeof file.content === 'string' && file.content.length <= 128000)
        .map((file) => ({ path: file.path, content: file.content }));
    }
  } else if (event.type === 'tool') {
    Object.assign(saved, {
      id: clip(event.id, 240),
      title: clip(event.title, 500),
      kind: clip(event.kind, 40),
      status: clip(event.status, 40),
      files: strings(event.files),
      autoApproved: Boolean(event.autoApproved),
    });
  } else if (event.type === 'plan') {
    saved.id = clip(event.id, 240);
    saved.entries = (Array.isArray(event.entries) ? event.entries : []).slice(0, 50)
      .map((entry) => ({ content: clip(entry?.content, 1000), status: clip(entry?.status, 40) }));
  } else if (event.type === 'turn') {
    saved.files = strings(event.files);
    saved.stopReason = clip(event.stopReason, 40);
  }
  return saved;
}

/**
 * Project-local display transcripts, separate from the coding agent's resumable sessions.
 */
export default class StudioAgentHistory {
  constructor(directory) {
    this.project = directory;
    this.workspace = workspaceDirectory(directory);
    this.directory = path.join(this.workspace, 'conversations');
    this.pending = Promise.resolve();
    this.current = null;
    this.timer = null;
    this.error = null;
    this.changed = false;
  }

  capture(files) {
    const names = [...new Set(files.map((file) => /^blocks\/([a-z0-9]+(?:-[a-z0-9]+)*)\//.exec(file)?.[1]).filter(Boolean))].slice(0, 10);
    for (const name of names) {
      const sources = [];
      for (const relative of [`blocks/${name}/${name}.js`, `blocks/${name}/${name}.css`, `blocks/${name}/_studio/sample.html`]) {
        try {
          const root = realpathSync(this.project);
          let file = root;
          for (const segment of relative.split('/')) {
            file = containedPath(root, path.relative(root, file), segment);
            if (lstatSync(file).isSymbolicLink()) {
              throw Error('Linked artifact');
            }
          }
          const { data } = readLocalFileSync(file, 128000);
          sources.push({ path: relative, content: data.toString('utf8') });
        } catch {
          // Deleted or linked files are never archived as generated source.
        }
      }
      if (sources.length) {
        this.record({
          type: 'artifact', text: 'Recorded block source', kind: 'block', name, sources,
        });
      }
    }
  }

  start(agent, sessionId = null) {
    const now = new Date().toISOString();
    this.current = {
      version: 1,
      id: crypto.randomUUID(),
      agent,
      sessionId,
      createdAt: now,
      updatedAt: now,
      events: [],
    };
    this.changed = false;
  }

  record(event, replaceLast = false) {
    if (!this.current || !TYPES.includes(event.type)) {
      return;
    }
    const saved = displayEvent(event);
    const { events } = this.current;
    const previous = saved.id ? events.find((entry) => entry.id === saved.id) : null;
    const last = events.at(-1);
    if (previous) {
      Object.assign(previous, saved);
    } else if (replaceLast && last?.type === saved.type) {
      events[events.length - 1] = saved;
    } else if (saved.type === 'assistant' && last?.type === 'assistant'
      && last.text.length + saved.text.length <= 32000) {
      last.text += saved.text;
    } else {
      events.push(saved);
    }
    this.current.updatedAt = new Date().toISOString();
    this.changed = true;
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), 300);
      this.timer.unref();
    }
  }

  async safeDirectory(create = false) {
    const directories = [
      path.dirname(studioHome()), studioHome(), path.dirname(this.workspace),
      this.workspace, this.directory,
    ];
    for (const directory of directories) {
      if (create) {
        // eslint-disable-next-line no-await-in-loop
        await fs.mkdir(directory, { mode: 0o700 }).catch((error) => {
          if (error.code !== 'EEXIST') {
            throw error;
          }
        });
      }
      // eslint-disable-next-line no-await-in-loop
      const stat = await fs.lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw Error('Conversation storage must use real directories, not symbolic links.');
      }
    }
  }

  async safeFile(file) {
    if (path.dirname(file) !== this.directory) {
      throw Error('Invalid conversation history path.');
    }
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE) {
      throw Error('Invalid conversation history file.');
    }
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.current && this.changed) {
      this.changed = false;
      const record = this.current;
      const data = JSON.stringify(record);
      this.pending = this.pending.then(async () => {
        if (Buffer.byteLength(data) > MAX_FILE) {
          throw Error('This conversation exceeds the local history file limit.');
        }
        await this.safeDirectory(true);
        const file = containedPath(this.directory, `${record.id}.json`);
        await this.safeFile(file).catch((error) => {
          if (error.code !== 'ENOENT') {
            throw error;
          }
        });
        const temporary = containedPath(this.directory, `.${record.id}-${crypto.randomUUID()}.tmp`);
        try {
          await fs.writeFile(temporary, data, { mode: 0o600, flag: 'wx' });
          await fs.rename(temporary, file);
          this.error = null;
        } finally {
          await fs.unlink(temporary).catch(() => {});
        }
      }).catch((error) => {
        this.error = `Conversation history could not be saved: ${error.message}`;
        if (this.current === record) {
          this.changed = true;
        }
      });
    }
    return this.pending;
  }

  async read(id) {
    if (!ID.test(id)) {
      throw Object.assign(Error('Invalid conversation ID.'), { status: 400 });
    }
    const file = containedPath(this.directory, `${id}.json`);
    let record;
    try {
      await this.safeDirectory();
      record = JSON.parse((await readLocalFile(file, MAX_FILE)).data.toString('utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw Object.assign(Error('This saved conversation was not found.'), { status: 404 });
      }
      if ([403, 413].includes(error.status)) {
        throw Error('Invalid conversation history file.');
      }
      throw error;
    }
    if (record.version !== 1 || record.id !== id || !Array.isArray(record.events)
      || typeof record.createdAt !== 'string'
      || typeof record.updatedAt !== 'string') {
      throw Error('Invalid conversation history file.');
    }
    return {
      id,
      agent: clip(record.agent, 40),
      sessionId: clip(record.sessionId, 200) || null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      events: record.events
        .filter((event) => event && TYPES.includes(event.type)).map(displayEvent),
    };
  }

  async list() {
    await this.flush();
    try {
      await this.safeDirectory();
    } catch (error) {
      if (error.code === 'ENOENT') {
        return { conversations: [], warning: this.error };
      }
      throw error;
    }
    const records = [];
    for (const name of await fs.readdir(this.directory)) {
      if (name.endsWith('.json') && ID.test(name.slice(0, -5))) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const record = await this.read(name.slice(0, -5));
          const first = record.events.find((event) => event.type === 'user');
          if (first) {
            const { events, ...metadata } = record;
            records.push({
              ...metadata,
              title: first.text.trim().split('\n')[0].replace(/\s+/g, ' ').slice(0, 100) || 'Untitled conversation',
              messages: events.filter((event) => ['user', 'assistant'].includes(event.type)).length,
            });
          }
        } catch {
          // One incomplete or invalid transcript must not hide the rest of the history.
        }
      }
    }
    return {
      conversations: records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      warning: this.error,
    };
  }
}
