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
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';
import { renderMarkdown, lineDiff } from '../src/studio-markdown.js';
import {
  addRow, addColumn, removeColumn, blockInfo, setBlockInfo, rowsOf,
  columnCount, toTable, toDiv, isBlock, isSection, usesTables,
  sectionStyle, setSectionStyle, excerpt,
} from '../src/studio-model.js';
import pageChecks from '../src/studio-developer-checks.js';
import blockThumbnail from '../src/studio-block-thumbnails.js';
import { createSessionDialog } from '../src/studio-session.js';
import { hydrateIcons, initTooltips } from '../src/studio-icons.js';

const parse = (html) => new window.DOMParser().parseFromString(html, 'text/html');
const pause = () => new Promise((resolve) => {
  setTimeout(resolve, 20);
});

describe('Studio authored content model', () => {
  it('round-trips canonical and table blocks without losing rich cell content', () => {
    const doc = parse('<div><div class="cards featured"><div><div><p>Hello <a href="/news">news</a></p></div><div><img alt="View"></div></div></div></div>');
    const section = doc.body.firstElementChild;
    const block = section.firstElementChild;
    assert.isTrue(isSection(section));
    assert.isTrue(isBlock(block));
    assert.isFalse(isBlock(section));
    const table = toTable(block, doc);
    section.replaceChildren(table);
    assert.isTrue(usesTables(doc.body));
    assert.deepEqual(blockInfo(table), { name: 'cards', variants: ['featured'], form: 'table' });
    assert.strictEqual(toTable(table, doc), table);
    assert.equal(table.rows[0].cells[0].colSpan, 2);
    const extra = addRow(table);
    assert.equal(extra.cells.length, 2);
    assert.equal(extra.cells[0].textContent, 'New content');
    addColumn(table);
    assert.equal(columnCount(table), 3);
    assert.equal(table.rows[0].cells[0].colSpan, 3);
    assert.isTrue(removeColumn(table));
    assert.isTrue(removeColumn(table));
    assert.isFalse(removeColumn(table));
    setBlockInfo(table, 'promo-banner', []);
    assert.equal(table.rows[0].textContent, 'Promo Banner');
    const restored = toDiv(table, doc);
    assert.equal(restored.className, 'promo-banner');
    assert.equal(restored.querySelector('a').getAttribute('href'), '/news');
    assert.strictEqual(toDiv(restored, doc), restored);
    addRow(restored);
    assert.equal(rowsOf(restored).length, 3);
  });

  it('edits section styles in either authored shape without dropping other metadata', () => {
    for (const tables of [false, true]) {
      const doc = parse('<div><p>Content</p></div>');
      const section = doc.body.firstElementChild;
      assert.equal(sectionStyle(section), '');
      setSectionStyle(section, '', tables);
      setSectionStyle(section, 'highlight', tables);
      assert.equal(sectionStyle(section), 'highlight');
      setSectionStyle(section, 'dark', tables);
      assert.equal(sectionStyle(section), 'dark');
      const metadata = section.lastElementChild;
      assert.equal(metadata.tagName, tables ? 'TABLE' : 'DIV');
      const extra = addRow(metadata);
      extra.children[0].textContent = 'Other';
      extra.children[1].textContent = 'Retain me';
      setSectionStyle(section, '', tables);
      assert.include(section.textContent, 'Retain me');
      extra.remove();
      setSectionStyle(section, '', tables);
      assert.equal(section.children.length, 1);
    }
    const doc = parse('<div class="empty"></div><table><tr><th>Cards (Wide, Emphasis)</th></tr></table>');
    assert.equal(addRow(doc.body.firstElementChild).children.length, 1);
    assert.equal(addRow(doc.querySelector('table')).cells.length, 1);
    assert.deepEqual(blockInfo(doc.querySelector('table')).variants, ['wide', 'emphasis']);
    assert.equal(excerpt(parse('<p>   </p>').body), 'Empty');
    assert.equal(excerpt(parse('<img>').body), 'Image');
    assert.equal(excerpt({ textContent: ' One   two three ' }, 8), 'One two…');
  });
});

describe('Studio safe conversation formatting', () => {
  it('renders structured replies, multiline paragraphs and literal unsafe links', () => {
    const host = document.createElement('div');
    host.append(renderMarkdown('# Result\r\nPlain **bold** and *italic* _also_ `code`.\rSecond line\n\n3. One\n   continuation\n4. Two\n\n- Bullet\n+ Another\n\n> Quoted\n> Again\n\n---\n```js\n<script>no()</script>\n```\n[Docs](https://example.com/a) [Local](/page) [Bad](javascript:alert) [Remote](//example.com) [Invalid](relative)'));
    assert.equal(host.querySelector('.md-heading strong').textContent, 'Result');
    assert.equal(host.querySelectorAll('em').length, 2);
    assert.equal(host.querySelector('ol').start, 3);
    assert.include(host.querySelector('ol li').textContent, 'continuation');
    assert.equal(host.querySelectorAll('ul li').length, 2);
    assert.equal(host.querySelectorAll('blockquote p').length, 2);
    assert.exists(host.querySelector('hr'));
    assert.equal(host.querySelector('pre').dataset.lang, 'js');
    assert.equal(host.querySelector('pre code').textContent, '<script>no()</script>');
    assert.isNull(host.querySelector('script'));
    assert.lengthOf(host.querySelectorAll('a'), 2);
    assert.equal(host.querySelector('a').rel, 'noopener noreferrer');
    assert.include(host.textContent, '[Bad](javascript:alert)');
    assert.include(host.textContent, '[Remote](//example.com)');
    const unfinished = document.createElement('div');
    unfinished.append(renderMarkdown('```\nunfinished'));
    assert.equal(unfinished.querySelector('pre code').textContent, 'unfinished');
    assert.isUndefined(unfinished.querySelector('pre').dataset.lang);
  });

  it('keeps unchanged lines and trailing additions/deletions in review diffs', () => {
    assert.deepEqual(lineDiff('a\nb\nc', 'a\nx\nc\nd'), [
      { kind: 'same', text: 'a' }, { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'x' }, { kind: 'same', text: 'c' }, { kind: 'added', text: 'd' },
    ]);
    assert.deepEqual(lineDiff('a\nb', 'a'), [
      { kind: 'same', text: 'a' }, { kind: 'removed', text: 'b' },
    ]);
    assert.deepEqual(lineDiff(null, 'first'), [{ kind: 'added', text: 'first' }]);
    const large = lineDiff(Array(501).fill('old').join('\n'), Array(501).fill('new').join('\n'));
    assert.lengthOf(large, 1002);
    assert.deepEqual(large[0], { kind: 'removed', text: 'old' });
    assert.deepEqual(large[1001], { kind: 'added', text: 'new' });
  });
});

describe('Studio preview checks and thumbnails', () => {
  it('reports actionable heading, image, control, anchor and runtime failures', () => {
    const doc = parse('<main><h2>Start</h2><h4>Skipped</h4><img src="/missing"><img alt=""><button></button><input type="hidden"><a>Not a link</a><button hidden></button><button aria-hidden="true"></button><label for="named">Name</label><input id="named"><span id="label">Label</span><button aria-labelledby="label"></button><button aria-label="Named"></button><button title="Named"></button><button><img alt="Named"></button><input type="submit" value="Send"><a href="#missing">Missing</a><a href="#%ZZ">Invalid</a><a href="#label">Valid</a><div data-block-name="cards"></div><div data-block-name="hero" data-block-status="loaded"></div></main>');
    const broken = doc.querySelector('img');
    Object.defineProperty(broken, 'complete', { value: true });
    Object.defineProperty(doc, 'defaultView', {
      value: {
        performance: {
          getEntriesByType: (type) => (type === 'resource' ? [
            { name: 'https://example.com/broken.css', responseStatus: 404, transferSize: 2048 },
            { name: 'not a URL', responseStatus: 500 },
          ] : [{ domContentLoadedEventEnd: 100.6, loadEventEnd: 200.2 }]),
        },
      },
    });
    // Keep this synthetic document visible to the read-only accessibility checks.
    doc.querySelectorAll('a,button,input').forEach((node) => {
      Object.defineProperty(node, 'getClientRects', { value: () => [1] });
    });
    const { findings, metrics } = pageChecks(doc);
    assert.includeMembers(findings.map(({ title }) => title), [
      'Primary heading', 'Skipped heading level', 'Image needs an alt decision',
      'Image did not load', 'Control needs an accessible name',
      'Missing anchor target', 'Block is not marked loaded', 'Resource request failed',
    ]);
    assert.equal(findings.filter(({ title }) => title === 'Missing anchor target').length, 2);
    assert.equal(findings.filter(({ title }) => title === 'Control needs an accessible name').length, 1);
    assert.equal(metrics['Reported transfer'], '2 KiB');
    assert.equal(metrics['DOM ready'], '101 ms');
    assert.equal(metrics['Load event'], '200 ms');
    const healthy = pageChecks(parse('<h1>Title</h1><h2>Details</h2>'));
    assert.isEmpty(healthy.findings);
    assert.equal(healthy.metrics['Load event'], 'Not recorded');
  });

  it('uses recognizable sketches and keeps authored live previews non-interactive', () => {
    for (const name of ['accordion', 'cards', 'columns', 'hero', 'video', 'carousel', 'form', 'header', 'breadcrumbs', 'footer', 'tabs', 'fragment', 'custom']) {
      const node = blockThumbnail({ name, title: name });
      assert.equal(node.tagName, 'DIV');
      assert.exists(node.querySelector('svg'));
      assert.include(node.textContent, name === 'custom' ? 'Custom block' : 'Layout sketch');
    }
    const block = { name: 'custom', title: 'Custom banner' };
    let clicked;
    const node = blockThumbnail(block, (...args) => {
      clicked = args;
    }, { previewUrl: 'about:blank' });
    const frame = node.querySelector('iframe');
    assert.equal(frame.getAttribute('sandbox'), 'allow-scripts allow-same-origin');
    assert.equal(frame.tabIndex, -1);
    assert.equal(frame.getAttribute('aria-hidden'), 'true');
    node.click();
    assert.deepEqual(clicked[0], { ...block, exampleUrl: 'about:blank', local: true });
    assert.strictEqual(clicked[1], node);
    const online = { ...block, exampleUrl: 'https://example.com/example' };
    blockThumbnail(online, (value) => {
      clicked = value;
    }).click();
    assert.strictEqual(clicked, online);
  });
});

describe('Studio session selection and accessible hints', () => {
  afterEach(() => {
    document.querySelectorAll('.session-dialog,.studio-tooltip,[data-test-hints]').forEach((node) => node.remove());
  });

  it('validates resume IDs, supports fresh starts, and restores focus on cancellation', async () => {
    const previous = document.createElement('button');
    previous.dataset.testHints = '';
    document.body.append(previous);
    previous.focus();
    const chooser = createSessionDialog();
    let choice = chooser.choose({ name: 'Copilot', sessionId: 'old-id' });
    const dialog = document.querySelector('.session-dialog');
    assert.isNull(await chooser.choose({ name: 'Claude' }));
    dialog.querySelector('[value="resume"]').click();
    const input = dialog.querySelector('#session-id');
    const form = dialog.querySelector('form');
    const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true }));
    input.value = '';
    submit();
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.include(dialog.querySelector('#session-hint').textContent, 'Enter');
    input.value = 'bad; command';
    submit();
    assert.include(dialog.querySelector('#session-hint').textContent, 'letters');
    input.value = ' ses_123:branch.2 ';
    input.dispatchEvent(new Event('input'));
    assert.isFalse(input.hasAttribute('aria-invalid'));
    input.dispatchEvent(new Event('input'));
    submit();
    assert.deepEqual(await choice, { sessionId: 'ses_123:branch.2' });
    assert.strictEqual(document.activeElement, previous);
    choice = chooser.choose({ name: 'Copilot' });
    submit();
    assert.deepEqual(await choice, {});
    choice = chooser.choose({ name: 'Copilot' });
    dialog.querySelector('[type="button"]').click();
    assert.isNull(await choice);
    choice = chooser.choose({ name: 'Copilot' });
    const bounds = dialog.getBoundingClientRect();
    dialog.dispatchEvent(new window.MouseEvent('click', { clientX: bounds.right + 20, clientY: bounds.bottom + 20 }));
    assert.isNull(await choice);
  });

  it('hydrates once and restores existing accessible descriptions after tooltips close', async () => {
    const host = document.createElement('div');
    host.dataset.testHints = '';
    host.innerHTML = '<button data-icon="save" data-tip="Save changes" aria-describedby="help"></button><button data-icon="unknown" data-tip="Other"></button>';
    document.body.append(host);
    hydrateIcons(host);
    hydrateIcons(host);
    assert.lengthOf(host.querySelectorAll('svg'), 2);
    initTooltips();
    const button = host.firstElementChild;
    button.focus();
    await pause();
    const tooltip = document.querySelector('.studio-tooltip');
    assert.isFalse(tooltip.hidden);
    assert.equal(tooltip.textContent, 'Save changes');
    assert.equal(button.getAttribute('aria-describedby'), 'help studio-tooltip');
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.isTrue(tooltip.hidden);
    assert.equal(button.getAttribute('aria-describedby'), 'help');
    host.lastElementChild.focus();
    await pause();
    assert.isFalse(tooltip.hidden);
    host.lastElementChild.click();
    assert.isFalse(host.lastElementChild.hasAttribute('aria-describedby'));
  });
});
