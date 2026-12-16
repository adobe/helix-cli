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
import assert from 'assert';
import crypto from 'crypto';
import sinon from 'sinon';
import StudioEds from '../src/server/StudioEds.js';

describe('Explicit Studio EDS delivery', () => {
  let project;
  let changes;
  let service;
  let fetch;
  let body;
  const html = Buffer.from('<main>Saved and uploaded</main>');
  const response = (operation, status = 200) => new Response(JSON.stringify({
    [operation]: { status },
  }), { status });
  beforeEach(() => {
    project = { directory: '/project', proxyUrl: 'https://feature--eds-site--eds-org.aem.page/' };
    changes = {
      publishing: false,
      pages: { files: sinon.stub().resolves([{ path: '/', file: '/project/content/index.html' }]) },
      local: sinon.stub().resolves(html),
      content: sinon.stub().resolves({ destination: 'different-da-org/authoring', files: [] }),
      publishingToken: sinon.stub().resolves('cached-ims-token'),
    };
    service = new StudioEds(project, changes);
    fetch = sinon.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(response('preview'));
    fetch.onSecondCall().resolves(response('live'));
    body = { path: '/', revision: crypto.createHash('sha256').update(html).digest('hex') };
  });
  afterEach(() => sinon.restore());

  it('previews only the open page using the configured EDS identity and cached Adobe credentials', async () => {
    const result = await service.run('preview', body);
    assert.equal(fetch.callCount, 1);
    assert.equal(fetch.firstCall.args[0], 'https://admin.hlx.page/preview/eds-org/eds-site/feature/');
    assert.equal(fetch.firstCall.args[1].headers.authorization, 'Bearer cached-ims-token');
    assert.equal(fetch.firstCall.args[1].redirect, 'error');
    assert.equal(result.url, 'https://feature--eds-site--eds-org.aem.page/');
    assert.equal(changes.publishing, false);
  });

  it('links to the actual DA content destination rather than guessing it from the EDS repository', async () => {
    const status = await service.status('/');
    assert.equal(status.daUrl, 'https://da.live/#/different-da-org/authoring');
    assert.equal(status.org, 'eds-org');
    assert.equal(fetch.callCount, 0);
  });

  it('requires explicit live confirmation and refreshes preview before publishing', async () => {
    await assert.rejects(service.run('publish', body), { status: 400 });
    assert.equal(fetch.callCount, 0);
    const result = await service.run('publish', { ...body, confirm: true });
    assert.equal(fetch.callCount, 2);
    assert.match(fetch.secondCall.args[0], /\/live\/eds-org\/eds-site\/feature\/$/);
    assert.equal(result.url, 'https://feature--eds-site--eds-org.aem.live/');
  });

  it('refuses to infer EDS identity from a custom domain or DA destination', async () => {
    project.proxyUrl = 'https://www.example.com/';
    assert.equal(service.configuration().available, false);
    assert.equal(service.configuration().liveOrigin, 'https://www.example.com');
    await assert.rejects(service.run('preview', body), { status: 409 });
    assert.equal(fetch.callCount, 0);
    project.proxyUrl = 'https://user:password@www.example.com/';
    assert.equal(service.configuration().liveOrigin, undefined);
  });

  it('rejects unknown pages, wildcard paths and stale saved revisions without remote writes', async () => {
    await assert.rejects(service.run('preview', { ...body, path: '/*' }), { status: 400 });
    await assert.rejects(service.run('preview', { ...body, path: '/%2e%2e/private' }), { status: 400 });
    await assert.rejects(service.run('preview', { ...body, path: '/missing' }), { status: 404 });
    await assert.rejects(service.run('preview', { ...body, revision: 'old' }), { status: 409 });
    assert.equal(fetch.callCount, 0);
  });

  it('requires the current saved page to be pushed to DA, without blocking on other pages', async () => {
    changes.content.resolves({ destination: 'da/site', files: [{ path: 'index.html' }] });
    await assert.rejects(service.run('preview', body), /Push the saved changes/);
    assert.equal(fetch.callCount, 0);
    changes.content.resolves({ destination: 'da/site', files: [{ path: 'other.html' }] });
    await service.run('preview', body);
    assert.equal(fetch.callCount, 1);
  });

  it('never sends a live request when preview fails or local content changes during preview', async () => {
    fetch.onFirstCall().resolves(response('preview', 403));
    await assert.rejects(service.run('publish', { ...body, confirm: true }), { status: 403 });
    assert.equal(fetch.callCount, 1);
    assert.equal(changes.publishing, false);
    fetch.resetHistory();
    fetch.onFirstCall().resolves(response('preview'));
    changes.local.resetHistory();
    changes.local.onSecondCall().resolves(Buffer.from('External edit'));
    await assert.rejects(service.run('publish', { ...body, confirm: true }), /Preview was updated, but live publishing was not confirmed/);
    assert.equal(fetch.callCount, 1);
  });

  it('does not follow redirects or mistake a failed resource status for success', async () => {
    fetch.onFirstCall().resolves(new Response(JSON.stringify({ preview: { status: 404 } })));
    await assert.rejects(service.run('preview', body), { status: 502 });
    assert.equal(changes.publishing, false);
  });

  it('reports partial success when live fails and releases the shared publishing lock', async () => {
    fetch.onSecondCall().resolves(response('live', 500));
    await assert.rejects(service.run('publish', { ...body, confirm: true }), /Preview was updated, but live publishing was not confirmed/);
    assert.equal(changes.publishing, false);
  });

  it('serializes EDS requests with DA uploads and propagates missing credentials without opening a browser', async () => {
    changes.publishing = true;
    await assert.rejects(service.run('preview', body), { status: 409 });
    changes.publishing = false;
    changes.publishingToken.rejects(Object.assign(new Error('Sign in with Adobe.'), { status: 401 }));
    await assert.rejects(service.run('preview', body), { status: 401 });
    assert.equal(changes.publishing, false);
    assert.equal(fetch.callCount, 0);
  });
});
