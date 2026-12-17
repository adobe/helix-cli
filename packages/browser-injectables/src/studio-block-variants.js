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
import { blockInfo, isBlock, toTitle } from './studio-model.js';
import { icon, iconButton } from './studio-icons.js';

function element(tag, className = '', text = '') {
  const node = Object.assign(document.createElement(tag), { className });
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

// eslint-disable-next-line import/prefer-default-export
export function initBlockVariants(studio) {
  const dialog = element('dialog', 'studio-dialog block-experiments');
  dialog.setAttribute('aria-labelledby', 'experiments-title');
  const heading = element('h2', '', 'Block variants');
  heading.id = 'experiments-title';
  const close = iconButton('close', 'Close block variants');
  close.addEventListener('click', () => dialog.close());
  const title = element('div', 'experiment-title');
  title.append(heading, element('p', 'hint', 'Try versions in your Studio workspace. Only Finalize changes the shared block code.'));
  const header = element('header', 'experiment-header');
  header.append(icon('sparkles'), title, close);

  const choices = element('div', 'experiment-choices');
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', 'Saved block versions');
  const compare = element('div', 'experiment-compare');
  const stages = ['Current local code', 'Selected version'].map((label) => {
    const panel = element('section', 'experiment-panel');
    const caption = element('h3', '', label);
    const stage = element('div', 'experiment-stage');
    const state = element('p', 'experiment-frame-status', 'Choose a saved version to compare.');
    state.setAttribute('role', 'status');
    panel.append(caption, stage, state);
    compare.append(panel);
    return {
      caption, stage, state, frame: null, requestId: null, ready: false, timer: null,
    };
  });
  const resizePreviews = () => {
    const width = compare.dataset.width === 'mobile' ? 390 : 1280;
    stages.forEach((entry) => {
      const { stage, frame } = entry;
      if (!frame || !stage.clientWidth) {
        return;
      }
      const scale = Math.min(1, stage.clientWidth / width);
      frame.style.width = `${width}px`;
      frame.style.height = `${stage.clientHeight / scale}px`;
      frame.style.left = `${(stage.clientWidth - width * scale) / 2}px`;
      frame.style.transform = `scale(${scale})`;
    });
  };
  const previewSize = new window.ResizeObserver(resizePreviews);
  stages.forEach(({ stage }) => previewSize.observe(stage));
  const widths = element('div', 'segmented icons');
  widths.setAttribute('role', 'group');
  widths.setAttribute('aria-label', 'Variant preview width');
  ['desktop', 'mobile'].forEach((width) => {
    const button = iconButton(width, `${toTitle(width)} variant previews`);
    button.setAttribute('aria-pressed', String(width === 'desktop'));
    button.addEventListener('click', () => {
      compare.dataset.width = width;
      resizePreviews();
      widths.querySelectorAll('button').forEach((other) => {
        other.setAttribute('aria-pressed', String(other === button));
      });
    });
    widths.append(button);
  });
  const refresh = iconButton('refresh', 'Refresh variant previews');
  const status = element('p', 'experiment-status');
  status.setAttribute('role', 'status');
  const toolbar = element('div', 'experiment-toolbar');
  toolbar.append(widths, refresh, status);
  const form = element('form', 'experiment-form');
  const label = element('label', '', 'Describe a new alternative');
  const prompt = element('textarea');
  prompt.id = 'experiment-prompt';
  prompt.rows = 2;
  prompt.maxLength = 4000;
  prompt.required = true;
  prompt.placeholder = 'e.g. Use an editorial split layout, stronger typography and rounded images.';
  label.htmlFor = prompt.id;
  const generate = element('button', 'primary', 'Generate variant');
  generate.type = 'submit';
  generate.prepend(icon('sparkles'));
  const assistant = element('button', '', 'Open AI assistant');
  assistant.type = 'button';
  assistant.addEventListener('click', () => {
    dialog.close();
    studio.showTab('ai');
  });
  const formActions = element('div', 'experiment-form-actions');
  formActions.append(assistant, generate);
  form.append(label, prompt, formActions);
  const note = element('p', 'hint', 'Versions and original snapshots stay in your workspace after finalizing. Switch again whenever you want. Applying code affects every use of this block.');
  const apply = element('button', 'primary', 'Finalize version');
  apply.type = 'button';
  apply.disabled = true;
  apply.prepend(icon('check'));
  const footer = element('footer', 'experiment-footer');
  footer.append(note, apply);
  dialog.append(header, choices, toolbar, compare, form, footer);
  document.body.append(dialog);

  let context;
  let selected = null;
  let source = 'files';
  let variants = [];
  let localRevision;
  let opening = 0;
  let working = false;
  let pollTimer;
  let opener;
  const message = (text, error = false) => {
    status.textContent = text;
    status.dataset.error = String(error);
  };
  const syncApply = () => {
    const usable = selected && (source === 'original' || ['ready', 'applied'].includes(selected.status));
    const active = selected && localRevision === (source === 'original' ? selected.baseRevision : selected.revision);
    apply.disabled = working || !usable || active || !stages.every((stage) => stage.ready);
    const labelText = source === 'original' ? 'Restore original' : 'Finalize version';
    apply.lastChild.textContent = active ? 'Active locally' : labelText;
  };
  const loadPreviews = () => {
    stages.forEach((entry, index) => {
      const stage = entry;
      clearTimeout(stage.timer);
      stage.ready = false;
      stage.state.dataset.error = 'false';
      if (!selected && index === 1) {
        stage.frame = null;
        stage.requestId = null;
        stage.caption.textContent = 'Your next variant';
        const empty = element('div', 'experiment-empty');
        empty.append(
          icon('sparkles'),
          element('strong', '', 'Your alternative will appear here'),
          element('p', 'hint', 'Describe a new design below and choose Generate variant. Your current code stays unchanged.'),
        );
        stage.stage.replaceChildren(empty);
        stage.state.textContent = 'Compare the generated design before finalizing.';
        return;
      }
      stage.requestId = window.crypto.randomUUID();
      const resource = selected ? `/variants/${selected.id}/preview` : '/developer/playground';
      const url = new URL(`${studio.route}${resource}`, window.location.origin);
      url.searchParams.set('requestId', stage.requestId);
      Object.entries(context).forEach(([key, value]) => url.searchParams.set(key, String(value)));
      if (selected && index === 0) {
        url.searchParams.set('current', 'true');
      } else if (selected) {
        url.searchParams.set('source', source);
      }
      const selectedTitle = source === 'original' ? 'Original snapshot' : selected?.title;
      stage.caption.textContent = index === 0 ? 'Current local code' : selectedTitle;
      stage.frame = element('iframe');
      stage.frame.title = `${context.name}: ${stage.caption.textContent}`;
      stage.frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      stage.frame.src = url.href;
      stage.stage.replaceChildren(stage.frame);
      stage.state.textContent = 'Rendering with project styles and the same authored content...';
      stage.state.dataset.error = 'false';
      stage.timer = setTimeout(() => {
        stage.state.textContent = 'Preview is taking longer than expected. Refresh to retry.';
      }, 15000);
    });
    resizePreviews();
    syncApply();
  };
  window.addEventListener('message', (event) => {
    if (!dialog.open || event.origin !== window.location.origin
      || event.data?.type !== 'aem-studio-playground') {
      return;
    }
    const stage = stages.find((entry) => event.source === entry.frame?.contentWindow
      && event.data.requestId === entry.requestId);
    if (!stage) {
      return;
    }
    clearTimeout(stage.timer);
    stage.ready = event.data.status === 'ready';
    stage.state.dataset.error = String(!stage.ready);
    stage.state.textContent = stage.ready ? 'Live rendered preview. Your page content is unchanged.'
      : event.data.message || 'This version could not be rendered.';
    syncApply();
  });
  const renderChoices = () => {
    choices.replaceChildren();
    if (!variants.length) {
      choices.append(element('p', 'hint', 'No alternatives yet. Describe one below, then let your connected AI assistant build it.'));
      return;
    }
    const entries = [
      {
        record: variants[0],
        kind: 'original',
        title: 'Original snapshot',
        detail: variants[0].baseRevision === localRevision ? 'Active locally' : 'Before your first experiment',
      },
      ...variants.map((record) => ({
        record,
        kind: 'files',
        title: record.title,
        detail: record.revision === localRevision ? `Active locally: ${record.prompt}` : `${{
          generating: 'AI is building', ready: 'Ready to compare', applied: 'Previously finalized', interrupted: 'Incomplete generation',
        }[record.status] || record.status}: ${record.prompt}`,
      })),
    ];
    entries.forEach((entry) => {
      const button = element('button', 'experiment-choice');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(selected?.id === entry.record.id && source === entry.kind));
      button.append(element('strong', '', entry.title), element('span', '', entry.detail));
      button.title = entry.detail;
      button.disabled = working;
      button.addEventListener('click', () => {
        selected = entry.record;
        source = entry.kind;
        renderChoices();
        loadPreviews();
      });
      choices.append(button);
    });
  };
  const load = async ({ preview = true } = {}) => {
    const expected = opening;
    const result = await studio.request(`${studio.route}/variants?name=${encodeURIComponent(context.name)}`);
    if (expected !== opening || !dialog.open) {
      return;
    }
    variants = result.variants;
    localRevision = result.currentRevision;
    selected = variants.find(({ id }) => id === selected?.id) || variants.at(-1) || null;
    renderChoices();
    if (preview) {
      loadPreviews();
    } else {
      syncApply();
    }
    clearTimeout(pollTimer);
    if (variants.some((record) => record.status === 'generating')) {
      pollTimer = setTimeout(async () => {
        try {
          await load({ preview: true });
        } catch (error) {
          message(error.message, true);
        }
      }, 2000);
    }
  };
  refresh.addEventListener('click', async () => {
    try {
      await load();
    } catch (error) {
      message(error.message, true);
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (working || !prompt.value.trim()) {
      return;
    }
    working = true;
    generate.disabled = true;
    syncApply();
    try {
      if (studio.dirty) {
        throw new Error('Save your current page first so the AI and previews use the latest block content.');
      }
      const snapshot = await studio.mutate(`${studio.route}/agent/state`, 'POST', {});
      if (snapshot.state !== 'ready' || snapshot.permissions.length) {
        throw new Error('Connect an idle AI assistant using Open AI assistant, then return to this block.');
      }
      const body = { ...context, prompt: prompt.value.trim() };
      const record = await new Promise((resolve, reject) => {
        studio.emit('variant-generate', { body, resolve, reject });
      });
      selected = record;
      source = 'files';
      prompt.value = '';
      dialog.close();
      studio.showTab('ai');
      studio.message(`${record.title} is being built in your Studio workspace. Use Compare variants in the assistant when it finishes.`);
    } catch (error) {
      message(error.message, true);
    } finally {
      working = false;
      generate.disabled = false;
      syncApply();
    }
  });
  apply.addEventListener('click', async () => {
    if (apply.disabled) {
      return;
    }
    const record = selected;
    const kind = source;
    const confirmed = await studio.confirm({
      title: kind === 'original' ? `Restore original ${context.name}?` : `Finalize ${record.title}?`,
      description: `This replaces the shared JS/CSS for ${context.name} locally, changing every use of that block. All saved versions remain available to switch again. Nothing is published.`,
      confirmLabel: kind === 'original' ? 'Restore original' : 'Replace local code',
    });
    if (!confirmed || working || !dialog.open) {
      return;
    }
    working = true;
    generate.disabled = true;
    renderChoices();
    syncApply();
    try {
      await studio.mutate(`${studio.route}/variants/${record.id}/finalize`, 'POST', {
        source: kind,
        revision: kind === 'original' ? record.baseRevision : record.revision,
        currentRevision: localRevision,
        confirm: true,
      });
      studio.emit('project-changed');
      studio.refreshPreview();
      await load();
      message(kind === 'original' ? 'Original restored locally. Your alternatives are still available.'
        : `${record.title} is now the shared local block. Keep comparing or create another alternative.`);
    } catch (error) {
      message(error.message, true);
    } finally {
      working = false;
      generate.disabled = false;
      renderChoices();
      syncApply();
    }
  });
  dialog.addEventListener('close', () => {
    opening += 1;
    clearTimeout(pollTimer);
    stages.forEach((entry) => {
      const stage = entry;
      clearTimeout(stage.timer);
      stage.stage.replaceChildren();
      stage.frame = null;
      stage.ready = false;
    });
    if (opener?.isConnected) {
      opener.focus({ preventScroll: true });
    }
  });
  studio.on('block-variants', async ({ node, id }) => {
    if (working || dialog.open || studio.busy) {
      return;
    }
    if (node && (!isBlock(node) || !studio.editor?.contains(node))) {
      return;
    }
    if (studio.dirty) {
      if (!await studio.confirm({
        title: 'Save before trying variants?',
        description: 'The AI and comparison previews use saved authored content. Save your page locally before experimenting.',
        confirmLabel: 'Save and continue',
      })) {
        return;
      }
      await studio.save();
      if (studio.dirty) {
        return;
      }
    }
    opener = document.activeElement;
    if (node) {
      const { name } = blockInfo(node);
      const occurrences = [...studio.editor.querySelectorAll(':scope > div > *')]
        .filter((entry) => isBlock(entry) && blockInfo(entry).name === name);
      context = { name, page: studio.pagePath, index: occurrences.indexOf(node) };
      selected = null;
      source = 'files';
    }
    opening += 1;
    const expected = opening;
    try {
      if (id) {
        const record = await studio.request(`${studio.route}/variants/${id}`);
        if (expected !== opening) {
          return;
        }
        context = { name: record.name, page: record.page, index: record.index };
        selected = record;
        source = 'files';
      }
      heading.textContent = `${toTitle(context.name)} variants`;
      choices.replaceChildren();
      selected = selected?.name === context.name ? selected : null;
      stages.forEach((entry) => {
        const stage = entry;
        stage.ready = false;
        stage.state.textContent = 'Create or choose a saved version to compare.';
      });
      message('Loading saved workspace versions...');
      dialog.showModal();
      syncApply();
      await load();
      if (expected === opening && dialog.open) {
        message(variants.length ? 'Select a version to compare. Finalizing never deletes your alternatives.'
          : 'Connect an AI assistant, then describe your first alternative below.');
      }
    } catch (error) {
      if (dialog.open) {
        message(error.message, true);
      } else {
        studio.message(error.message, true);
      }
    }
  });
}
