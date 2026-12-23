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

/* eslint-env mocha */
import assert from 'assert';
import path from 'path';
import esmock from 'esmock';
import fse from 'fs-extra';
import { makeLogger } from './content-test-utils.js';
import {
  DEFAULT_DA_IMS_CLIENT_ID,
  DEFAULT_DA_IMS_ORIGIN,
  DEFAULT_DA_IMS_SCOPE,
  resolveDaImsClientId,
  resolveDaImsOrigin,
  resolveDaImsScope,
  resolveDaTokenFile,
} from '../../src/content/da-auth.js';

const TEST_PROJECT_DIR = '/tmp/test-da-project';

describe('getValidToken', () => {
  it('returns override token immediately without reading stored token', async () => {
    let fseCalled = false;
    const { getValidToken } = await esmock('../../src/content/da-auth.js', {
      'fs-extra': {
        ...fse,
        pathExists: async () => {
          fseCalled = true;
          return false;
        },
      },
    });
    const log = makeLogger();
    const result = await getValidToken(log, 'my-explicit-token', TEST_PROJECT_DIR);
    assert.strictEqual(result, 'my-explicit-token');
    assert.strictEqual(fseCalled, false);
  });

  it('returns stored access token when valid', async () => {
    const tokenData = {
      access_token: 'stored-token',
      expires_at: Date.now() + 60_000 * 10,
    };
    const { getValidToken } = await esmock('../../src/content/da-auth.js', {
      'fs-extra': {
        ...fse,
        pathExists: async () => true,
        readJson: async () => tokenData,
      },
    });

    const log = makeLogger();
    const result = await getValidToken(log, undefined, TEST_PROJECT_DIR);
    assert.strictEqual(result, 'stored-token');
  });

  [null, { access_token: 'expired', expires_at: 1 }].forEach((stored) => {
    it(`never opens a browser or callback server with ${stored ? 'expired' : 'missing'} noninteractive credentials`, async () => {
      let opened = false;
      const { getValidToken } = await esmock('../../src/content/da-auth.js', {
        'fs-extra': {
          ...fse,
          pathExists: async () => !!stored,
          readJson: async () => stored,
        },
        open: async () => {
          opened = true;
        },
        'node:http': {
          default: {
            createServer() {
              throw Error('A callback server must not start');
            },
          },
        },
      });
      await assert.rejects(getValidToken(makeLogger(), undefined, TEST_PROJECT_DIR, {
        interactive: false,
      }), { status: 401 });
      assert.equal(opened, false);
    });
  });

  // Mock http so no real socket is bound and no real 5-minute timeout timer is
  // started (the real waitForToken() callback server would otherwise leak an
  // open handle/timer past the end of the test, delaying the whole suite's exit).
  // When listen() is called, simulate the /token request firing immediately.
  // Also stub ensureGitIgnored, since it's covered by its own dedicated test below
  // and would otherwise try to write a real .gitignore under TEST_PROJECT_DIR.
  const mockHttp = {
    'node:http': {
      default: {
        createServer: (reqHandler) => {
          const mockServer = {
            listen: () => {
              setImmediate(() => {
                const fakeReq = { url: '/token?access_token=test-token&expires_in=3600' };
                const fakeRes = { writeHead: () => {}, end: () => {} };
                reqHandler(fakeReq, fakeRes);
              });
            },
            close: () => {},
            on: () => {},
          };
          return mockServer;
        },
      },
    },
    '../../src/content/content-git.js': {
      ensureGitIgnored: async () => {},
    },
  };

  it('logs expiry message and calls login when stored token is expired', async () => {
    const tokenData = {
      access_token: 'old-token',
      expires_at: Date.now() - 1000,
    };
    const { getValidToken } = await esmock('../../src/content/da-auth.js', {
      'fs-extra': {
        ...fse,
        pathExists: async () => true,
        readJson: async () => tokenData,
        ensureDir: async () => {},
        writeJson: async () => {},
      },
      open: async () => {},
      ...mockHttp,
    });
    const log = makeLogger();
    const result = await getValidToken(log, undefined, TEST_PROJECT_DIR);
    assert.strictEqual(result, 'test-token');
    const msgs = log.logs.map((l) => l.msg).join(' ');
    assert.ok(msgs.includes('expired'));
  });

  it('proceeds to login when no stored token file exists', async () => {
    const { getValidToken } = await esmock('../../src/content/da-auth.js', {
      'fs-extra': {
        ...fse,
        pathExists: async () => false,
        ensureDir: async () => {},
        writeJson: async () => {},
      },
      open: async () => {},
      ...mockHttp,
    });
    const log = makeLogger();
    const result = await getValidToken(log, undefined, TEST_PROJECT_DIR);
    assert.strictEqual(result, 'test-token');
  });

  it('treats stored token without expires_at as expired', async () => {
    const tokenData = { access_token: 'legacy-token' };
    const { getValidToken } = await esmock('../../src/content/da-auth.js', {
      'fs-extra': {
        ...fse,
        pathExists: async () => true,
        readJson: async () => tokenData,
        ensureDir: async () => {},
        writeJson: async () => {},
      },
      open: async () => {},
      ...mockHttp,
    });
    const log = makeLogger();
    const result = await getValidToken(log, undefined, TEST_PROJECT_DIR);
    assert.strictEqual(result, 'test-token');
    const msgs = log.logs.map((l) => l.msg).join(' ');
    assert.ok(msgs.includes('expired'));
  });

  it('calls ensureGitIgnored with the token file path after login', async () => {
    let gitIgnoredEntry;
    // Mock http so no real socket is bound (avoids EADDRINUSE from other tests)
    // When listen() is called, simulate the /token request firing immediately.
    const { getValidToken } = await esmock('../../src/content/da-auth.js', {
      'node:http': {
        default: {
          createServer: (reqHandler) => {
            const mockServer = {
              listen: () => {
                setImmediate(() => {
                  const fakeReq = { url: '/token?access_token=test-token&expires_in=3600' };
                  const fakeRes = { writeHead: () => {}, end: () => {} };
                  reqHandler(fakeReq, fakeRes);
                });
              },
              close: () => {},
              on: () => {},
            };
            return mockServer;
          },
        },
      },
      'fs-extra': {
        ...fse,
        pathExists: async () => false,
        ensureDir: async () => {},
        writeJson: async () => {},
      },
      '../../src/content/content-git.js': {
        ensureGitIgnored: async (_dir, entry) => {
          gitIgnoredEntry = entry;
        },
      },
      open: async () => {},
    });
    const log = makeLogger();
    await getValidToken(log, undefined, TEST_PROJECT_DIR);
    assert.strictEqual(gitIgnoredEntry, path.join('.hlx', '.da-token*.json'));
  });

  it('reads token file from the content directory', async () => {
    const tokenData = {
      access_token: 'valid-token',
      expires_at: Date.now() + 3_600_000,
    };
    let readPath;
    const { getValidToken } = await esmock('../../src/content/da-auth.js', {
      'fs-extra': {
        ...fse,
        pathExists: async (p) => {
          readPath = p;
          return true;
        },
        readJson: async () => tokenData,
      },
    });
    const log = makeLogger();
    await getValidToken(log, undefined, TEST_PROJECT_DIR);
    assert.strictEqual(readPath, path.join(TEST_PROJECT_DIR, '.hlx', '.da-token.json'));
  });
});

const DA_ENV_VARS = ['AEM_DA_ADMIN', 'AEM_DA_IMS_ORIGIN', 'AEM_DA_IMS_CLIENT_ID', 'AEM_DA_IMS_SCOPE'];

/** Clears the DA environment variables for a test and restores them afterwards. */
function withCleanDaEnv() {
  let saved;
  beforeEach(() => {
    saved = Object.fromEntries(DA_ENV_VARS.map((name) => [name, process.env[name]]));
    DA_ENV_VARS.forEach((name) => delete process.env[name]);
  });
  afterEach(() => {
    DA_ENV_VARS.forEach((name) => {
      if (saved[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[name];
      }
    });
  });
}

describe('IMS configuration', () => {
  withCleanDaEnv();

  it('defaults to the prod IMS origin, client and scope', () => {
    assert.strictEqual(resolveDaImsOrigin(), 'https://ims-na1.adobelogin.com');
    assert.strictEqual(resolveDaImsOrigin(), DEFAULT_DA_IMS_ORIGIN);
    assert.strictEqual(resolveDaImsClientId(), 'darkalley');
    assert.strictEqual(resolveDaImsClientId(), DEFAULT_DA_IMS_CLIENT_ID);
    assert.strictEqual(resolveDaImsScope(), DEFAULT_DA_IMS_SCOPE);
    assert.ok(resolveDaImsScope().includes('AdobeID'));
  });

  it('uses AEM_DA_IMS_ORIGIN when set, without a trailing slash', () => {
    process.env.AEM_DA_IMS_ORIGIN = 'https://ims.example.com/';
    assert.strictEqual(resolveDaImsOrigin(), 'https://ims.example.com');
  });

  it('uses AEM_DA_IMS_CLIENT_ID when set', () => {
    process.env.AEM_DA_IMS_CLIENT_ID = 'other-client';
    assert.strictEqual(resolveDaImsClientId(), 'other-client');
  });

  it('uses AEM_DA_IMS_SCOPE when set', () => {
    process.env.AEM_DA_IMS_SCOPE = 'AdobeID,openid';
    assert.strictEqual(resolveDaImsScope(), 'AdobeID,openid');
  });

  it('ignores empty environment values', () => {
    process.env.AEM_DA_IMS_ORIGIN = '  ';
    process.env.AEM_DA_IMS_CLIENT_ID = '';
    process.env.AEM_DA_IMS_SCOPE = ' ';
    assert.strictEqual(resolveDaImsOrigin(), DEFAULT_DA_IMS_ORIGIN);
    assert.strictEqual(resolveDaImsClientId(), DEFAULT_DA_IMS_CLIENT_ID);
    assert.strictEqual(resolveDaImsScope(), DEFAULT_DA_IMS_SCOPE);
  });

  it('builds the authorize url from the resolved values', async () => {
    process.env.AEM_DA_IMS_ORIGIN = 'https://ims.example.com';
    process.env.AEM_DA_IMS_CLIENT_ID = 'other-client';
    process.env.AEM_DA_IMS_SCOPE = 'AdobeID,openid';
    const { startDaLoginRedirect } = await esmock('../../src/content/da-auth.js', {
      'node:http': {
        default: {
          createServer: () => ({ listen: () => {}, close: () => {}, on: () => {} }),
        },
      },
    });
    const parsed = new URL(startDaLoginRedirect('http://127.0.0.1:54321/index.html'));
    assert.strictEqual(parsed.origin, 'https://ims.example.com');
    assert.strictEqual(parsed.searchParams.get('client_id'), 'other-client');
    assert.strictEqual(parsed.searchParams.get('scope'), 'AdobeID,openid');
  });
});

describe('resolveDaTokenFile', () => {
  withCleanDaEnv();

  it('keeps the unchanged prod token file when no host is configured', () => {
    assert.strictEqual(resolveDaTokenFile(), path.join('.hlx', '.da-token.json'));
  });

  it('keeps the unchanged prod token file for the default admin host', () => {
    process.env.AEM_DA_ADMIN = 'https://admin.da.live';
    assert.strictEqual(resolveDaTokenFile(), path.join('.hlx', '.da-token.json'));
  });

  it('appends the env label for another admin host', () => {
    process.env.AEM_DA_ADMIN = 'https://stage-admin.example.com';
    assert.strictEqual(resolveDaTokenFile(), path.join('.hlx', '.da-token-stage.json'));
  });

  it('prefers an explicit host over the environment', () => {
    process.env.AEM_DA_ADMIN = 'https://stage-admin.example.com';
    assert.strictEqual(
      resolveDaTokenFile('https://qa-admin.example.com'),
      path.join('.hlx', '.da-token-qa.json'),
    );
  });

  it('reads the per-env token file in getValidToken', async () => {
    process.env.AEM_DA_ADMIN = 'https://stage-admin.example.com';
    let readPath;
    const { getValidToken } = await esmock('../../src/content/da-auth.js', {
      'fs-extra': {
        ...fse,
        pathExists: async (p) => {
          readPath = p;
          return true;
        },
        readJson: async () => ({ access_token: 'valid', expires_at: Date.now() + 3_600_000 }),
      },
    });
    await getValidToken(makeLogger(), undefined, TEST_PROJECT_DIR);
    assert.strictEqual(readPath, path.join(TEST_PROJECT_DIR, '.hlx', '.da-token-stage.json'));
  });
});

describe('startDaLoginRedirect', () => {
  it('returns the fixed :9898 callback as redirect_uri, regardless of the return url\'s own port', async () => {
    // Mock http so no real socket is bound, and simulate an immediate /token
    // callback so the internal 5-minute timeout timer gets cleared right away
    // instead of leaking a handle for 5 minutes past the end of the test.
    const { startDaLoginRedirect } = await esmock('../../src/content/da-auth.js', {
      'node:http': {
        default: {
          createServer: (reqHandler) => ({
            listen: () => {
              setImmediate(() => {
                const fakeReq = { url: '/token?access_token=test-token&expires_in=3600' };
                const fakeRes = { writeHead: () => {}, end: () => {} };
                reqHandler(fakeReq, fakeRes);
              });
            },
            close: () => {},
            on: () => {},
          }),
        },
      },
    });
    const authUrl = startDaLoginRedirect('http://127.0.0.1:54321/index.html');
    const parsed = new URL(authUrl);
    assert.strictEqual(parsed.origin, 'https://ims-na1.adobelogin.com');
    assert.strictEqual(parsed.searchParams.get('response_type'), 'token');
    assert.strictEqual(parsed.searchParams.get('client_id'), 'darkalley');
    assert.strictEqual(parsed.searchParams.get('redirect_uri'), 'http://localhost:9898/callback');
  });
});
