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
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { execFile } from 'child_process';
import { AbstractCommand } from './abstract.cmd.js';
import pkgJson from './package.cjs';
import { CONTENT_DIR } from './content/content-shared.js';

const exec = promisify(execFile);
export const BOILERPLATE_REF = '9a904130e124feebeee199f35eddb8fc8931488e';
const CLI_ROOT = fileURLToPath(new URL('../', import.meta.url));
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * Writes starter pages into <directory>/content, or into an explicit content folder such as
 * a Studio workspace. Studio moves <directory>/content into its workspace on first open.
 */
export async function writeStarterContent(
  directory,
  name,
  target = path.join(directory, CONTENT_DIR),
) {
  const title = escape(name);
  const pages = {
    'index.html': `<body><main><div><h1>${title}</h1><p>Your new Edge Delivery Services site. Open Studio to edit this page.</p></div><div><div class="cards"><div><div><h2>Build with blocks</h2><p>Use the Studio block picker to add project and collection blocks.</p></div></div></div></div></main></body>`,
    'about.html': '<body><main><div><h1>About</h1><p>Tell your visitors about your project.</p></div></main></body>',
    'nav.html': `<body><main><div><p><a href="/">${title}</a></p></div><div><ul><li><a href="/">Home</a></li><li><a href="/about">About</a></li></ul></div><div></div></main></body>`,
    'footer.html': `<body><main><div><p>${title} - built with Edge Delivery Services.</p></div></main></body>`,
  };
  await fs.mkdir(target, { recursive: true });
  await Promise.all(Object.entries(pages).map(([file, html]) => fs.writeFile(path.join(target, file), `${html}\n`, { flag: 'wx' })));
}

export default class CreateCommand extends AbstractCommand {
  withStarterContent(value) {
    this.starterContent = value;
    return this;
  }

  withTarget(target) {
    this.target = target;
    return this;
  }

  async run() {
    const target = path.resolve(this.directory, this.target);
    try {
      await fs.lstat(target);
      throw Error(`Directory already exists: ${target}. Choose a new directory.`);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
    const parent = path.dirname(target);
    await fs.mkdir(parent, { recursive: true });
    const temporary = await fs.mkdtemp(path.join(parent, '.aem-create-'));
    const template = path.join(temporary, 'template');
    try {
      this.log.info('Downloading the official Adobe AEM boilerplate...');
      await exec('git', ['clone', '--quiet', '--no-checkout', '--depth=1', 'https://github.com/adobe/aem-boilerplate.git', template]);
      await exec('git', ['-C', template, 'fetch', '--quiet', '--depth=1', 'origin', BOILERPLATE_REF]);
      await exec('git', ['-C', template, 'checkout', '--quiet', '--detach', BOILERPLATE_REF]);
      await fs.rm(path.join(template, '.git'), { recursive: true, force: true });
      const manifestPath = path.join(template, 'package.json');
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      const name = path.basename(target).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'eds-site';
      manifest.name = name;
      manifest.scripts = {
        ...manifest.scripts,
        dev: 'aem up --local',
        studio: 'aem up --studio',
      };
      // Link a source checkout while developing the CLI; published releases use npm normally.
      const sourceCheckout = await fs.lstat(path.join(CLI_ROOT, '.git')).then(() => true, () => false);
      manifest.devDependencies = {
        ...manifest.devDependencies,
        '@adobe/aem-cli': sourceCheckout ? `file:${CLI_ROOT}` : `^${pkgJson.version}`,
      };
      await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      await fs.unlink(path.join(template, 'package-lock.json')).catch((error) => {
        if (error.code !== 'ENOENT') {
          throw error;
        }
      });
      if (this.starterContent !== false) {
        await writeStarterContent(template, path.basename(target));
      }
      await fs.appendFile(path.join(template, '.gitignore'), '\n.env\n.env.*\n');
      await fs.appendFile(path.join(template, '.hlxignore'), `\n${CONTENT_DIR}/**\n`);
      const intro = `# ${name}\n\nCreated from adobe/aem-boilerplate at ${BOILERPLATE_REF}.\n\n`
        + '## Local development\n\nWith the CLI that created this project available as `aem`:\n\n'
        + '```sh\naem up --studio\n```\n\n'
        + 'Studio keeps local content in `~/.aem/aem-studio/workspaces/`, separate from this code repository.\n'
        + 'Existing `content/` is migrated on first open. No dependency install is needed to start Studio.\n'
        + 'For npm scripts and development tools, run `npm install`, then `npm run studio`.\n'
        + '`npm run dev` opens the site without Studio.\n'
        + 'No GitHub repository, authoring connection or published site is created automatically.\n'
        + 'After connecting GitHub and EDS, use `aem up` without `--local` for the normal origin proxy.\n\n';
      await fs.writeFile(path.join(template, 'README.md'), `${intro}${await fs.readFile(path.join(template, 'README.md'), 'utf8')}`);
      await fs.mkdir(target);
      await Promise.all((await fs.readdir(template)).map((entry) => fs.cp(
        path.join(template, entry),
        path.join(target, entry),
        { recursive: true, force: false, errorOnExist: true },
      )));
      await exec('git', ['init', '--quiet', '--initial-branch=main', target]);
      this.log.info(`Created EDS project in ${target}`);
      this.log.info(`Open Studio: cd ${JSON.stringify(target)} && aem up --studio`);
      this.log.info('For npm scripts and development tools, run npm install first.');
      return target;
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  }
}
