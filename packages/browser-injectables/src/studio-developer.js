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
/* global DOMParser */
import { icon } from './studio-icons.js';
import {
  blockInfo, isBlock, toDiv, toTable, usesTables,
} from './studio-model.js';
import pageChecks from './studio-developer-checks.js';

const TOOLS = {
  inspector: 'Block inspector',
  checks: 'Page checks',
  configuration: 'Configuration',
  playground: 'Block playground',
  index: 'Query index',
  library: 'Project library',
};
const element = (tag, properties = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
};
const facts = (node, values) => node.replaceChildren(...Object.entries(values)
  .flatMap(([name, value]) => [
    element('dt', { textContent: name }),
    element('dd', { textContent: value === null || value === undefined ? 'Unavailable' : String(value) }),
  ]));
const findings = (node, values) => node.replaceChildren(...values.slice(0, 100).map((value) => {
  const item = element(
    'li',
    {},
    element('strong', { textContent: `${value.severity || 'info'} · ${value.title}` }),
    element('span', { textContent: value.detail || '' }),
  );
  item.dataset.severity = value.severity || 'info';
  return item;
}));
const scalar = (value) => (typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? ''));

// eslint-disable-next-line import/prefer-default-export
export function initDeveloper(studio) {
  const preview = document.querySelector('#preview');
  const host = document.querySelector('#document')?.closest('.pane');
  const rail = document.querySelector('.rail');
  if (!preview || !host || !rail) {
    return;
  }
  document.head.append(element('link', { rel: 'stylesheet', href: new URL('./studio-developer.css', import.meta.url).href }));
  const tab = element(
    'button',
    { type: 'button', id: 'tab-developer', tabIndex: -1 },
    icon('code'),
    element('span', { textContent: 'Developer' }),
  );
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-label', 'Developer');
  tab.setAttribute('aria-controls', 'panel-developer');
  tab.setAttribute('aria-selected', 'false');
  rail.insertBefore(tab, document.querySelector('#tab-ai'));
  const panel = element('section', { id: 'panel-developer', hidden: true });
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', tab.id);
  panel.append(element('div', { className: 'panel-head' }, element('h2', { textContent: 'Developer tools' })));
  const menu = element('div', { className: 'developer-menu' });
  panel.append(menu, element('p', { className: 'hint', textContent: 'Inspect and test locally. These tools never publish your site.' }));
  document.querySelector('.sidebar').append(panel);
  host.classList.add('developer-host');
  const workspace = element('section', { id: 'developer-workspace', className: 'developer-workspace', hidden: true });
  workspace.setAttribute('aria-label', 'Developer workspace');
  const title = element('h2', { className: 'pane-title', textContent: TOOLS.inspector });
  workspace.append(element('header', { className: 'pane-heading' }, title));
  const content = element('div', { className: 'developer-scroll' });
  content.innerHTML = `
<section data-tool="inspector">
<p class="hint">Select an authored block, or pick one from the rendered preview. Matching uses block name and occurrence; unsaved reordering may not align.</p>
<label>Authored block<select id="dev-block"><option value="">Select a block</option></select></label>
<div class="developer-actions"><button type="button" id="dev-pick">Inspect rendered page</button><button type="button" id="dev-inspector-refresh">Refresh inspection</button></div>
<p id="dev-inspector-status" role="status"></p><dl id="dev-block-facts" class="developer-facts"></dl>
<div id="dev-block-links" class="developer-source-links"></div>
<details open><summary>Authored HTML · current draft</summary><pre id="dev-authored" class="developer-code"></pre></details>
<details><summary>Decorated DOM · saved preview</summary><pre id="dev-decorated" class="developer-code"></pre></details>
</section>
<section data-tool="checks" hidden>
<p class="hint">Check the saved, rendered local page. Unsaved authoring changes are not included.</p>
<button type="button" id="dev-run-checks">Run page checks</button><p id="dev-checks-status" role="status"></p>
<dl id="dev-check-metrics" class="developer-facts"></dl><ul id="dev-findings" class="developer-findings"></ul><p id="dev-check-note" class="hint"></p>
</section>
<section data-tool="configuration" hidden>
<p class="hint">Read-only diagnostics. Remote Configuration Service settings may require separate access; local files are not proof of the active remote configuration.</p>
<button type="button" id="dev-config-load">Inspect configuration</button><p id="dev-configuration-status" role="status"></p>
<dl id="dev-configuration-facts" class="developer-facts"></dl><ul id="dev-config-checks" class="developer-findings"></ul><div id="dev-config-links" class="developer-source-links"></div>
</section>
<section data-tool="playground" hidden>
<p class="hint">Run an installed project block in isolation. Loading samples never installs blocks or changes authored pages.</p>
<label>Project sample<select id="dev-playground-sample"></select></label>
<label>Variant classes<input id="dev-variants" placeholder="For example: highlight compact" spellcheck="false"></label>
<div class="developer-actions"><button type="button" id="dev-playground-load">Load sample</button>
<label>Sample width<select id="dev-sample-width"><option value="">Fit pane</option><option value="390">390px mobile</option><option value="768">768px tablet</option></select></label></div>
<p id="dev-playground-status" role="status"></p><div id="dev-sample-stage" class="developer-sample-stage"></div>
<h3>Screenshot comparison</h3><p class="hint">Capture with a fresh local Chrome/Chromium profile. No browser is downloaded automatically. Baselines are separate from your content.</p>
<label>Capture viewport<select id="dev-capture-width"><option value="1280">Desktop · 1280 × 800</option><option value="390">Mobile · 390 × 844</option></select></label>
<div class="developer-actions"><button type="button" id="dev-capture">Capture screenshot</button><button type="button" id="dev-baseline" disabled>Set as baseline</button></div>
<p id="dev-screenshot-status" role="status"></p><div id="dev-screenshots" class="developer-screenshots"></div>
</section>
<section data-tool="index" hidden>
<p class="hint">Browse the configured source site's JSON index. The default index contains published pages—even on a preview host. Draft/preview indexing is opt-in.</p>
<label>Index path<input id="dev-index-path" value="/query-index.json" spellcheck="false"></label>
<label>Sheet (optional)<input id="dev-index-sheet" placeholder="For multi-sheet JSON" spellcheck="false"></label>
<label>Filter records<input id="dev-index-query" type="search" placeholder="Text to match"></label>
<button type="button" id="dev-index-load">Load index</button><p id="dev-index-status" role="status"></p>
<p id="dev-index-source" class="hint"></p><div id="dev-index-results" class="developer-table-wrap" tabindex="0" aria-label="Index records"></div>
<div class="developer-actions"><button type="button" id="dev-index-prev" disabled>Previous</button><button type="button" id="dev-index-next" disabled>Next</button></div>
</section>
<section data-tool="library" hidden>
<p class="hint">Reusable blocks and variants found in your project's saved authored pages. Insertion creates an unsaved local edit; it does not publish.</p>
<button type="button" id="dev-library-refresh">Refresh project library</button><p id="dev-library-status" role="status"></p>
<label>Saved project sample<select id="dev-library-sample"></select></label><dl id="dev-library-facts" class="developer-facts"></dl>
<pre id="dev-library-html" class="developer-code"></pre><div class="developer-actions"><button type="button" id="dev-library-preview">Open in playground</button><button type="button" id="dev-library-insert" disabled>Insert sample</button></div>
</section>`;
  workspace.append(content);
  host.append(workspace);
  const $ = (selector) => content.querySelector(selector);
  let active = 'inspector';
  let authored = [];
  let catalog = [];
  let samples = [];
  let libraryPromise;
  let picking = false;
  let previewDoc;
  let requestId;
  let sampleFrame;
  let sampleTimer;
  let shot;
  let indexOffset = 0;
  let indexData;
  const pending = new Set();
  const state = (tool, text, error = false) => {
    const node = $(`#dev-${tool}-status`);
    node.textContent = text;
    node.setAttribute('role', error ? 'alert' : 'status');
  };
  const run = async (tool, button, action) => {
    const control = button;
    if (pending.has(tool)) {
      return;
    }
    pending.add(tool);
    control.disabled = true;
    state(tool, 'Working…');
    try {
      await action();
    } catch (error) {
      state(tool, error.message, true);
    } finally {
      pending.delete(tool);
      control.disabled = false;
    }
  };
  const readPreview = () => {
    try {
      const doc = preview.contentDocument;
      return doc?.querySelector('main') ? doc : null;
    } catch {
      return null;
    }
  };
  const blocksIn = (root) => [...(root?.children || [])]
    .flatMap((section) => [...section.children].filter(isBlock));
  const selectBlock = (node) => {
    const info = node && blockInfo(node);
    if (!info) {
      $('#dev-block-facts').replaceChildren();
      $('#dev-block-links').replaceChildren();
      $('#dev-authored').textContent = 'Select an authored block to inspect its markup.';
      $('#dev-decorated').textContent = '';
      return;
    }
    const matching = authored.filter((block) => blockInfo(block).name === info.name);
    const occurrence = matching.indexOf(node);
    const rendered = [...(readPreview()?.querySelectorAll('main [data-block-name], main .block') || [])]
      .filter((block) => (block.dataset.blockName || block.classList[0]) === info.name)[occurrence];
    const record = catalog.find((block) => block.name === info.name);
    facts($('#dev-block-facts'), {
      Block: info.name,
      Variants: info.variants.join(' ') || 'Default',
      'Authored shape': info.form,
      'Runtime status': rendered?.dataset.blockStatus || 'Not found in saved preview',
      'Used on': record?.usage?.join(', ') || 'Current draft; saved usage not loaded',
    });
    $('#dev-authored').textContent = node.outerHTML.replace(/\sdata-studio-selected=""/g, '');
    $('#dev-decorated').textContent = rendered?.outerHTML || 'Save the page and refresh its preview to compare the decorated block.';
    $('#dev-block-links').replaceChildren();
    if (record?.editorUrl?.startsWith('vscode://')) {
      $('#dev-block-links').append(element('a', { href: record.editorUrl, textContent: 'Open block in VS Code' }));
    }
    for (const extension of ['js', 'css']) {
      const file = `/blocks/${info.name}/${info.name}.${extension}`;
      const link = element('a', {
        href: file, target: '_blank', rel: 'noopener', textContent: `${info.name}.${extension}`,
      });
      $('#dev-block-links').append(link);
    }
    $('#dev-block').value = String(authored.indexOf(node));
  };
  const refreshInspector = () => {
    authored = blocksIn(studio.editor);
    $('#dev-block').replaceChildren(
      element('option', { value: '', textContent: 'Select a block' }),
      ...authored.map((block, index) => {
        const info = blockInfo(block);
        return element('option', { value: String(index), textContent: `${info.name}${info.variants.length ? ` (${info.variants.join(', ')})` : ''} · ${index + 1}` });
      }),
    );
    selectBlock(authored.includes(studio.selected) ? studio.selected : authored[0]);
  };
  const setTool = (name) => {
    active = name;
    if (name !== 'inspector') {
      picking = false;
      $('#dev-pick').textContent = 'Inspect rendered page';
    }
    title.textContent = TOOLS[name];
    for (const section of content.querySelectorAll('[data-tool]')) {
      section.hidden = section.dataset.tool !== name;
    }
    menu.querySelectorAll('button').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.tool === name)));
    if (name === 'inspector') {
      refreshInspector();
    }
    if (name === 'playground' || name === 'library') {
      // eslint-disable-next-line no-use-before-define
      loadLibrary();
    }
  };
  Object.entries(TOOLS).forEach(([name, label]) => {
    const button = element('button', { type: 'button', textContent: label });
    button.dataset.tool = name;
    button.setAttribute('aria-pressed', String(name === active));
    button.addEventListener('click', () => setTool(name));
    menu.append(button);
  });
  $('#dev-block').addEventListener('change', () => {
    const node = authored[$('#dev-block').value];
    if (node) {
      studio.select(node);
      selectBlock(node);
    }
  });
  $('#dev-inspector-refresh').addEventListener('click', refreshInspector);
  $('#dev-pick').addEventListener('click', () => {
    picking = !picking;
    $('#dev-pick').textContent = picking ? 'Stop inspecting' : 'Inspect rendered page';
    state('inspector', picking ? 'Click a block in the rendered page. Links and buttons will be intercepted while inspecting.' : 'Inspection stopped.');
    if (picking && window.innerWidth <= 1100) {
      document.querySelector('.view-switch [data-view="preview"]')?.click();
    }
  });
  const pick = (event) => {
    if (!picking) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const selected = event.target.closest('[data-block-name], .block');
    if (!selected) {
      return;
    }
    const name = selected.dataset.blockName || selected.classList[0];
    const matches = [...previewDoc.querySelectorAll('main [data-block-name], main .block')]
      .filter((block) => (block.dataset.blockName || block.classList[0]) === name);
    const authoredMatches = authored.filter((block) => blockInfo(block).name === name);
    const node = authoredMatches[matches.indexOf(selected)];
    if (node) {
      studio.select(node);
      selectBlock(node);
      picking = false;
      $('#dev-pick').textContent = 'Inspect rendered page';
      state('inspector', `Inspecting ${name}. Authored HTML may include unsaved edits; decorated DOM is the saved preview.`);
      document.querySelector('.view-switch [data-view="edit"]')?.click();
    } else {
      state('inspector', 'This rendered block has no matching block in the current authored document.');
    }
  };
  const bindPreview = () => {
    previewDoc?.removeEventListener('click', pick, true);
    previewDoc = readPreview();
    previewDoc?.addEventListener('click', pick, true);
    if (active === 'inspector' && !panel.hidden) {
      refreshInspector();
    }
  };
  preview.addEventListener('load', bindPreview);
  $('#dev-run-checks').addEventListener('click', () => {
    const doc = readPreview();
    if (!doc) {
      state('checks', 'Open a page and wait for its rendered preview, then retry.', true);
      return;
    }
    const report = pageChecks(doc);
    facts($('#dev-check-metrics'), report.metrics);
    findings($('#dev-findings'), report.findings);
    $('#dev-check-note').textContent = report.note;
    state('checks', report.findings.length ? `${report.findings.length} findings to review.` : 'No findings in these checks. This is not a full accessibility or performance audit.');
  });
  $('#dev-config-load').addEventListener('click', (event) => run('configuration', event.currentTarget, async () => {
    const result = await studio.request(`${studio.route}/developer/configuration`);
    const values = {
      Project: result.project?.name || (typeof result.project === 'string' ? result.project : 'Local project'),
      Source: result.source?.url || (typeof result.source === 'string' ? result.source : 'Not configured'),
      Mode: result.configurationMode?.kind === 'undetermined'
        ? 'Not established from local files' : result.configurationMode?.kind || result.configurationMode,
      'Remote configuration': result.configurationMode?.remoteValidated ? 'Validated' : 'Not queried',
    };
    const { code, content: connection, site } = result.connections || {};
    if (code) {
      values['Code repository'] = code.repository || code.kind || 'Not established locally';
    }
    if (connection) {
      values['Content connection'] = [connection.kind,
        connection.org && connection.site ? `${connection.org}/${connection.site}` : '',
        connection.backend].filter(Boolean).join(' · ');
    }
    if (site) {
      values['EDS site'] = site.org && site.site ? `${site.org}/${site.site}` : site.origin;
    }
    facts($('#dev-configuration-facts'), values);
    findings($('#dev-config-checks'), result.checks || []);
    $('#dev-config-links').replaceChildren();
    (result.links || []).forEach((link) => {
      if (typeof link.url === 'string' && /^https:\/\/(?:www\.aem\.live|tools\.aem\.live)\//.test(link.url)) {
        $('#dev-config-links').append(element('a', {
          href: link.url, target: '_blank', rel: 'noopener', textContent: link.label || link.title || link.url,
        }));
      }
    });
    state('configuration', 'Local configuration inspected. No remote settings were changed.');
  }));
  const selectedSample = (kind) => samples[Number($(`#dev-${kind}-sample`).value)];
  const describeSample = () => {
    const sample = selectedSample('library');
    $('#dev-library-insert').disabled = !sample?.html || !studio.editor || studio.busy;
    $('#dev-library-preview').disabled = !sample;
    $('#dev-library-html').textContent = sample?.html || 'No saved authored samples were found.';
    facts($('#dev-library-facts'), sample ? { Block: sample.name, Page: sample.page, Variants: sample.variants?.join(' ') || 'Default' } : {});
  };
  async function loadLibrary(refresh = false) {
    if (libraryPromise) {
      return libraryPromise;
    }
    if (samples.length && !refresh) {
      return undefined;
    }
    libraryPromise = (async () => {
      state('library', 'Finding saved project samples…');
      try {
        const result = await studio.request(`${studio.route}/developer/library`);
        samples = (result.blocks || []).flatMap((block) => (block.samples || [])
          .map((sample) => ({ ...sample, name: block.name, title: block.title || block.name })));
        for (const kind of ['library', 'playground']) {
          $(`#dev-${kind}-sample`).replaceChildren(...samples.map((sample, index) => element('option', {
            value: String(index),
            textContent: `${sample.title} · ${sample.page || 'Starter'}${sample.variants?.length ? ` · ${sample.variants.join(' ')}` : ''}`,
          })));
        }
        state('library', `${samples.length} saved samples · ${(result.blocks || []).length} project blocks.${result.truncated ? ' Scan limit reached; additional samples may exist.' : ''}`);
        describeSample();
        $('#dev-playground-load').disabled = !samples.length;
        $('#dev-capture').disabled = !samples.length;
        $('#dev-variants').value = selectedSample('playground')?.variants?.join(' ') || '';
      } catch (error) {
        state('library', error.message, true);
        state('playground', error.message, true);
      } finally {
        libraryPromise = null;
      }
    })();
    return libraryPromise;
  }
  const sampleParameters = () => {
    const sample = selectedSample('playground');
    if (!sample) {
      throw new Error('Choose a saved project sample first.');
    }
    return {
      name: sample.name, page: sample.page || '', index: sample.index || 0, variant: $('#dev-variants').value.trim(),
    };
  };
  const loadSample = () => {
    try {
      const parameters = sampleParameters();
      clearTimeout(sampleTimer);
      requestId = window.crypto.randomUUID();
      const url = new URL(`${studio.route}/developer/playground`, window.location.origin);
      Object.entries({ ...parameters, requestId })
        .forEach(([key, value]) => url.searchParams.set(key, String(value)));
      sampleFrame = element('iframe', { title: `${parameters.name} isolated project sample`, src: url.href });
      sampleFrame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      sampleFrame.style.width = $('#dev-sample-width').value ? `${$('#dev-sample-width').value}px` : '100%';
      $('#dev-sample-stage').replaceChildren(sampleFrame);
      state('playground', 'Loading the isolated project block…');
      sampleTimer = setTimeout(() => state('playground', 'The sample is taking longer to load. Check its block code or reload the sample.'), 15000);
    } catch (error) {
      state('playground', error.message, true);
    }
  };
  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin || event.source !== sampleFrame?.contentWindow
      || event.data?.type !== 'aem-studio-playground' || event.data.requestId !== requestId) {
      return;
    }
    clearTimeout(sampleTimer);
    state('playground', event.data.status === 'ready' ? 'Project block ready. Your authored page is unchanged.' : event.data.message || 'The block could not be decorated.', event.data.status !== 'ready');
  });
  $('#dev-playground-load').addEventListener('click', loadSample);
  $('#dev-playground-sample').addEventListener('change', () => {
    $('#dev-variants').value = selectedSample('playground')?.variants?.join(' ') || '';
  });
  $('#dev-sample-width').addEventListener('change', () => {
    if (sampleFrame) {
      sampleFrame.style.width = $('#dev-sample-width').value ? `${$('#dev-sample-width').value}px` : '100%';
    }
  });
  const renderShots = (result) => {
    shot = result;
    $('#dev-screenshots').replaceChildren();
    for (const [label, address] of [['Current capture', result.currentUrl], ['Baseline', result.baselineUrl]]) {
      if (typeof address === 'string' && address.startsWith(`${studio.route}/developer/screenshots/`)) {
        $('#dev-screenshots').append(element(
          'figure',
          {},
          element('figcaption', { textContent: `${label} · ${result.name} · ${result.width} × ${result.height}${result.variant ? ` · ${result.variant}` : ''}` }),
          element('img', { src: `${address}?t=${Date.now()}`, alt: `${label} of ${result.name} from ${result.page}` }),
        ));
      }
    }
    $('#dev-baseline').disabled = !result.currentUrl;
    state('screenshot', result.baselineUrl
      ? `${result.bytesEqual ? 'PNG files match.' : 'PNG files differ; compare them visually.'} This is not a pixel-difference score.`
      : 'Capture complete. Set a baseline to compare future captures.');
  };
  $('#dev-capture').addEventListener('click', (event) => run('screenshot', event.currentTarget, async () => {
    const width = Number($('#dev-capture-width').value);
    renderShots(await studio.mutate(`${studio.route}/developer/screenshots`, 'POST', { ...sampleParameters(), width, height: width === 390 ? 844 : 800 }));
  }));
  $('#dev-baseline').addEventListener('click', (event) => {
    const button = event.currentTarget;
    if (shot) {
      run('screenshot', button, async () => {
        if (await studio.confirm({ title: 'Set this capture as the baseline?', description: 'This replaces only the local screenshot baseline for this sample, variants and viewport. Authored content is unchanged.', confirmLabel: 'Set baseline' })) {
          renderShots(await studio.mutate(`${studio.route}/developer/screenshots/baseline`, 'POST', { id: shot.id }));
        } else {
          state('screenshot', 'Baseline unchanged.');
        }
      });
    }
  });
  $('#dev-library-refresh').addEventListener('click', () => loadLibrary(true));
  $('#dev-library-sample').addEventListener('change', describeSample);
  $('#dev-library-preview').addEventListener('click', () => {
    $('#dev-playground-sample').value = $('#dev-library-sample').value;
    $('#dev-variants').value = selectedSample('playground')?.variants?.join(' ') || '';
    setTool('playground');
    loadSample();
  });
  $('#dev-library-insert').addEventListener('click', () => {
    const sample = selectedSample('library');
    if (!sample?.html || !studio.editor || studio.busy) {
      return;
    }
    const source = new DOMParser().parseFromString(sample.html, 'text/html').body.firstElementChild;
    if (!source) {
      return;
    }
    const placed = studio.transaction(() => {
      const doc = studio.editor.ownerDocument;
      const shaped = usesTables(studio.editor) ? toTable(source, doc) : toDiv(source, doc);
      const node = doc.importNode(shaped, true);
      const section = doc.createElement('div');
      section.append(node);
      const after = studio.targetSection();
      if (after) {
        after.after(section);
      } else {
        studio.editor.append(section);
      }
      return node;
    });
    if (placed) {
      studio.select(placed);
      studio.showTab('outline');
      studio.message(`${sample.title} sample inserted. Save locally when ready.`);
    }
  });
  const loadIndex = (offset = 0) => run('index', $('#dev-index-load'), async () => {
    const params = new URLSearchParams({
      path: $('#dev-index-path').value.trim(),
      sheet: $('#dev-index-sheet').value.trim(),
      query: $('#dev-index-query').value,
      offset: String(offset),
      limit: '50',
    });
    indexData = await studio.request(`${studio.route}/developer/index?${params}`);
    indexOffset = indexData.offset;
    const rows = indexData.rows || [];
    const columns = (indexData.columns || Object.keys(rows[0] || {})).slice(0, 30);
    const table = element('table', { className: 'developer-table' });
    table.append(element('thead', {}, element('tr', {}, ...columns.map((column) => element('th', { textContent: column })))));
    table.append(element('tbody', {}, ...rows.map((row) => element('tr', {}, ...columns.map((column) => element('td', { textContent: scalar(row[column]) }))))));
    $('#dev-index-results').replaceChildren(table);
    $('#dev-index-source').textContent = `${indexData.sourceUrl || ''} · ${indexData.note || 'Published/live index; preview indexing is opt-in.'}`;
    let scope = 'records; site-wide total unknown';
    if (Number.isFinite(indexData.total)) {
      scope = `of ${indexData.total} records`;
    } else if (Number.isFinite(indexData.matchedInWindow)) {
      scope = `of ${indexData.matchedInWindow} matches in the scanned window; site-wide total unknown`;
    }
    state('index', rows.length ? `${indexData.offset + 1}–${indexData.offset + rows.length} ${scope}.` : 'No matches in the scanned window.');
    $('#dev-index-prev').disabled = indexOffset <= 0;
    const available = indexData.total ?? indexData.matchedInWindow;
    $('#dev-index-next').disabled = !rows.length || (Number.isFinite(available)
      ? indexOffset + rows.length >= available : rows.length < indexData.limit);
  });
  $('#dev-index-load').addEventListener('click', () => {
    loadIndex();
  });
  $('#dev-index-prev').addEventListener('click', () => {
    if (pending.has('index')) {
      return;
    }
    loadIndex(Math.max(0, indexOffset - 50));
  });
  $('#dev-index-next').addEventListener('click', () => {
    if (pending.has('index')) {
      return;
    }
    loadIndex(indexOffset + 50);
  });
  studio.on('select', (node) => {
    if (!panel.hidden && active === 'inspector' && authored.includes(node)) {
      selectBlock(node);
    }
  });
  studio.on('page', refreshInspector);
  studio.on('change', () => {
    if (!panel.hidden && active === 'inspector') {
      refreshInspector();
    }
  });
  studio.on('tab', (name) => {
    const visible = name === 'developer';
    workspace.hidden = !visible;
    document.body.classList.toggle('developer-active', visible);
    if (visible) {
      document.querySelector('.view-switch [data-view="edit"]')?.click();
      refreshInspector();
      studio.request(`${studio.route}/blocks?source=project`).then((result) => {
        catalog = result.blocks || [];
        refreshInspector();
      }).catch((error) => state('inspector', error.message, true));
    } else {
      picking = false;
      $('#dev-pick').textContent = 'Inspect rendered page';
      clearTimeout(sampleTimer);
      sampleFrame?.remove();
      sampleFrame = null;
    }
  });
  bindPreview();
}
