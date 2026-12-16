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
import fs from 'fs';
import fse from 'fs-extra';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execute = promisify(execFile);
export const studioHome = () => path.resolve(process.env.AEM_STUDIO_HOME || path.join(os.homedir(), '.aem', 'aem-studio'));
export const projectId = (directory) => crypto.createHash('sha256').update(directory).digest('hex');
const canonical = (directory) => {
  try {
    return fs.realpathSync(directory);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return path.resolve(directory);
    }
    throw error;
  }
};

export function workspaceDirectory(directory) {
  return path.join(studioHome(), 'workspaces', projectId(canonical(directory)));
}

function validateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw Error('Studio storage must use real directories, not symbolic links.');
  }
}

export function contentDirectory(directory) {
  const root = workspaceDirectory(directory);
  const metadata = path.join(root, 'project.json');
  if (!fs.existsSync(metadata)) {
    return path.join(directory, 'content');
  }
  [path.dirname(studioHome()), studioHome(), path.dirname(root), root]
    .forEach(validateDirectory);
  const stat = fs.lstatSync(metadata);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536
    || JSON.parse(fs.readFileSync(metadata, 'utf8')).directory !== canonical(directory)) {
    throw Error('Invalid Studio workspace metadata. Local files have not been changed.');
  }
  return path.join(root, 'content');
}

export function stateDirectory(directory) {
  return path.dirname(contentDirectory(directory));
}

async function privateDirectory(directory) {
  await fs.promises.mkdir(directory, { mode: 0o700 }).catch((error) => {
    if (error.code !== 'EEXIST') {
      throw error;
    }
  });
  validateDirectory(directory);
}

export async function initializeWorkspace(directory) {
  const code = await fs.promises.realpath(directory);
  const workspace = workspaceDirectory(code);
  const folders = [path.dirname(studioHome()), studioHome(), path.dirname(workspace), workspace];
  for (const folder of folders) {
    // eslint-disable-next-line no-await-in-loop
    await privateDirectory(folder);
  }
  const lock = path.join(workspace, '.migration-lock');
  let handle;
  try {
    handle = await fs.promises.open(lock, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw Error('This Studio workspace is already being opened. Retry when migration finishes.');
    }
    throw error;
  }
  try {
    const metadata = path.join(workspace, 'project.json');
    if (fs.existsSync(metadata)) {
      contentDirectory(code);
    }
    const legacy = path.join(code, 'content');
    const destination = path.join(workspace, 'content');
    const existing = await fs.promises.lstat(legacy).catch((error) => {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    });
    if (existing) {
      validateDirectory(legacy);
      if (fs.existsSync(destination)) {
        throw Error('Content exists in both the code repository and Studio workspace. Reconcile the folders before opening; neither has been overwritten.');
      }
      const { stdout } = await execute('git', ['ls-files', '-z', '--', 'content'], { cwd: code });
      if (stdout) {
        throw Error('The code repository tracks content/. Move tracked content out of Git before migrating it to Studio; no files have been changed.');
      }
      try {
        await fs.promises.rename(legacy, destination);
      } catch (error) {
        if (error.code !== 'EXDEV') {
          throw error;
        }
        await fse.move(legacy, destination, { overwrite: false });
      }
    }
    if (!fs.existsSync(metadata)) {
      const temporary = path.join(workspace, `.project-${crypto.randomBytes(8).toString('hex')}.tmp`);
      try {
        await fs.promises.writeFile(temporary, `${JSON.stringify({
          id: projectId(code), name: path.basename(code), directory: code,
        }, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
        await fs.promises.rename(temporary, metadata);
      } finally {
        await fs.promises.unlink(temporary).catch(() => {});
      }
    }
    return destination;
  } finally {
    await handle.close();
    await fs.promises.unlink(lock);
  }
}
