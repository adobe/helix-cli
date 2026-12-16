/*
 * Copyright 2018 Adobe. All rights reserved.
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
import { getOrCreateLogger } from './log-common.js';
import { getSiteTokenFromFile } from './config/config-utils.js';

export default function up({ studio = false } = {}) {
  let executor;
  return {
    set executor(value) {
      executor = value;
    },
    command: studio ? 'studio [directory]' : 'up',
    description: studio ? 'Open AEM Studio for local authoring' : 'Run a AEM development server',
    builder: (yargs) => {
      yargs
        .option('open', {
          describe: 'Open a browser window at specified path',
          type: 'string',
          defaultDescription: '/ (Studio when --studio is enabled)',
        })
        .option('no-open', {
          // negation of the open option (resets open default)
          // see https://github.com/yargs/yargs/blob/master/docs/tricks.md#negating-boolean-arguments
          alias: 'noOpen',
          describe: 'Disable automatic opening of browser window',
          type: 'boolean',
        })
        .option('livereload', {
          describe: 'Enable automatic reloading of modified sources in browser.',
          type: 'boolean',
          default: true,
        })
        .option('studio', {
          describe: 'Enable the local content Studio (loopback addresses only)',
          type: 'boolean',
          default: studio,
          hidden: studio,
        })
        .option('new', {
          describe: `Create a new EDS project and open Studio (${studio ? '' : 'requires --studio; '}default folder: my-aem-site)`,
          type: 'string',
        })
        .option('import-content', {
          alias: 'importContent',
          describe: `Import missing sitemap pages into content/ without overwriting local edits${studio ? '' : ' (requires --studio)'}`,
          type: 'boolean',
          default: false,
        })
        .option('local', {
          describe: 'Serve local content and code without a Git remote or content origin',
          type: 'boolean',
          default: false,
        })
        .option('no-livereload', {
          // negation of the livereload option (resets open default)
          // see https://github.com/yargs/yargs/blob/master/docs/tricks.md#negating-boolean-arguments
          alias: 'noLiveReload',
          describe: 'Disable live-reload',
          type: 'boolean',
        })
        .option('port', {
          describe: 'Start development server on port',
          type: 'int',
          default: studio ? 0 : undefined,
          defaultDescription: studio ? 'an available local port' : '3000 (branch-derived in Git worktrees)',
        })
        .option('site-token', {
          alias: 'siteToken',
          describe: 'Site token to be used by the cli to access the website',
          type: 'string',
        })
        .option('addr', {
          describe: 'Bind development server on addr. use * to bind to any address and allow external connections.',
          type: 'string',
          default: '127.0.0.1',
        })
        .option('tls-cert', {
          alias: 'tlsCert',
          describe: 'File location for your .pem file for local TLS support',
          type: 'string',
          default: undefined,
        })
        .option('tls-key', {
          alias: 'tlsKey',
          describe: 'File location for your .key file for local TLS support',
          type: 'string',
          default: undefined,
        })
        .option('stop-other', {
          alias: 'stopOther',
          describe: 'Stop other AEM CLI running on the above port',
          type: 'boolean',
          default: !studio,
        })
        .option('print-index', {
          alias: 'printIndex',
          describe: 'Prints the indexed records for the current page.',
          type: 'boolean',
          default: false,
        })
        .group(['port', 'addr', 'stop-other', 'tls-cert', 'tls-key'], 'Server options')
        .option('url', {
          alias: ['pagesUrl', 'pages-url'],
          describe: 'The origin url to fetch content from.',
          type: 'string',
        })
        .option('alpha-cache', {
          alias: 'alphaCache',
          describe: 'Path to local folder to cache the responses (note: this is an alpha feature, it may be removed without notice)',
          type: 'string',
        })
        .group(['url', 'livereload', 'no-livereload', 'open', 'no-open', 'print-index', 'cache', 'forward-browser-logs'], 'AEM Options')
        .option('allow-insecure', {
          alias: 'allowInsecure',
          describe: 'Whether to allow insecure requests to the server',
          type: 'boolean',
          default: false,
        })
        .option('cookies', {
          describe: 'Proxy all cookies in requests. By default, only the hlx-auth-token cookie is proxied.',
          type: 'boolean',
          default: false,
        })
        .option('forward-browser-logs', {
          alias: 'forwardBrowserLogs',
          describe: 'Forward browser console logs to terminal',
          type: 'boolean',
          default: false,
        })
        .option('html-folder', {
          alias: 'htmlFolder',
          describe: 'Serve HTML files from this folder without extensions. Defaults to serving at /FOLDER.',
          type: 'string',
        })
        .option('html-mount', {
          alias: 'htmlMount',
          describe: 'URL path where html-folder files are served (e.g., / for root). Defaults to /FOLDER.',
          type: 'string',
        })
        .option('prefer-plain-html', {
          alias: 'preferPlainHtml',
          describe: 'When --html-folder is set, prefer <stem>.plain.html over <stem>.html if both exist.',
          type: 'boolean',
          default: false,
        })

        .help();
      if (studio) {
        yargs
          .positional('directory', {
            describe: 'Existing EDS project folder (defaults to the current folder)',
            type: 'string',
          })
          .example('$0 studio', 'Open the current project or the Local sites dashboard')
          .example('$0 studio /path/to/my-site', 'Open a project without changing folders')
          .example('$0 studio --new my-site', 'Create a new project and open Studio');
      }
    },
    handler: async (argv) => {
      if (!executor) {
        // eslint-disable-next-line global-require
        const UpCommand = (await import('./up.cmd.js')).default; // lazy load the handler to speed up execution time
        executor = new UpCommand(getOrCreateLogger(argv));
      }
      const studioEnabled = studio || argv.studio;
      const directory = studio && argv.directory ? path.resolve(argv.directory) : process.cwd();
      if (studio && argv.directory) {
        executor.withDirectory(directory);
      }
      if (studio) {
        executor.withStudioLauncherFallback(!argv.directory);
      }

      await executor
        .withHttpPort(argv.port)
        .withBindAddr(argv.addr)
        // only open  browser window when executable is `aem`
        // this prevents the window to be opened during integration tests
        .withOpen(path.basename(argv.$0) === 'aem'
          ? argv.open ?? (studioEnabled ? '/.aem/cli/studio?path=/' : '/')
          : false)
        .withTLS(argv.tlsKey, argv.tlsCert)
        .withLiveReload(argv.livereload)
        .withForwardBrowserLogs(argv.forwardBrowserLogs)
        .withSiteToken(argv.siteToken
          || (argv.new === undefined ? await getSiteTokenFromFile(directory) : null))
        .withUrl(argv.url)
        .withPrintIndex(argv.printIndex)
        .withAllowInsecure(argv.allowInsecure)
        .withKill(argv.stopOther)
        .withCache(argv.alphaCache)
        .withCookies(argv.cookies)
        .withHtmlFolder(argv.htmlFolder)
        .withHtmlMount(argv.htmlMount)
        .withPreferPlainHtml(argv.preferPlainHtml)
        .withStudio(studioEnabled)
        .withNew(argv.new)
        .withImportContent(argv.importContent)
        .withLocal(argv.local)
        .run();
    },
  };
}
