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
import { realpath } from 'fs/promises';
import { pathToFileURL } from 'url';
import { containedPath } from '../local-files.js';

/**
 * Prepare explicit local-app links, never launch an application on the server.
 * Use the same change-set, credential and symlink guards as saved code comparisons.
 */
export default async function localEditors(changes, file) {
  if (typeof file !== 'string'
    || [...file].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
    throw Object.assign(new Error('Choose a changed code file.'), { status: 400 });
  }
  const state = await changes.code();
  const selected = [...state.files, ...(state.pendingFiles || [])]
    .find((entry) => entry.path === file);
  if (!selected) {
    throw Object.assign(new Error('This file is not in the current code change set.'), { status: 404 });
  }
  if (selected.status === 'deleted' || await changes.local(changes.directory, file) === null) {
    throw Object.assign(new Error('Deleted files cannot be opened in a local editor.'), { status: 409 });
  }
  const root = await realpath(changes.directory);
  const resolved = await realpath(containedPath(root, file));
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw Object.assign(new Error('Choose a file inside this project.'), { status: 403 });
  }
  const encoded = pathToFileURL(resolved).pathname;
  return {
    path: file,
    editors: [
      { name: 'VS Code', url: `vscode://file${encoded}` },
      { name: 'Cursor', url: `cursor://file${encoded}` },
      { name: 'Zed', url: `zed://file${encoded}` },
    ],
  };
}
