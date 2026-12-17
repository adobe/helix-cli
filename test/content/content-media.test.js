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
import path from 'path';
import fs from 'fs-extra';
import {
  localMediaFile, mediaPath, mediaReferences, resolveDaContentOrigin, toDaHtml,
} from '../../src/content/content-media.js';
import { createTestRoot } from '../utils.js';

describe('DA media addresses', () => {
  it('resolves relative and root-relative media against the page', () => {
    assert.equal(mediaPath('./media_1.png', 'blog/post.html'), '/blog/media_1.png');
    assert.equal(mediaPath('media_1.png?width=750', '/blog/post.html'), '/blog/media_1.png');
    assert.equal(mediaPath('/media_1.png', 'blog/post.html'), '/media_1.png');
    assert.equal(mediaPath('../media_1.png', 'blog/post.html'), '/media_1.png');
    assert.equal(mediaPath('https://example.com/a.png', 'index.html'), null);
    assert.equal(mediaPath('//cdn.example.com/a.png', 'index.html'), null);
    assert.equal(mediaPath('data:image/png;base64,AAA', 'index.html'), null);
    assert.equal(mediaPath('#x', 'index.html'), null);
  });

  it('derives the DA content host from the admin host', () => {
    assert.equal(resolveDaContentOrigin('https://admin.da.live'), 'https://content.da.live');
    assert.equal(resolveDaContentOrigin('https://stage-admin.da.live'), 'https://stage-content.da.live');
    assert.equal(resolveDaContentOrigin('http://localhost:8787'), 'https://content.da.live');
  });

  it('rewrites only available img and source media, preserving everything else', async () => {
    const html = '<body><main><div><p><a href="/about">About</a></p>'
      + '<picture><source srcset="/media_1.jpg?width=750&format=webply" media="(min-width: 600px)">'
      + '<img src="/media_1.jpg?width=750&format=jpg" alt="One" loading="lazy"></picture>'
      + "<img src='./missing.png' alt=''><img src=\"https://example.com/x.png\"></div></main></body>";
    assert.deepEqual(mediaReferences(html, 'blog/post.html'), ['/media_1.jpg', '/blog/missing.png']);
    const result = await toDaHtml(html, {
      page: 'blog/post.html',
      org: 'org',
      site: 'site',
      daAdmin: 'https://admin.da.live',
      available: async (daPath) => daPath === '/media_1.jpg',
    });
    assert.equal(result, '<body><main><div><p><a href="/about">About</a></p>'
      + '<picture><source srcset="https://content.da.live/org/site/media_1.jpg" media="(min-width: 600px)">'
      + '<img src="https://content.da.live/org/site/media_1.jpg" alt="One" loading="lazy"></picture>'
      + "<img src='./missing.png' alt=''><img src=\"https://example.com/x.png\"></div></main></body>");
    const unchanged = await toDaHtml('<main><p>No media</p></main>', {
      page: 'index.html', org: 'org', site: 'site', available: async () => true,
    });
    assert.equal(unchanged, '<main><p>No media</p></main>');
  });

  it('keeps srcset descriptors', async () => {
    const result = await toDaHtml('<img srcset="./a.png 1x, https://x.test/b.png 2x">', {
      page: 'index.html', org: 'o', site: 's', available: async () => true,
    });
    assert.equal(result, '<img srcset="https://content.da.live/o/s/a.png 1x, https://x.test/b.png 2x">');
  });

  it('finds only regular local media files inside content/', async () => {
    const root = await createTestRoot();
    try {
      const content = path.join(root, 'content');
      await fs.outputFile(path.join(content, 'blog/media_1.png'), 'png');
      await fs.outputFile(path.join(root, 'outside.png'), 'png');
      await fs.symlink(path.join(root, 'outside.png'), path.join(content, 'link.png'));
      assert.equal(await localMediaFile(content, '/blog/media_1.png'), path.join(content, 'blog/media_1.png'));
      assert.equal(await localMediaFile(content, '/link.png'), null);
      assert.equal(await localMediaFile(content, '/missing.png'), null);
      assert.equal(await localMediaFile(content, '/blog'), null);
    } finally {
      await fs.remove(root);
    }
  });
});
