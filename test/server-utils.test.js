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
/* eslint-env mocha */
import assert from 'assert';
import fse from 'fs-extra';
import net from 'net';
import path from 'path';
import RequestContext from '../src/server/RequestContext.js';
import utils from '../src/server/utils.js';
import { createTestRoot } from './utils.js';

describe('Utils Test', () => {
  describe('Request context', () => {
    const TESTS = [
      {
        url: '/', path: '/index.html', resourcePath: '/index', selector: '', extension: 'html',
      },
      {
        url: '/content', path: '/content.html', resourcePath: '/content', selector: '', extension: 'html',
      },
      {
        url: '/content/', path: '/content/index.html', resourcePath: '/content/index', selector: '', extension: 'html',
      },
      {
        url: '/content/index.html', path: '/content/index.html', resourcePath: '/content/index', selector: '', extension: 'html',
      },
      {
        url: '/content/index.foo.html', path: '/content/index.foo.html', resourcePath: '/content/index', selector: 'foo', extension: 'html',
      },
      {
        url: '/docs/index.foo.html',
        path: '/docs/index.foo.html',
        resourcePath: '/docs/index',
        selector: 'foo',
        extension: 'html',
        relPath: '/docs/index.foo.html',
      },
      {
        url: '/content/index.foo.html',
        path: '/content/index.foo.html',
        resourcePath: '/content/index',
        selector: 'foo',
        extension: 'html',
        query: {
          p1: '1',
          p2: true,
        },
        headers: {
          h1: '1',
        },
        expectedJson: {
          extension: 'html',
          headers: {
            h1: '1',
          },
          method: 'GET',
          params: {
            p1: '1',
            p2: true,
          },
          path: '/content/index.foo.html',
          queryString: '',
          resourcePath: '/docs/content/index',
          selector: 'foo',
          url: '/content/index.foo.html',
        },
      },
      {
        url: '/content/index.post.html?a=1&b=2',
        valid: true,
        path: '/content/index.post.html',
        resourcePath: '/content/index',
        selector: 'post',
        extension: 'html',
        method: 'POST',
        body: {
          content: {
            body: 'Test',
          },
        },
        expectedJson: {
          extension: 'html',
          headers: {},
          params: {},
          method: 'POST',
          path: '/content/index.post.html',
          queryString: '?a=1&b=2',
          resourcePath: '/content/index',
          selector: 'post',
          url: '/content/index.post.html?a=1&b=2',
          body: {
            content: {
              body: 'Test',
            },
          },
        },
      },
    ];

    TESTS.forEach((t) => {
      it(`parses ${t.url} correctly`, () => {
        const mockReq = {
          url: t.url,
          query: t.query,
          headers: t.headers,
          body: t.body || undefined,
          method: t.method || undefined,
          originalUrl: t.url,
          protocol: 'http',
          get: (key) => (key === 'host' ? 'localhost' : ''),
        };
        const p = new RequestContext(mockReq, t.config || {});
        assert.equal(p.url, t.url);
        assert.equal(p.path, t.path, 'path');
        assert.equal(p.resourcePath, t.resourcePath, 'resourcePath');
        assert.equal(p.selector, t.selector, 'selector');
        assert.equal(p.extension, t.extension, 'extension');
        assert.equal(p.relPath, t.relPath || t.path, 'relPath');
        assert.deepEqual(p.params, t.query || {}, 'params');
        assert.deepEqual(p.headers, t.headers || {}, 'headers');
      });
    });
  });

  describe('Random chars', () => {
    it('generates a random string of the desired length', () => {
      const generated = {};
      for (let i = 0; i < 32; i += 1) {
        const s = utils.randomChars(i);
        assert.equal(s.length, i);
        assert.ok(!generated[s]);
        generated[s] = true;
      }
    });

    it('generates a random hex string of the desired length', () => {
      const generated = {};
      for (let i = 0; i < 32; i += 1) {
        const s = utils.randomChars(i, true);
        if (i > 0) {
          assert.ok(/^[0-9a-f]+$/.test(s));
        }
        assert.equal(s.length, i);
        assert.ok(!generated[s]);
        generated[s] = true;
      }
    });
  });

  describe('Port Check', () => {
    it('detects an occupied port', (done) => {
      const srv = net.createServer().listen();
      srv.on('listening', async () => {
        const inUse = await utils.checkPortInUse(srv.address().port);
        assert.ok(inUse);
        srv.close();
      });
      srv.on('close', async () => {
        done();
      });
    });

    it('detects a free port', (done) => {
      const srv = net.createServer().listen();
      let port = -1;
      srv.on('listening', async () => {
        // eslint-disable-next-line
        port = srv.address().port;
        srv.close();
      });
      srv.on('close', async () => {
        const inUse = await utils.checkPortInUse(port);
        assert.ok(!inUse);
        done();
      });
    });

    it('gives an error for illegal port', async () => {
      try {
        await utils.checkPortInUse(-1);
      } catch (e) {
        // node 8 and node 10 have different errors ....
        assert.ok(e.toString().indexOf('should be >= 0 and < 65536') > 0 // node 8
          || e.toString().indexOf('should be > 0 and < 65536') > 0); // node 10
      }
    });

    it('gives an error for port not available', async () => {
      try {
        await utils.checkPortInUse(0);
      } catch (e) {
        assert.ok(e.toString().startsWith('Error: connect EADDRNOTAVAIL'));
      }
    });
  });

  describe('Cache', () => {
    it('compute path for cache', () => {
      assert.equal(utils.computePathForCache('https://www.sample.com/', '/target/'), path.resolve('/target', 'index.html'));
      assert.equal(utils.computePathForCache('https://www.sample.com/folder/', '/target/'), path.resolve('/target/folder', 'index.html'));
      assert.equal(utils.computePathForCache('https://www.sample.com/index.html', '/target/'), path.resolve('/target', 'index.html'));
      assert.equal(utils.computePathForCache('https://www.sample.com/folder/index.html', '/target/'), path.resolve('/target', 'folder/index.html'));
      assert.equal(utils.computePathForCache('https://www.sample.com/script.js', '/target/'), path.resolve('/target', 'script.js'));
      assert.equal(utils.computePathForCache('https://www.sample.com/page.html?foo=bar&baz=qux', '/target/'), path.resolve('/target', 'page!foo=bar&baz=qux.html'));
      assert.equal(utils.computePathForCache('https://www.sample.com/noext?foo=bar&baz=qux', '/target/'), path.resolve('/target', 'noext!foo=bar&baz=qux'));
    });

    it('compute different path for cache if query string', () => {
      const l1 = utils.computePathForCache('https://www.sample.com/page.html?query=query+getMegaMenu{categoryList{uid+name+children{uid+include_in_menu+name+position+url_path+children{uid+include_in_menu+name+position+url_path+children{uid+include_in_menu+name+position+url_path+__typename}__typename}__typename}__typename}}&operationName=getMegaMenu&variables={}', '/target/with/several/folders');
      const l2 = utils.computePathForCache('https://www.sample.com/page.html?query=query+getMegaMenu{categoryList{uid+name+children{uid+include_in_menu+name+position+url_path+children{uid+include_in_menu+name+position+url_path+children{uid+include_in_menu+name+position+url_path+__typename}__typename}__typename}__typename}}&operationName=getMegaMenu&variable={}', '/target/with/several/folders');
      const l3 = utils.computePathForCache('https://www.sample.com/page.html?query=query+getMegaMenu{}', '/target/with/several/folders');
      const l4 = utils.computePathForCache('https://www.sample.com/page.html', '/target/with/several/folders');
      assert.notEqual(l1, l2);
      assert.notEqual(l1, l3);
      assert.notEqual(l1, l4);
      assert.notEqual(l2, l3);
      assert.notEqual(l2, l4);
      assert.notEqual(l3, l4);
    });

    it('compute a path for cache if long name', () => {
      // should never happen, but who knows...
      const l1 = utils.computePathForCache('https://www.sample.com/page_with_a_really_really_long_name_page_with_a_really_really_long_name_page_with_a_really_really_long_name_page_with_a_really_really_long_name_page_with_a_really_really_long_name_page_with_a_really_really_long_name_page_with_a_really_really_long_name_page_with_a_really_really_long_name_page_with_a_really_really_long_name.html?query=query+getMegaMenu{categoryList{uid+name+children{uid+include_in_menu+name+position+url_path+children{uid+include_in_menu+name+position+url_path+children{uid+include_in_menu+name+position+url_path+__typename}__typename}__typename}__typename}}&operationName=getMegaMenu&variables={}', '/target/with/several/folders');
      assert.ok(l1);
      assert.ok(l1.substring(l1.lastIndexOf('/')).length < 255);
    });

    const test = async (url, req) => {
      const testRoot = await createTestRoot();

      await utils.writeToCache(url, testRoot, req, console);
      const read = await utils.getFromCache(url, testRoot, console);

      assert.ok(!!read, 'Could read from cache');
      assert.equal(read.status, req.status);
      assert.equal(read.body, req.body.toString());
      assert.deepStrictEqual(read.headers, req.headers);

      await fse.remove(testRoot);
    };

    it('caches an extensionless page alongside its children and directory index', async () => {
      const root = await createTestRoot();
      const urls = ['/blog', '/blog/post', '/blog/'].map((p) => `https://www.sample.com${p}`);
      try {
        for (const url of urls) {
          // eslint-disable-next-line no-await-in-loop
          await utils.writeToCache(url, root, { body: url, headers: {}, status: 200 }, console);
        }
        const reads = urls.map((url) => utils.getFromCache(url, root, console));
        const entries = await Promise.all(reads);
        assert.deepStrictEqual(entries.map((entry) => entry.body.toString()), urls);
      } finally {
        await fse.remove(root);
      }
    });

    it('write and read cache', async () => {
      await test('https://www.sample.com/index.html', {
        body: '<html><body>Hello World</body></html>',
        headers: {
          'Content-Type': 'text/html',
        },
        status: 200,
      });

      await test('https://www.sample.com/folder/page?foo=bar&baz=qux', {
        body: '{ "p": "Hello World" }',
        headers: {
          'Content-Type': 'application/json',
        },
        status: 200,
      });

      await test('https://www.sample.com/target/with/several/folders/page?query=query+getMegaMenu{categoryList{uid+name+children{uid+include_in_menu+name+position+url_path+children{uid+include_in_menu+name+position+url_path+children{uid+include_in_menu+name+position+url_path+__typename}__typename}__typename}__typename}}&operationName=getMegaMenu&variables={}', {
        body: '{ "p": "Long query string" }',
        headers: {
          'Content-Type': 'application/json',
        },
        status: 200,
      });

      await test('https://www.sample.com/not-found', {
        body: '',
        headers: {
          'Content-Type': 'application/json',
        },
        status: 404,
      });
    });
  });

  describe('URL Rewrite', () => {
    function test(html, expected) {
      const actual = utils.rewriteUrl(Buffer.from(html), 'https://www.example.com').toString('utf-8');
      assert.strictEqual(actual, expected);
    }

    it('replaces host in src', () => {
      test('<img src="https://www.example.com/foo.png">', '<img src="/foo.png">');
    });

    it('replaces host in src (single quotes)', () => {
      test("<img src = 'https://www.example.com/foo.png' width='200'>", "<img src='/foo.png' width='200'>");
    });

    it('replaces host in href', () => {
      test('<a href="https://www.example.com">', '<a href="/">');
    });

    it('replaces host in href with slash', () => {
      test('<a href="https://www.example.com/">', '<a href="/">');
    });

    it('replaces host in href', () => {
      test('<a href="https://www.example.com">', '<a href="/">');
    });

    it('does proper matching', () => {
      test('<a href="https://www.example.comm">', '<a href="https://www.example.comm">');
    });

    it('does not replace host in query params', () => {
      test('<a href="https://facebook.com?u=https://www.example.com">', '<a href="https://facebook.com?u=https://www.example.com">');
    });

    it('does not replace the host in text', () => {
      test('<a href="https://www.example.com">https://www.example.com</a>', '<a href="/">https://www.example.com</a>');
    });
  });

  describe('extractMainContent', () => {
    it('extracts children of <main> from a full document', () => {
      const html = '<html><head><title>Test</title></head><body><header></header><main><div>hello</div></main><footer></footer></body></html>';
      assert.strictEqual(utils.extractMainContent(html), '<div>hello</div>');
    });

    it('returns empty string for an empty <main>', () => {
      const html = '<html><head></head><body><main></main></body></html>';
      assert.strictEqual(utils.extractMainContent(html), '');
    });

    it('returns the original html when no <main> is present', () => {
      const html = '<html><head></head><body><div>no main here</div></body></html>';
      assert.strictEqual(utils.extractMainContent(html), html);
    });

    it('preserves nested markup inside <main>', () => {
      const html = '<html><head></head><body><main><div><p><a href="/about">About</a></p></div><ul><li>item</li></ul></main></body></html>';
      assert.strictEqual(utils.extractMainContent(html), '<div><p><a href="/about">About</a></p></div><ul><li>item</li></ul>');
    });

    it('preserves whitespace-only text content inside <main>', () => {
      const html = '<html><head></head><body><main>  \n  </main></body></html>';
      assert.strictEqual(utils.extractMainContent(html), '  \n  ');
    });
  });

  describe('extractMetadataBlock', () => {
    const block = (rows, attrs = 'class="metadata"') => `<div ${attrs}>${rows.map(([k, v]) => `<div><div>${k}</div><div>${v}</div></div>`).join('')}</div>`;

    it('extracts a block at the end of a content section (importer output)', () => {
      const html = `<div><h1>Example post</h1>\n<p>First paragraph.</p>\n${block([['Title', 'Example post'], ['Template', 'blog-post'], ['Date', '2013-08-28']])}</div>`;
      assert.deepStrictEqual(utils.extractMetadataBlock(html), {
        content: '<div><h1>Example post</h1>\n<p>First paragraph.</p>\n</div>',
        metadata: { title: 'Example post', template: 'blog-post', date: '2013-08-28' },
      });
    });

    it('extracts a block that directly follows another block in the same section', () => {
      const html = `<div><div class="page-title"><div><div><h1>Home</h1></div></div></div>${block([['Title', 'Home']])}</div>\n<div><p>Next</p></div>`;
      assert.deepStrictEqual(utils.extractMetadataBlock(html), {
        content: '<div><div class="page-title"><div><div><h1>Home</h1></div></div></div></div>\n<div><p>Next</p></div>',
        metadata: { title: 'Home' },
      });
    });

    it('removes the whole section when the block is alone in it', () => {
      const html = `<div><p>Content</p></div>\n<div>\n  ${block([['title', 'T']])}\n</div>\n<div><p>After</p></div>`;
      assert.deepStrictEqual(utils.extractMetadataBlock(html), {
        content: '<div><p>Content</p></div>\n\n<div><p>After</p></div>',
        metadata: { title: 'T' },
      });
      assert.strictEqual(utils.extractMetadataBlock(`<main>${html}</main>`).content, '<main><div><p>Content</p></div>\n\n<div><p>After</p></div></main>');
    });

    it('matches a block with extra classes and attributes', () => {
      const html = `<div id="s1">${block([['title', 'T']], 'class="metadata foo" data-x="1"')}</div><p>x</p>`;
      assert.deepStrictEqual(utils.extractMetadataBlock(html), {
        content: '<p>x</p>',
        metadata: { title: 'T' },
      });
    });

    it('normalizes names like the html pipeline', () => {
      const html = `<div>${block([['Title', 'a'], ['Footer Variant', 'b'], ['title:suffix', 'c'], ['hreflang-en-US', 'd'], ['\n  Template\n', 'e']])}</div>`;
      assert.deepStrictEqual(utils.extractMetadataBlock(html).metadata, {
        title: 'a', 'footer-variant': 'b', 'title:suffix': 'c', 'hreflang:en-US': 'd', template: 'e',
      });
    });

    it('reads pretty-printed rows and skips rows without a name', () => {
      const html = `<div>
  <div class="metadata">
    <div>
      <div>title</div>
      <div><strong>John</strong> <em>Doe</em></div>
    </div>
    <div>
      <div>image</div>
      <div><picture><img src="/media.png" alt="alt text"></picture></div>
    </div>
    <div><div></div><div>no name</div></div>
  </div>
</div>`;
      assert.deepStrictEqual(utils.extractMetadataBlock(html), {
        content: '',
        metadata: { title: 'John Doe', image: '/media.png' },
      });
    });

    it('decodes entities once and keeps CRLF content as authored', () => {
      const html = `<div><p>a</p>\r\n${block([['image', '<img src="/a.png?w=1&amp;h=2">']])}\r\n</div>\r\n<div><p>b</p></div>`;
      assert.deepStrictEqual(utils.extractMetadataBlock(html), {
        content: '<div><p>a</p>\r\n\r\n</div>\r\n<div><p>b</p></div>',
        metadata: { image: '/a.png?w=1&h=2' },
      });
    });

    it('only removes the block when it is alone inside another block', () => {
      const html = `<div><div class="columns"><div><div>${block([['title', 'T']])}</div><div>right</div></div></div></div>`;
      assert.deepStrictEqual(utils.extractMetadataBlock(html), {
        content: '<div><div class="columns"><div><div></div><div>right</div></div></div></div>',
        metadata: { title: 'T' },
      });
    });

    it('leaves a malformed block untouched', () => {
      [
        // missing </div>: the parser would put the following sections inside the block
        '<div><h1>Hello</h1></div>\n<div><div class="metadata"><div><div>title</div><div>T</div></div>\n<div><p>Important</p><p>content</p></div>',
        // a row that is not a name/value pair
        '<div><div class="metadata"><div><div>title</div><div>T</div></div><div><div>oops</div></div></div></div>',
      ].forEach((html) => {
        assert.deepStrictEqual(utils.extractMetadataBlock(html), { content: html, metadata: {} });
      });
    });

    it('returns the input unchanged when there is no metadata block', () => {
      const html = `<div><p>Hello</p>${block([['style', 'dark']], 'class="section-metadata"')}</div>`;
      const result = utils.extractMetadataBlock(html);
      assert.strictEqual(result.content, html);
      assert.deepStrictEqual(result.metadata, {});
    });

    it('only uses and removes the first metadata block', () => {
      const second = block([['title', 'second']]);
      const html = `<div>${block([['title', 'first']])}</div><div><p>x</p>${second}</div>`;
      assert.deepStrictEqual(utils.extractMetadataBlock(html), {
        content: `<div><p>x</p>${second}</div>`,
        metadata: { title: 'first' },
      });
    });
  });

  describe('rewriteDaContentImageUrls', () => {
    it('rewrites content.da.live image src to the site preview domain', () => {
      const html = '<img src="https://content.da.live/bar/foo/media_123.png">';
      assert.strictEqual(
        utils.rewriteDaContentImageUrls(html, 'bar', 'foo'),
        '<img src="https://main--foo--bar.preview.da.live/media_123.png">',
      );
    });

    it('rewrites multiple occurrences', () => {
      const html = '<img src="https://content.da.live/bar/foo/a.png">'
        + '<img src="https://content.da.live/bar/foo/b.png">';
      assert.strictEqual(
        utils.rewriteDaContentImageUrls(html, 'bar', 'foo'),
        '<img src="https://main--foo--bar.preview.da.live/a.png">'
        + '<img src="https://main--foo--bar.preview.da.live/b.png">',
      );
    });

    it('does not rewrite urls for a different org/site', () => {
      const html = '<img src="https://content.da.live/other/site/media_123.png">';
      assert.strictEqual(
        utils.rewriteDaContentImageUrls(html, 'bar', 'foo'),
        html,
      );
    });

    it('returns html unchanged when org or site is missing', () => {
      const html = '<img src="https://content.da.live/bar/foo/media_123.png">';
      assert.strictEqual(utils.rewriteDaContentImageUrls(html, '', 'foo'), html);
      assert.strictEqual(utils.rewriteDaContentImageUrls(html, 'bar', ''), html);
    });
  });

  describe('findDaPreviewProbePath', () => {
    const previewOrigin = 'https://main--foo--bar.preview.da.live';

    it('finds the path of an asset served from the preview origin', () => {
      const html = `<img src="${previewOrigin}/.index/photo-abc123.png" alt="">`;
      assert.strictEqual(utils.findDaPreviewProbePath(html, previewOrigin), '/.index/photo-abc123.png');
    });

    it('stops at the closing quote', () => {
      const html = `<source srcset="${previewOrigin}/.index/photo.png" media="(min-width: 600px)">`;
      assert.strictEqual(utils.findDaPreviewProbePath(html, previewOrigin), '/.index/photo.png');
    });

    it('defaults to / when no asset path is found', () => {
      const html = '<p>no preview links here</p>';
      assert.strictEqual(utils.findDaPreviewProbePath(html, previewOrigin), '/');
    });
  });

  describe('injectDaContentAuthScript', () => {
    const options = {
      previewOrigin: 'https://main--foo--bar.preview.da.live',
      probePath: '/.index/photo-abc123.png',
      clientId: 'darkalley',
      scope: 'AdobeID,openid',
    };

    it('injects the config and auth bootstrap script before </head>', () => {
      const html = '<html><head><title>Test</title></head><body></body></html>';
      const out = utils.injectDaContentAuthScript(html, options);
      assert.ok(out.includes('<script>window.DaContentAuthConfig={'));
      assert.ok(out.includes('"previewOrigin":"https://main--foo--bar.preview.da.live"'));
      assert.ok(out.includes('"probePath":"/.index/photo-abc123.png"'));
      assert.ok(out.includes('"clientId":"darkalley"'));
      assert.ok(out.includes('<script src="/__internal__/da-content-auth.js">'));
      assert.ok(out.indexOf('DaContentAuthConfig') < out.indexOf('</head>'));
    });

    it('returns html unchanged when there is no </head>', () => {
      const html = '<body>no head here</body>';
      assert.strictEqual(utils.injectDaContentAuthScript(html, options), html);
    });

    it('reuses the page CSP nonce on injected scripts', () => {
      const html = '<html><head><script nonce="aem" src="/scripts/aem.js"></script></head><body></body></html>';
      const out = utils.injectDaContentAuthScript(html, options);
      assert.ok(out.includes('<script nonce="aem">window.DaContentAuthConfig='));
      assert.ok(out.includes('<script nonce="aem" src="/__internal__/da-content-auth.js">'));
    });
  });

  describe('serveDaContentAuthScript', () => {
    it('serves the bootstrap script source as javascript', () => {
      const headers = {};
      let sent;
      const res = {
        set: (key, value) => { headers[key] = value; },
        send: (body) => { sent = body; },
      };
      utils.serveDaContentAuthScript(res);
      assert.strictEqual(headers['content-type'], 'application/javascript');
      assert.ok(sent.includes('DaContentAuthConfig'));
      assert.ok(sent.includes('imslib.min.js'));
    });
  });
});
