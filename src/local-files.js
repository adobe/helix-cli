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
import fs, { constants } from 'fs';
import path from 'path';

export function containedPath(root, ...parts) {
  const base = path.resolve(root);
  const target = path.resolve(base, ...parts);
  const relative = path.relative(base, target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw Object.assign(Error('Choose a path inside the local project or storage directory.'), { status: 403 });
  }
  return target;
}

function validate(stat, before, limit) {
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw Object.assign(Error('Choose a regular file, not a symbolic link.'), { status: 403 });
  }
  if (stat.size > limit) {
    throw Object.assign(Error('The local file exceeds its size limit.'), { status: 413 });
  }
  if (before && (stat.dev !== before.dev || stat.ino !== before.ino)) {
    throw Object.assign(Error('The local file changed while opening it. Retry the operation.'), { status: 409 });
  }
}

const flags = constants.O_RDONLY + (constants.O_NOFOLLOW || 0)
  + (constants.O_NONBLOCK || 0);

// Keep the inode check for platforms without O_NOFOLLOW; size checks and reads use one descriptor.
export async function readLocalFile(file, limit = Infinity) {
  const before = await fs.promises.lstat(file);
  validate(before, null, limit);
  const handle = await fs.promises.open(file, flags);
  try {
    const stat = await handle.stat();
    validate(stat, before, limit);
    const data = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < data.length) {
      // eslint-disable-next-line no-await-in-loop
      const { bytesRead } = await handle.read(data, length, data.length - length, length);
      if (!bytesRead) {
        break;
      }
      length += bytesRead;
    }
    const latest = await handle.stat();
    if (length !== stat.size || latest.size !== stat.size || latest.mtimeMs !== stat.mtimeMs) {
      throw Object.assign(Error('The local file changed while reading it. Retry the operation.'), { status: 409 });
    }
    return { data: data.subarray(0, length), stat };
  } finally {
    await handle.close();
  }
}

export function readLocalFileSync(file, limit = Infinity) {
  const before = fs.lstatSync(file);
  validate(before, null, limit);
  const descriptor = fs.openSync(file, flags);
  try {
    const stat = fs.fstatSync(descriptor);
    validate(stat, before, limit);
    const data = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < data.length) {
      const bytesRead = fs.readSync(descriptor, data, length, data.length - length, length);
      if (!bytesRead) {
        break;
      }
      length += bytesRead;
    }
    const latest = fs.fstatSync(descriptor);
    if (length !== stat.size || latest.size !== stat.size || latest.mtimeMs !== stat.mtimeMs) {
      throw Object.assign(Error('The local file changed while reading it. Retry the operation.'), { status: 409 });
    }
    return { data: data.subarray(0, length), stat };
  } finally {
    fs.closeSync(descriptor);
  }
}
