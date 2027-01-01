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
import assert from 'assert/strict';
import { PassThrough } from 'stream';
import { serve } from '../src/server/StudioAgentMcp.js';

describe('Studio MCP transport', () => {
  it('advertises tools and carries authenticated calls and real failures across stdio', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const requests = [];
    const lines = await serve({
      input,
      output,
      endpoint: 'http://127.0.0.1:12345/.aem/cli/studio/agent/tools',
      token: 'private-session',
      request: async (url, options) => {
        assert.equal(options.headers['x-aem-studio-token'], 'private-session');
        assert.equal(url.hostname, '127.0.0.1');
        const call = JSON.parse(options.body);
        requests.push(call);
        return {
          ok: call.name !== 'publish_page',
          json: async () => (call.name === 'publish_page'
            ? { message: 'The author cancelled.' } : { page: '/about', saved: true }),
        };
      },
    });
    const call = async (id, method, params = {}) => {
      const result = new Promise((resolve) => {
        output.once('data', (data) => resolve(JSON.parse(data)));
      });
      input.write(`${JSON.stringify({
        jsonrpc: '2.0', id, method, params,
      })}\n`);
      return result;
    };
    try {
      assert.equal((await call(1, 'initialize')).result.serverInfo.name, 'aem-studio');
      const listing = await call(2, 'tools/list');
      assert(listing.result.tools.some(({ name }) => name === 'get_context'));
      assert(listing.result.tools.some(({ name }) => name === 'insert_block'));
      assert(!JSON.stringify(listing).includes('private-session'));
      const saved = await call(3, 'tools/call', { name: 'save_page', arguments: {} });
      assert.equal(saved.result.isError, false);
      assert.deepEqual(JSON.parse(saved.result.content[0].text), { page: '/about', saved: true });
      const denied = await call(4, 'tools/call', { name: 'publish_page', arguments: {} });
      assert.equal(denied.result.isError, true);
      assert.match(denied.result.content[0].text, /author cancelled/);
      assert.deepEqual(requests.map(({ name }) => name), ['save_page', 'publish_page']);
    } finally {
      lines.close();
      input.destroy();
      output.destroy();
    }
  });

  it('refuses unauthenticated or remote endpoints', async () => {
    await assert.rejects(serve({
      endpoint: 'https://example.com/.aem/cli/studio/agent/tools', token: 'token',
    }), /authenticated loopback/);
    await assert.rejects(serve({
      endpoint: 'http://127.0.0.1/.aem/cli/studio/agent/tools', token: '',
    }), /authenticated loopback/);
  });
});
