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
import UpCommand from '../up.cmd.js';
import CreateCommand from '../create.cmd.js';

const log = {
  info() {}, warn() {}, error() {}, debug() {},
};
let command;
let stopping = false;
async function stop() {
  if (stopping) {
    return;
  }
  stopping = true;
  await command?.stop().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('disconnect', stop);
process.once('message', async ({ directory: target, source, create }) => {
  try {
    if (create) {
      await new CreateCommand(log)
        .withDirectory(path.dirname(target))
        .withTarget(path.basename(target))
        .withStarterContent(!source)
        .run();
      process.send?.({ type: 'created' });
    }
    const directory = await fs.realpath(target);
    command = new UpCommand(log)
      .withDirectory(directory)
      .withStudio(true)
      .withHttpPort(0)
      .withBindAddr('127.0.0.1')
      .withKill(false)
      .withLiveReload(false)
      .withOpen(false);
    if (source) {
      command.withUrl(source);
    } else {
      command.withLocal(true);
    }
    await command.run();
    const { server } = command.project;
    process.send?.({
      type: 'ready',
      url: `${server.scheme}://127.0.0.1:${server.port}/.aem/cli/studio`,
    });
  } catch (error) {
    process.send?.({ type: 'error', message: `${error.message} Project files have been kept.` }, stop);
  }
});
