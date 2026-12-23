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
import http from 'http';
import path from 'path';
import fse from 'fs-extra';
import open from 'open';
import { ensureGitIgnored } from './content-git.js';
import { resolveDaEnvLabel, DEFAULT_DA_ENV_LABEL } from './da-api.js';
import { stateDirectory } from './studio-workspace.js';

/** Default IMS origin. */
export const DEFAULT_DA_IMS_ORIGIN = 'https://ims-na1.adobelogin.com';
/** Shared with da-live's own IMS client (see da-live/scripts/scripts.js). */
export const DEFAULT_DA_IMS_CLIENT_ID = 'darkalley';
/** Default IMS scope. */
export const DEFAULT_DA_IMS_SCOPE = 'ab.manage,AdobeID,gnav,openid,org.read,read_organizations,session,aem.frontend.all,additional_info.ownerOrg,additional_info.projectedProductContext,account_cluster.read';
const CALLBACK_PORT = 9898;
const REDIRECT_URI = `http://localhost:${CALLBACK_PORT}/callback`;

/**
 * Reads an environment variable, falling back to the given default when it is unset or empty.
 * @param {string} name variable name
 * @param {string} fallback default value
 * @returns {string}
 */
function fromEnv(name, fallback) {
  return (process.env[name] ?? '').trim() || fallback;
}

/**
 * Resolves the IMS origin to use: the `AEM_DA_IMS_ORIGIN` environment variable,
 * then {@link DEFAULT_DA_IMS_ORIGIN}.
 * @returns {string} IMS origin without a trailing slash
 */
export function resolveDaImsOrigin() {
  return fromEnv('AEM_DA_IMS_ORIGIN', DEFAULT_DA_IMS_ORIGIN).replace(/\/+$/, '');
}

/**
 * Resolves the IMS client id to use: the `AEM_DA_IMS_CLIENT_ID` environment variable,
 * then {@link DEFAULT_DA_IMS_CLIENT_ID}.
 * @returns {string}
 */
export function resolveDaImsClientId() {
  return fromEnv('AEM_DA_IMS_CLIENT_ID', DEFAULT_DA_IMS_CLIENT_ID);
}

/**
 * Resolves the IMS scope to use: the `AEM_DA_IMS_SCOPE` environment variable,
 * then {@link DEFAULT_DA_IMS_SCOPE}.
 * @returns {string}
 */
export function resolveDaImsScope() {
  return fromEnv('AEM_DA_IMS_SCOPE', DEFAULT_DA_IMS_SCOPE);
}

/** Git ignore entry covering the token file of every environment. */
export const DA_TOKEN_IGNORE_ENTRY = path.join('.hlx', '.da-token*.json');

/**
 * Token file stored in the project's .hlx folder, alongside the site token, one per
 * environment: the default environment keeps the plain `.hlx/.da-token.json` name, and
 * every other environment gets its label appended, so their tokens never clobber each other.
 *
 * @param {string} [daAdmin] explicit admin host, overriding the environment
 * @returns {string} token file path relative to the project directory
 */
export function resolveDaTokenFile(daAdmin) {
  const label = resolveDaEnvLabel(daAdmin);
  const name = label === DEFAULT_DA_ENV_LABEL ? '.da-token.json' : `.da-token-${label}.json`;
  return path.join('.hlx', name);
}

// ─── Token storage ───────────────────────────────────────────────────────────

async function loadStoredToken(tokenFile) {
  if (!await fse.pathExists(tokenFile)) {
    return null;
  }
  try {
    return await fse.readJson(tokenFile);
  } catch {
    return null;
  }
}

/**
 * Saves the DA token to the project's .hlx folder and ensures the file is git-ignored,
 * following the same pattern as saveSiteTokenToFile in config-utils.js.
 * @param {string} projectDir
 * @param {object} tokenData
 */
async function saveDaTokenToFile(projectDir, tokenData) {
  const tokenFile = path.join(projectDir, resolveDaTokenFile());
  await fse.ensureDir(path.dirname(tokenFile));
  await fse.writeJson(tokenFile, tokenData, { spaces: 2 });

  await ensureGitIgnored(projectDir, DA_TOKEN_IGNORE_ENTRY);
}

// ─── Token validity ──────────────────────────────────────────────────────────

function isTokenExpired(stored) {
  if (stored.expires_at) {
    // 60 second early buffer for clock skew
    return Date.now() >= (stored.expires_at - 60_000);
  }
  // legacy stored tokens without expires_at — treat as expired
  return true;
}

// ─── OAuth flow ──────────────────────────────────────────────────────────────

/**
 * Starts a local HTTP server that handles the implicit flow callback.
 *
 * IMS redirects to http://localhost:{port}/callback#access_token=TOKEN
 * The fragment never reaches the server, so /callback serves a tiny HTML page
 * that reads the fragment via JS and forwards the token to /token, then
 * redirects the browser on success — to `finalRedirectUrl` (with the token appended
 * as a URL fragment) when given, otherwise to https://tools.aem.live/cli/logged-in.
 *
 * @param {string} [finalRedirectUrl] where to send the browser after login,
 *   used by the `aem up` dev-server login flow to return to the page that
 *   triggered it. Omitted for the CLI's own `content clone`/`content push` login.
 * @returns {Promise<{token: string, expiresIn: number|null}>}
 */
function waitForToken(finalRedirectUrl) {
  return new Promise((resolve, reject) => {
    let timeout;
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://localhost:${CALLBACK_PORT}`);

      // Step 1: IMS lands here with the token in the fragment.
      // Serve a page that extracts it and calls /token.
      if (url.pathname === '/callback') {
        const finalizeJs = finalRedirectUrl
          ? "window.location.href = loggedInUrl + '#access_token=' + encodeURIComponent(token) + (expiresIn ? '&expires_in=' + encodeURIComponent(expiresIn) : '');"
          : 'window.location.href = loggedInUrl;';
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<!DOCTYPE html><html><head><title>Logging in...</title></head><body>
<script>
  const p = new URLSearchParams(window.location.hash.substring(1));
  const token = p.get('access_token');
  const expiresIn = p.get('expires_in');
  const error = p.get('error');
  const dest = token
    ? '/token?access_token=' + encodeURIComponent(token) + (expiresIn ? '&expires_in=' + encodeURIComponent(expiresIn) : '')
    : '/token?error=' + encodeURIComponent(error || 'unknown');
  const loggedInUrl = ${JSON.stringify(finalRedirectUrl || 'https://tools.aem.live/cli/logged-in')};
  if (!token) {
    fetch(dest);
    document.body.innerHTML = '<h2>Login failed.</h2>';
    const errP = document.createElement('p');
    errP.textContent = error || 'Unknown error';
    document.body.appendChild(errP);
  } else {
    fetch(dest)
      .then(() => { ${finalizeJs} })
      .catch(() => {
        document.body.innerHTML = '<h2>Login failed.</h2><p>Could not complete login.</p>';
      });
  }
</script></body></html>`);
        return;
      }

      // Step 2: the page above calls /token with the token as a query param.
      if (url.pathname === '/token') {
        const token = url.searchParams.get('access_token');
        const expiresIn = url.searchParams.get('expires_in');
        const error = url.searchParams.get('error');
        res.writeHead(200);
        res.end();
        clearTimeout(timeout);
        server.close();
        if (token) {
          resolve({ token, expiresIn: expiresIn ? parseInt(expiresIn, 10) : null });
        } else {
          reject(new Error(`Login failed: ${error || 'unknown error'}`));
        }
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.listen(CALLBACK_PORT, 'localhost');
    server.on('error', (err) => reject(new Error(`Could not start callback server on port ${CALLBACK_PORT}: ${err.message}`)));

    timeout = setTimeout(() => {
      server.close();
      reject(new Error('Login timed out (5 minutes). Please try again.'));
    }, 5 * 60 * 1000);
  });
}

/**
 * Runs the implicit OAuth login flow.
 * @param {object} log
 * @param {string} projectDir
 * @returns {Promise<string>} access token
 */
async function login(log, projectDir) {
  const params = new URLSearchParams({
    response_type: 'token',
    client_id: resolveDaImsClientId(),
    scope: resolveDaImsScope(),
    redirect_uri: REDIRECT_URI,
    prompt: 'login',
    profile_filter: false,
  });
  const authUrl = `${resolveDaImsOrigin()}/ims/authorize/v2?${params}`;

  log.info('Opening browser for da.live login...');
  log.info(`If the browser does not open automatically, visit:\n  ${authUrl}\n`);
  log.info('Waiting for login to complete...');

  await open(authUrl);

  const { token, expiresIn } = await waitForToken();

  await saveDaTokenToFile(projectDir, {
    access_token: token,
    expires_at: expiresIn ? Date.now() + (expiresIn * 1000) : null,
  });

  log.info(`Login successful. Token saved to ${path.join(projectDir, resolveDaTokenFile())}`);
  return token;
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Starts the IMS login flow for the `aem up` dev server: unlike {@link getValidToken},
 * this doesn't open a browser itself — the caller already has one open (the page that
 * needs auth). Returns the IMS authorize URL to redirect that page to; the browser
 * comes back to `finalRedirectUrl` with `#access_token=...` once login completes.
 *
 * The `darkalley` IMS client only allows `http://localhost:9898/callback` as a
 * redirect_uri (arbitrary localhost ports/paths are rejected), so the round trip
 * always passes through the fixed callback server before returning to the caller.
 *
 * @param {string} finalRedirectUrl page to send the browser back to after login
 * @returns {string} the IMS authorize URL to redirect the browser to
 */
export function startDaLoginRedirect(finalRedirectUrl) {
  const params = new URLSearchParams({
    response_type: 'token',
    client_id: resolveDaImsClientId(),
    scope: resolveDaImsScope(),
    redirect_uri: REDIRECT_URI,
    prompt: 'login',
    profile_filter: false,
  });
  // fire-and-forget: the callback server delivers the browser to finalRedirectUrl itself
  waitForToken(finalRedirectUrl).catch(() => {});
  return `${resolveDaImsOrigin()}/ims/authorize/v2?${params}`;
}

/**
 * Returns a valid da.live access token. Triggers browser login if needed.
 *
 * Priority:
 *  1. Caller-supplied token (--token flag) — used as-is, not persisted
 *  2. Stored token in the environment's token file (see {@link resolveDaTokenFile})
 *     that is still valid
 *  3. Full browser implicit login flow
 *
 * @param {object} log
 * @param {string} [override] token supplied via CLI --token flag
 * @param {string} projectDir project root directory (token stored in .hlx/ here)
 * @param {object} [options] authentication behavior
 * @param {boolean} [options.interactive=true] allow browser sign-in when no token is valid
 * @returns {Promise<string>} valid access token
 */
export async function getValidToken(log, override, projectDir, { interactive = true } = {}) {
  if (override) {
    return override;
  }

  const directory = stateDirectory(projectDir);
  const tokenFile = path.join(directory, resolveDaTokenFile());
  const stored = await loadStoredToken(tokenFile)
    || (directory !== projectDir
      ? await loadStoredToken(path.join(projectDir, resolveDaTokenFile())) : null);

  if (stored?.access_token && !isTokenExpired(stored)) {
    return stored.access_token;
  }

  if (!interactive) {
    throw Object.assign(new Error('DA API credentials are missing or expired. Configure AEM_DA_TOKEN on the Studio server or provide a valid cached DA token. Studio will not open a browser to authenticate.'), { status: 401 });
  }

  if (stored?.access_token) {
    log.info('Stored token has expired. Re-authenticating...');
  }

  return login(log, directory);
}
