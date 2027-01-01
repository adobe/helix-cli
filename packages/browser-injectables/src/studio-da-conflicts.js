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
import { createComparisonDocuments } from './studio-comparison.js';

function chooseResolution(diff) {
  const dialog = document.createElement('dialog');
  dialog.className = 'studio-dialog dialog-review da-conflict';
  dialog.setAttribute('aria-labelledby', 'da-conflict-title');
  dialog.setAttribute('aria-describedby', 'da-conflict-description');
  dialog.innerHTML = `<form method="dialog">
    <h2 id="da-conflict-title">DA has changed</h2>
    <p id="da-conflict-description"></p>
    <details class="dialog-comparison" open><summary>Compare latest DA with saved local content</summary>
      <div class="dialog-comparison-columns"></div>
    </details>
    <section class="da-conflict-regions" aria-label="Resolve conflicting changes"></section>
    <p class="da-conflict-status" role="status"></p>
    <div class="dialog-actions">
      <button type="button" data-action="cancel">Cancel</button>
      <button type="button" class="danger" data-action="overwrite">Overwrite DA…</button>
      <button type="submit" class="primary" value="merge">Mark resolved</button>
    </div>
  </form>`;
  const form = dialog.querySelector('form');
  const status = dialog.querySelector('[role="status"]');
  dialog.querySelector('#da-conflict-description').textContent = `/${diff.path} changed remotely since your last sync, or has no verified DA baseline. Choose each conflicting change below, or explicitly overwrite DA. Nothing is uploaded until you push again.`;
  const docs = createComparisonDocuments(
    diff.before || '<p>This page was deleted in DA.</p>',
    diff.after || '<p>This page was deleted locally.</p>',
    diff.path,
  );
  for (const [side, text] of [['before', 'Latest DA'], ['after', 'Saved locally']]) {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    heading.textContent = text;
    const frame = document.createElement('iframe');
    frame.title = text;
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.referrerPolicy = 'no-referrer';
    frame.srcdoc = docs[side];
    section.append(heading, frame);
    dialog.querySelector('.dialog-comparison-columns').append(section);
  }
  const values = [];
  let count = 0;
  diff.resolution.regions.forEach((region) => {
    if (region.text !== undefined) {
      values.push(() => region.text);
      return;
    }
    count += 1;
    const field = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = `Conflicting change ${count}`;
    const label = document.createElement('label');
    label.textContent = 'Resolution';
    const select = document.createElement('select');
    select.required = true;
    for (const [value, text] of [
      ['', 'Choose a version…'], ['local', 'Keep local'], ['remote', 'Take DA change'],
      ['both', 'Keep both (local, then DA)'], ['edit', 'Edit merged HTML'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      select.append(option);
    }
    label.append(select);
    const source = document.createElement('textarea');
    source.setAttribute('aria-label', `Merged HTML for change ${count}`);
    source.value = region.local;
    source.rows = 5;
    source.spellcheck = false;
    source.hidden = true;
    const snippets = document.createElement('div');
    snippets.className = 'da-conflict-snippets';
    for (const [text, html] of [['Local', region.local], ['DA', region.remote]]) {
      const snippet = document.createElement('pre');
      snippet.tabIndex = 0;
      snippet.setAttribute('aria-label', text);
      snippet.textContent = `${text}\n${html || '(Deleted)'}`;
      snippets.append(snippet);
    }
    select.addEventListener('change', () => {
      source.hidden = select.value !== 'edit';
      source.value = select.value === 'remote' ? region.remote : region.local;
      if (select.value === 'both') {
        source.value += region.remote;
      }
      if (!source.hidden) {
        source.focus();
      }
    });
    values.push(() => source.value);
    field.append(legend, snippets, label, source);
    dialog.querySelector('.da-conflict-regions').append(field);
  });
  const merge = dialog.querySelector('[value="merge"]');
  merge.disabled = diff.afterRevision === null;
  status.textContent = count
    ? 'Resolve every listed change. Nonconflicting changes from both versions are kept.'
    : 'Changes from both versions can be combined automatically. Mark resolved to save the merged local page.';
  if (merge.disabled) {
    status.textContent = 'Restore the local page before merging, or explicitly confirm its deletion with Overwrite DA.';
  }
  const previous = document.activeElement;
  document.body.append(dialog);
  return new Promise((resolve) => {
    let result = null;
    dialog.querySelector('[data-action="cancel"]').addEventListener('click', () => dialog.close());
    dialog.querySelector('[data-action="overwrite"]').addEventListener('click', () => {
      result = { action: 'overwrite' };
      dialog.close();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const html = values.map((value) => value()).join('');
      if (!html.trim() || /^(?:<{7}|={7}|>{7})(?: |$)/m.test(html)) {
        status.textContent = 'The merged page must contain HTML with no unresolved conflict markers.';
        return;
      }
      result = { action: 'merge', html };
      dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (previous?.isConnected) {
        previous.focus({ preventScroll: true });
      }
      resolve(result);
    }, { once: true });
    dialog.showModal();
    dialog.querySelector('[data-action="cancel"]').focus();
  });
}

// eslint-disable-next-line import/prefer-default-export
export async function reviewDaContent(studio, paths, revision, check = () => {}) {
  check();
  const result = await studio.mutate(`${studio.route}/changes/content/review`, 'POST', {
    paths, revision,
  });
  check();
  const file = result.conflicts?.[0];
  if (file) {
    const diff = await studio.request(`${studio.route}/changes/diff?target=content&path=${encodeURIComponent(file)}`);
    check();
    if (diff.binary || !diff.resolution) {
      throw Error('This DA conflict is too large for Studio. Resolve it in your editor before pushing.');
    }
    const resolution = await chooseResolution(diff);
    check();
    if (!resolution) {
      return { ...result, cancelled: true };
    }
    if (resolution.action === 'overwrite') {
      const accepted = await studio.confirm({
        title: 'Replace the reviewed DA version?',
        description: `Pushing /${file} will ${diff.afterState === 'missing' ? 'delete the remote page' : 'replace the reviewed remote changes with your saved local version'}. This approval applies only to the exact DA version you just compared.`,
        confirmLabel: 'Allow overwrite',
        danger: true,
        comparison: { file, before: diff.before, after: diff.after },
      });
      check();
      if (!accepted) {
        return { ...result, cancelled: true };
      }
    }
    const resolved = await studio.mutate(`${studio.route}/changes/content/resolve`, 'POST', {
      path: file, revision, remoteHash: diff.resolution.remoteHash, confirm: true, ...resolution,
    });
    studio.emit('project-changed');
    if (resolution.action === 'merge' && studio.pagePath && !studio.dirty) {
      await studio.open(studio.pagePath);
    }
    // A merge changes saved bytes; never continue an assistant action with stale editor context.
    return { ...resolved, resolved: true, merged: resolution.action === 'merge' };
  }
  return result;
}
