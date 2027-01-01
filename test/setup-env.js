/*
 * Copyright 2021 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import os from 'os';
import { resetContext } from '../src/fetch-utils.js';

const studioDirectory = fs.mkdtempSync(resolve(os.tmpdir(), 'aem-studio-tests-'));
const previousStudioHome = process.env.AEM_STUDIO_HOME;
process.env.AEM_STUDIO_HOME = studioDirectory;

// eslint-disable-next-line no-underscore-dangle
global.__rootdir = resolve(fileURLToPath(import.meta.url), '..', '..');

// eslint-disable-next-line import/prefer-default-export
export const mochaHooks = {
  async afterAll() {
    // ensure keep-alive fetch contexts (and their sockets) don't keep the
    // process alive after the test suite has finished.
    await resetContext();
    if (previousStudioHome === undefined) {
      delete process.env.AEM_STUDIO_HOME;
    } else {
      process.env.AEM_STUDIO_HOME = previousStudioHome;
    }
    fs.rmSync(studioDirectory, { recursive: true, force: true });
  },
};
