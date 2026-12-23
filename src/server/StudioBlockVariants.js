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
import { createHash, randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { workspaceDirectory } from '../content/studio-workspace.js';
import { containedPath, readLocalFile } from '../local-files.js';

const execute = promisify(execFile);
const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ROUTE = '/.aem/cli/studio/variants';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const revision = (files) => hash(JSON.stringify(files.map(({ data }) => (
  data === null ? null : hash(data)
))));

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

async function safeFile(root, relative) {
  const parts = relative.split('/');
  if (parts.some((part) => !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part))) {
    fail(400, 'Invalid variant file path.');
  }
  let file = root;
  for (const part of ['', ...parts]) {
    file = containedPath(root, path.relative(root, file), part);
    // eslint-disable-next-line no-await-in-loop
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink()) {
      fail(403, 'Block variants cannot use symbolic links.');
    }
  }
  return file;
}

async function read(root, relative, limit = 1024 * 1024) {
  const file = await safeFile(root, relative);
  const { data, stat } = await readLocalFile(file, limit).catch((error) => {
    if ([403, 413].includes(error.status)) {
      fail(413, 'The variant file is not a regular file or is too large.');
    }
    throw error;
  });
  return { file, data, mode: stat.mode % 0o1000 };
}

async function code(root, name, missing = false) {
  return Promise.all(['js', 'css'].map(async (extension) => {
    const relative = `blocks/${name}/${name}.${extension}`;
    try {
      return await read(root, relative);
    } catch (error) {
      if (!missing || error.code !== 'ENOENT') {
        throw error;
      }
      return { file: containedPath(root, relative), data: null, mode: 0o644 };
    }
  }));
}

async function writeJSON(folder, filename, value) {
  const temporary = containedPath(folder, `metadata-${randomUUID()}.json`);
  try {
    await fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, containedPath(folder, filename));
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

export default class StudioBlockVariants {
  constructor(project, workbench, agent) {
    this.project = project;
    this.workbench = workbench;
    this.agent = agent;
    this.root = path.join(workspaceDirectory(project.directory), 'variants');
    this.busy = false;
  }

  folder(id) {
    if (typeof id !== 'string' || !ID.test(id)) {
      fail(400, 'Invalid block variant.');
    }
    return containedPath(this.root, id);
  }

  async record(id) {
    this.folder(id);
    const { data } = await read(this.root, `${id}/variant.json`, 256 * 1024);
    const record = JSON.parse(data);
    if (record.id !== id || !NAME.test(record.name) || typeof record.html !== 'string'
      || typeof record.baseRevision !== 'string') {
      fail(400, 'Invalid block variant metadata.');
    }
    return record;
  }

  async store(record) {
    const folder = this.folder(record.id);
    await safeFile(this.root, record.id);
    await writeJSON(folder, 'variant.json', record);
  }

  async refresh(record) {
    let updated = record;
    if (record.status === 'generating'
      && !(this.agent.state === 'working' && this.agent.experiment === record.id)) {
      const turn = this.agent.events.findLast((event) => (
        event.type === 'turn' && event.experiment === record.id
      ));
      const files = await code(path.join(this.folder(record.id), 'files'), record.name);
      const completed = turn && !['cancelled', 'refusal'].includes(turn.stopReason);
      updated = { ...record, status: completed && revision(files) !== record.seedRevision ? 'ready' : 'interrupted' };
      await this.store(updated);
    }
    const files = await code(path.join(this.folder(record.id), 'files'), record.name);
    return { ...updated, revision: revision(files) };
  }

  async list(name) {
    if (typeof name !== 'string' || !NAME.test(name)) {
      fail(400, 'Choose a project block.');
    }
    let entries;
    try {
      await safeFile(path.dirname(this.root), 'variants');
      entries = await fs.readdir(this.root);
    } catch (error) {
      if (error.code === 'ENOENT') {
        return {
          variants: [], currentRevision: revision(await code(this.project.directory, name, true)),
        };
      }
      throw error;
    }
    const records = await Promise.all(entries.filter((id) => ID.test(id)).map(async (id) => {
      const record = await this.record(id);
      return record.name === name ? this.refresh(record) : null;
    }));
    return {
      variants: records.filter(Boolean).sort((a, b) => a.created.localeCompare(b.created)),
      currentRevision: revision(await code(this.project.directory, name, true)),
    };
  }

  async generate(body) {
    if (this.busy || this.agent.state !== 'ready') {
      fail(409, 'Connect an idle AI assistant before creating a variant.');
    }
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 4000) {
      fail(400, 'Describe the alternative in up to 4,000 characters.');
    }
    this.busy = true;
    try {
      const sample = await this.workbench.resolve(body);
      const original = await code(this.project.directory, sample.name, true);
      const { variants } = await this.list(sample.name);
      const id = randomUUID();
      const folder = this.folder(id);
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
      await safeFile(path.dirname(this.root), 'variants');
      const destination = containedPath(folder, 'files', 'blocks', sample.name);
      await fs.mkdir(destination, { recursive: true, mode: 0o700 });
      const originalFolder = containedPath(folder, 'original', 'blocks', sample.name);
      await fs.mkdir(originalFolder, { recursive: true, mode: 0o700 });
      const seeded = original.map((file, index) => ({
        ...file, data: file.data ?? Buffer.from(index ? '' : 'export default function decorate() {}\n'),
      }));
      await Promise.all(seeded.map(async ({ data }, index) => {
        const filename = `${sample.name}.${index ? 'css' : 'js'}`;
        await fs.writeFile(containedPath(destination, filename), data, { mode: 0o600, flag: 'wx' });
        await fs.writeFile(containedPath(originalFolder, filename), data, { mode: 0o600, flag: 'wx' });
      }));
      await fs.writeFile(path.join(folder, 'package.json'), '{"type":"module"}\n', { mode: 0o600, flag: 'wx' });
      const record = {
        id,
        name: sample.name,
        title: `Variant ${variants.length + 1}`,
        prompt: body.prompt.trim(),
        page: sample.page,
        index: sample.index,
        html: sample.html,
        variants: sample.variants,
        created: new Date().toISOString(),
        baseRevision: revision(original),
        seedRevision: revision(seeded),
        originalMissing: original.map(({ data }) => data === null),
        status: 'generating',
      };
      await this.store(record);
      const context = `Create an isolated visual alternative for the EDS ${sample.name} block.
The canonical code repository is ${this.project.directory}. DO NOT modify it or authored content.
Edit ONLY these two existing experiment files:
${path.join(destination, `${sample.name}.js`)}
${path.join(destination, `${sample.name}.css`)}
They are copies of the current block. Preserve its authored content contract, links, accessibility and existing variant classes. Keep the block name and selectors .${sample.name}.
Make a real, distinct visual alternative matching the user's direction, responsive on desktop and mobile. Inspect the project's styles and original block helpers for context.
Keep existing import paths: the preview routes relative imports and assets to project files. Do not introduce new files, dependencies or imports that would not resolve from blocks/${sample.name}/ in the canonical repository.
Studio renders your files in an isolated iframe with the project's styles and the same authored content. Only an explicit Finalize action copies the pair back to the repository.
Do not commit, push, publish, run shell commands or change other files. Explain what you changed when done.
Authored sample:\n${sample.html}`;
      const snapshot = this.agent.send(`Create ${record.title} for ${sample.name}: ${record.prompt}`, context, {
        experiment: id,
        approve: { kinds: ['edit', 'read', 'search', 'think'], directory: destination, restrict: true },
      });
      return { ...snapshot, experiment: record };
    } finally {
      this.busy = false;
    }
  }

  async preview(id, {
    current, source, requestId = '', page, index,
  }) {
    this.folder(id);
    const record = await this.record(id);
    const sample = page === undefined ? { ...record, requestId, starter: false }
      : await this.workbench.resolve({
        name: record.name, page, index: index ?? record.index, requestId,
      });
    return this.workbench.renderSample(sample, {
      ...(current === 'true' ? {} : {
        blockBase: `${ROUTE}/${id}/${source === 'original' ? 'original' : 'files'}/blocks/${record.name}`,
      }),
    });
  }

  async file(id, relative, source = 'files') {
    this.folder(id);
    const record = await this.record(id);
    if (!/^(?:scripts\/|styles\/)/.test(relative)
      && !relative.startsWith(`blocks/${record.name}/`)) {
      fail(403, 'Only this block and its public project dependencies can be previewed.');
    }
    if (!/\.(?:js|css|json|svg|png|jpe?g|gif|webp|avif|woff2?|ttf|otf)$/i.test(relative)) {
      fail(403, 'Unsupported block preview resource.');
    }
    const candidate = `blocks/${record.name}/${record.name}.`;
    const root = [`${candidate}js`, `${candidate}css`].includes(relative)
      ? containedPath(this.folder(id), source) : this.project.directory;
    return (await read(root, relative, 10 * 1024 * 1024)).file;
  }

  async finalize(id, body) {
    this.folder(id);
    if (this.busy || this.agent.state === 'working') {
      fail(409, 'Wait for the AI assistant to finish before finalizing.');
    }
    if (body?.confirm !== true) {
      fail(400, 'Confirm replacing the shared local block code.');
    }
    this.busy = true;
    const staged = [];
    try {
      const record = await this.refresh(await this.record(id));
      const source = body.source === 'original' ? 'original' : 'files';
      if (source !== 'original' && !['ready', 'applied'].includes(record.status)) {
        fail(409, 'This variant changed or is not ready. Reload and review its preview.');
      }
      const files = (await code(containedPath(this.folder(id), source), record.name))
        .map((file, index) => ({
          ...file,
          data: source === 'original' && record.originalMissing[index] ? null : file.data,
        }));
      if (body.revision !== revision(files)) {
        fail(409, 'This version changed. Reload and review its preview before applying.');
      }
      try {
        await execute(process.execPath, ['--check', files[0].file], { timeout: 10000 });
      } catch {
        fail(400, 'The variant has a JavaScript syntax error. Ask the assistant to fix it first.');
      }
      const original = await code(this.project.directory, record.name, true);
      const currentRevision = revision(original);
      let lastApplied = null;
      try {
        lastApplied = JSON.parse((await read(this.root, `current-${record.name}.json`)).data);
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw error;
        }
      }
      if (body.currentRevision !== currentRevision
        || (currentRevision !== record.baseRevision && currentRevision !== lastApplied?.revision)) {
        fail(409, 'The local block changed since this variant was created. Your code was not overwritten. Create a new variant from the latest code.');
      }
      for (const [index, file] of original.entries()) {
        const temporary = `${file.file}.studio-${randomUUID()}`;
        staged.push(temporary);
        // eslint-disable-next-line no-await-in-loop
        if (files[index].data !== null) {
          // eslint-disable-next-line no-await-in-loop
          await fs.writeFile(temporary, files[index].data, { mode: file.mode, flag: 'wx' });
        }
      }
      const changed = [];
      try {
        // Recheck after staging so an edit made during syntax validation is not lost.
        if (revision(await code(this.project.directory, record.name, true)) !== currentRevision) {
          fail(409, 'The local block changed during finalization. Reload before trying again.');
        }
        for (const [index, file] of original.entries()) {
          // eslint-disable-next-line no-await-in-loop
          if (files[index].data === null) {
            // eslint-disable-next-line no-await-in-loop
            await fs.unlink(file.file).catch((error) => {
              if (error.code !== 'ENOENT') {
                throw error;
              }
            });
          } else {
            // eslint-disable-next-line no-await-in-loop
            await fs.rename(staged[index], file.file);
          }
          changed.push(file);
        }
        if (source === 'files') {
          record.status = 'applied';
        }
        const applied = {
          id, source, revision: revision(files), at: new Date().toISOString(),
        };
        record.history = [...(record.history || []), applied];
        await this.store(record);
        await writeJSON(this.root, `current-${record.name}.json`, applied);
      } catch (error) {
        await Promise.all(changed.map((file) => (file.data === null
          ? fs.unlink(file.file) : fs.writeFile(file.file, file.data, { mode: file.mode }))));
        throw error;
      }
      return { id, name: record.name, status: record.status };
    } finally {
      await Promise.all(staged.map((file) => fs.unlink(file).catch(() => {})));
      this.busy = false;
    }
  }
}
