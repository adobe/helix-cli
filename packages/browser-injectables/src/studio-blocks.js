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
import {
  blockInfo, isBlock, setBlockInfo, toDiv, toTable, usesTables,
} from './studio-model.js';
import { icon, iconButton } from './studio-icons.js';
import { toggleForm } from './studio-pages.js';
import blockThumbnail from './studio-block-thumbnails.js';

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function existingBlock(editor, name) {
  return [...editor.querySelectorAll(':scope > div > *')]
    .find((candidate) => isBlock(candidate) && blockInfo(candidate).name === name);
}

function pagesText(usage) {
  if (!usage.length) {
    return 'Unused';
  }
  return `${usage.length} page${usage.length > 1 ? 's' : ''}`;
}

function createVariantPreview(studio, insert) {
  const dialog = element('dialog', { className: 'studio-dialog block-variants' });
  dialog.setAttribute('aria-labelledby', 'block-variants-title');
  dialog.innerHTML = `<header class="block-preview-heading"><h2 id="block-variants-title"></h2></header>
    <form class="variant-controls"><label>Saved style<select name="style"></select></label>
    <label>Variant classes<input name="variants" maxlength="256" placeholder="e.g. dark compact" spellcheck="false"></label>
    <button type="submit">Preview</button></form>
    <p class="hint variant-help"></p><p class="hint variant-status" role="status"></p>
    <div class="variant-stage"></div><footer><button type="button" class="primary variant-use" disabled></button></footer>`;
  const close = iconButton('close', 'Close style preview');
  dialog.querySelector('header').append(close);
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const choices = form.elements.style;
  const input = form.elements.variants;
  const stage = dialog.querySelector('.variant-stage');
  const status = dialog.querySelector('.variant-status');
  const use = dialog.querySelector('.variant-use');
  let block;
  let target;
  let editor;
  let trigger;
  let samples = [];
  let sample;
  let frame;
  let requestId;
  let generation = 0;
  let timer;
  let previewed = [];
  const load = () => {
    clearTimeout(timer);
    use.disabled = true;
    const variants = [...new Set(input.value.trim().split(/\s+/).filter(Boolean))];
    if (variants.length > 12 || variants.some((value) => !/^[a-z][a-z0-9-]*$/.test(value))) {
      status.textContent = 'Use up to 12 lowercase CSS class names, separated by spaces.';
      return;
    }
    previewed = variants;
    requestId = window.crypto.randomUUID();
    const url = new URL(`${studio.route}/developer/playground`, window.location.origin);
    Object.entries({
      name: block.name,
      page: sample?.page || '',
      index: sample?.index || 0,
      variant: variants.join(' '),
      variantMode: 'replace',
      requestId,
    }).forEach(([key, value]) => url.searchParams.set(key, String(value)));
    frame = element('iframe', { title: `${block.title} style preview`, src: url.href });
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    stage.replaceChildren(frame);
    status.textContent = 'Loading the project block…';
    timer = setTimeout(() => {
      status.textContent = 'The preview is taking longer to load. Check the block code, then choose Preview to retry.';
    }, 15000);
  };
  window.addEventListener('message', (event) => {
    if (!dialog.open || event.source !== frame?.contentWindow
      || event.origin !== window.location.origin
      || event.data?.type !== 'aem-studio-playground' || event.data.requestId !== requestId) {
      return;
    }
    clearTimeout(timer);
    use.disabled = event.data.status !== 'ready';
    status.textContent = use.disabled ? event.data.message || 'The block could not be rendered.'
      : 'Preview ready. This uses saved sample content; your page is unchanged.';
  });
  input.addEventListener('input', () => {
    use.disabled = true;
    requestId = null;
    clearTimeout(timer);
    status.textContent = 'Choose Preview to try these classes before using them.';
  });
  choices.addEventListener('change', () => {
    input.value = choices.value;
    sample = samples.find((item) => item.variants.join(' ') === choices.value) || samples[0];
    load();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    load();
  });
  use.addEventListener('click', async () => {
    if (use.disabled || studio.busy) {
      return;
    }
    if (editor !== studio.editor || (target && !editor?.contains(target))) {
      use.disabled = true;
      status.textContent = 'The document changed. Close this preview and choose the block again.';
      return;
    }
    if (target) {
      studio.transaction(() => {
        setBlockInfo(target, block.name, previewed);
        return target;
      });
      studio.select(target);
      studio.message(`${block.title} style applied. Save locally to update the page preview.`);
    } else if (!await insert(block, previewed, sample?.html
      || `<div class="${block.name}"><div><div><p>Edit ${block.name} content here.</p></div></div></div>`)) {
      return;
    }
    dialog.close();
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    generation += 1;
    clearTimeout(timer);
    frame = null;
    stage.replaceChildren();
    if (trigger?.isConnected) {
      trigger.focus({ preventScroll: true });
    }
  });
  return async (selected, control) => {
    block = selected;
    editor = studio.editor;
    target = isBlock(studio.selected) && blockInfo(studio.selected).name === block.name
      ? studio.selected : null;
    trigger = control;
    generation += 1;
    const current = generation;
    samples = [];
    sample = null;
    choices.replaceChildren(element('option', { value: '', textContent: 'Default' }));
    input.value = target ? blockInfo(target).variants.join(' ') : '';
    use.textContent = target ? 'Apply this version' : 'Insert this version';
    use.disabled = true;
    dialog.querySelector('h2').textContent = `${block.title} styles`;
    dialog.querySelector('.variant-help').textContent = `Uses styles defined in blocks/${block.name}/${block.name}.css. Class names do not generate new CSS.`;
    status.textContent = 'Finding saved project styles…';
    dialog.showModal();
    close.focus();
    try {
      const library = await studio.request(`${studio.route}/developer/library`);
      if (current !== generation || !dialog.open) {
        return;
      }
      samples = library.blocks.find((item) => item.name === block.name)?.samples || [];
      const styles = new Set(samples.map((item) => item.variants.join(' ')));
      if (input.value) {
        styles.add(input.value);
      }
      styles.delete('');
      choices.append(...[...styles].map((value) => element('option', { value, textContent: value })));
      choices.value = input.value;
      sample = samples.find((item) => item.variants.join(' ') === input.value) || samples[0];
      load();
    } catch (error) {
      if (current === generation && dialog.open) {
        status.textContent = error.message;
      }
    }
  };
}

function createBlockPreview(route) {
  const dialog = element('dialog', { className: 'studio-dialog block-preview' });
  dialog.setAttribute('aria-labelledby', 'block-preview-title');
  const title = element('h2', { id: 'block-preview-title' });
  const status = element('p', { className: 'hint' });
  status.setAttribute('role', 'status');
  const stage = element('div', { className: 'block-preview-stage' });
  const widths = element('div', { className: 'segmented icons' });
  widths.setAttribute('role', 'group');
  widths.setAttribute('aria-label', 'Block preview width');
  for (const [width, name] of [['desktop', 'Desktop'], ['mobile', 'Mobile']]) {
    const button = iconButton(width, `${name} block preview`);
    button.setAttribute('aria-pressed', String(width === 'desktop'));
    button.addEventListener('click', () => {
      stage.dataset.width = width;
      [...widths.children].forEach((control) => control.setAttribute('aria-pressed', String(control === button)));
    });
    widths.append(button);
  }
  const reload = iconButton('refresh', 'Reload block preview');
  const close = iconButton('close', 'Close block preview');
  const tools = element('div', { className: 'block-preview-tools' }, widths, reload, close);
  const heading = element('header', { className: 'block-preview-heading' }, title, tools);
  const note = element('span', { className: 'hint', textContent: 'Preview only · nothing is installed or inserted.' });
  dialog.append(
    heading,
    element('div', { className: 'block-preview-caption' }, status),
    stage,
    element('footer', { className: 'block-preview-footer' }, note),
  );
  document.body.append(dialog);
  let frame;
  let address;
  let blockTitle;
  let source;
  let local = false;
  let trigger;
  let timer;

  const load = () => {
    clearTimeout(timer);
    const current = element('iframe', {
      title: `${blockTitle} block example`,
      referrerPolicy: 'no-referrer',
    });
    // Examples can run their demos, but cannot open windows or navigate Studio. The local
    // playground renders this project's own block code, so its module scripts need the origin.
    const sameOrigin = new URL(address).origin === window.location.origin;
    current.setAttribute('sandbox', sameOrigin && !local ? 'allow-scripts' : 'allow-scripts allow-same-origin');
    status.textContent = local ? 'Loading the project block…' : `Loading ${source} example…`;
    stage.setAttribute('aria-busy', 'true');
    current.addEventListener('load', () => {
      if (frame !== current || !dialog.open) {
        return;
      }
      clearTimeout(timer);
      stage.setAttribute('aria-busy', 'false');
      status.textContent = local
        ? 'Project block · rendered with your code and sample content, separate from your document'
        : `${source} example · separate from your document`;
    });
    current.addEventListener('error', () => {
      if (frame === current && dialog.open) {
        clearTimeout(timer);
        stage.setAttribute('aria-busy', 'false');
        status.textContent = 'Could not load the example. Check your connection and use Reload block preview.';
      }
    });
    current.src = address;
    frame = current;
    stage.replaceChildren(current);
    timer = setTimeout(() => {
      if (frame === current && dialog.open) {
        stage.setAttribute('aria-busy', 'false');
        status.textContent = 'The example is taking longer to load. You can retry with Reload block preview.';
      }
    }, 15000);
  };
  close.addEventListener('click', () => dialog.close());
  reload.addEventListener('click', load);
  dialog.addEventListener('close', () => {
    if (dialog.open) {
      return;
    }
    clearTimeout(timer);
    frame = null;
    stage.replaceChildren();
    if (trigger?.isConnected) {
      trigger.focus({ preventScroll: true });
    }
  });
  return (block, control) => {
    const url = new URL(block.exampleUrl, window.location.href);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      return;
    }
    local = Boolean(block.local) && url.origin === window.location.origin
      && url.pathname === `${route}/developer/playground`;
    address = url.href;
    blockTitle = block.title;
    source = block.inBlocksUI ? 'Project block' : 'Adobe collection';
    trigger = control;
    title.textContent = `${block.title} preview`;
    stage.dataset.width = 'desktop';
    widths.firstElementChild.setAttribute('aria-pressed', 'true');
    widths.lastElementChild.setAttribute('aria-pressed', 'false');
    dialog.showModal();
    load();
    close.focus();
  };
}

// eslint-disable-next-line import/prefer-default-export
export function initBlockPicker(studio) {
  const list = document.querySelector('#block-list');
  if (!list) {
    return;
  }
  const search = document.querySelector('#block-search');
  const feedback = document.querySelector('#block-feedback');
  const refreshButton = document.querySelector('#block-refresh');
  const target = document.querySelector('#insert-target');
  const createForm = document.querySelector('#new-block-form');
  const createInput = document.querySelector('#new-block-name');
  const createToggle = document.querySelector('#new-block-toggle');
  const showPreview = createBlockPreview(studio.route);
  let blocks = [];
  let filter = 'all';
  let collectionError = null;
  let generation = 0;
  createForm.querySelector('button').dataset.idle = '';
  createToggle?.addEventListener('click', () => toggleForm(createToggle, createForm));

  const say = (text) => {
    feedback.textContent = text;
  };

  const describeTarget = () => {
    if (!target) {
      return;
    }
    const section = studio.targetSection();
    const sections = studio.editor ? [...studio.editor.children] : [];
    target.lastElementChild.textContent = section
      ? `Inserts after section ${sections.indexOf(section) + 1}`
      : 'Inserts at the end of the page';
  };

  const run = async (task) => {
    if (studio.busy) {
      return false;
    }
    studio.setBusy(true);
    try {
      return await task();
    } catch (error) {
      studio.message(error.message, true);
      return false;
    } finally {
      studio.setBusy(false);
    }
  };

  const install = async (block) => {
    studio.message(`Installing ${block.title}…`);
    const installed = await studio.mutate(`${studio.route}/blocks/${block.name}/install`, 'POST', {
      source: 'collection',
    });
    Object.assign(block, installed, { usage: block.usage });
    studio.refreshPreview();
  };

  const insert = (block, variants, previewHtml) => run(async () => {
    const editor = studio.editor;
    if (!editor) {
      throw new Error('Open a page before inserting blocks.');
    }
    let installed = false;
    if (!block.inProject) {
      await install(block);
      installed = true;
    }
    let node = previewHtml
      ? new DOMParser().parseFromString(previewHtml, 'text/html').body.firstElementChild
      : existingBlock(editor, block.name)?.cloneNode(true);
    let note = node ? 'Copied from this page.' : '';
    if (!node) {
      const sourceName = !block.usage.length
        ? (block.sampleSource || (block.inCollection ? 'collection' : 'project')) : 'project';
      const sample = await studio.mutate(`${studio.route}/blocks/${block.name}/sample`, 'POST', { source: sourceName, page: studio.pagePath });
      node = new DOMParser().parseFromString(sample.html, 'text/html').body.firstElementChild;
      if (sample.starter) {
        note = 'Starter content: replace it with your own.';
      } else {
        note = sample.from ? `Copied from ${sample.from}.`
          : `Sample content from ${sample.source === 'blocks-ui' ? 'this project' : 'the Adobe block collection'}.`;
      }
    }
    if (!node) {
      throw new Error('The block sample is empty.');
    }
    const doc = editor.ownerDocument;
    node = doc.importNode(node, true);
    node.removeAttribute('id');
    node.removeAttribute('data-studio-selected');
    node.querySelectorAll('[id], [data-studio-selected]').forEach((child) => {
      child.removeAttribute('id');
      child.removeAttribute('data-studio-selected');
    });
    if (variants) {
      setBlockInfo(node, block.name, variants);
    }
    const shaped = usesTables(editor) ? toTable(node, doc) : toDiv(node, doc);
    const placed = studio.transaction(() => {
      const section = doc.createElement('div');
      section.append(shaped);
      const after = studio.targetSection();
      if (after) {
        after.after(section);
      } else {
        editor.append(section);
      }
      return shaped;
    });
    if (!placed) {
      throw new Error('Open a page before inserting blocks.');
    }
    studio.select(placed);
    // eslint-disable-next-line no-use-before-define
    render();
    studio.message(`${installed ? `Installed blocks/${block.name}/. ` : ''}${block.title} inserted. ${note}`);
    return true;
  });
  const tryStyles = createVariantPreview(studio, insert);

  const remove = async (block) => {
    if (studio.busy || !(await studio.confirm({
      title: 'Delete this block?',
      description: `The JavaScript and CSS in blocks/${block.name}/ will be deleted. This cannot be undone in Studio.`,
      confirmLabel: 'Delete block',
      danger: true,
    }))) {
      return;
    }
    run(async () => {
      await studio.mutate(`${studio.route}/blocks/${block.name}`, 'DELETE');
      studio.message(`Removed blocks/${block.name}/.`);
      // eslint-disable-next-line no-use-before-define
      await load();
    });
  };

  const control = (button, onClick, { blocked = '', edit = false } = {}) => {
    const node = button;
    node.dataset.idle = '';
    if (edit) {
      node.dataset.edit = '';
    }
    if (blocked) {
      node.dataset.blocked = 'true';
      node.dataset.tip = blocked;
    }
    node.disabled = studio.busy || !!blocked || (edit && !studio.editor);
    node.addEventListener('click', onClick);
    return node;
  };

  const textButton = (text, className, iconName) => {
    const node = element('button', { type: 'button', className: `with-text ${className}` });
    if (iconName) {
      node.append(icon(iconName));
    }
    node.append(text);
    return node;
  };

  const link = (iconName, label, href, external = true) => {
    const node = element('a', { href, className: 'icon-button' }, icon(iconName));
    node.setAttribute('aria-label', label);
    node.dataset.tip = label;
    if (external) {
      Object.assign(node, { target: '_blank', rel: 'noopener noreferrer' });
    }
    return node;
  };

  const badge = (block) => {
    if (block.system) {
      return element('span', { className: 'badge', textContent: 'Site-wide' });
    }
    if (block.inProject) {
      return element('span', { className: 'badge project', textContent: block.origin === 'collection' ? 'Installed' : 'Project' });
    }
    return element('span', { className: 'badge collection', textContent: 'Collection' });
  };

  // Cards are keyed by block name so their live thumbnails are not reloaded on every
  // search, filter or insert. Thumbnails refresh when the catalog is fetched again.
  const cards = new Map();
  const empty = element('li', { className: 'empty' });
  let loaded = 0;
  const render = () => {
    const query = search.value.trim().toLowerCase();
    const counts = {
      all: blocks.length,
      project: blocks.filter((block) => block.inProject).length,
      collection: blocks.filter((block) => block.inCollection).length,
    };
    document.querySelectorAll('#block-filter button').forEach((entry) => {
      const button = entry;
      const labels = { all: 'All', project: 'Project', collection: 'AEM collection' };
      button.textContent = `${labels[button.dataset.filter]} (${counts[button.dataset.filter]})`;
    });
    const matches = (block) => (filter === 'all'
      || (filter === 'project' && block.inProject)
      || (filter === 'collection' && block.inCollection))
      && `${block.name} ${block.description}`.toLowerCase().includes(query);
    let previous = null;
    let shown = 0;
    for (const block of blocks) {
      const tools = element('div', { className: 'card-tools' });
      if (block.editorUrl) {
        tools.append(link('code', 'Open code in VS Code', block.editorUrl, false));
      } else if (block.sourceUrl) {
        tools.append(link('code', 'View source on GitHub', block.sourceUrl));
      }
      if (block.inProject && !block.system) {
        const reason = block.usage.length ? `Used on ${block.usage.join(', ')}` : '';
        tools.append(control(iconButton('delete', `Remove ${block.title} from project`), () => remove(block), { blocked: reason }));
      }
      if (block.system) {
        // Header and footer render on every page from the /nav and /footer fragments.
        const fragment = block.name === 'header' ? '/nav' : '/footer';
        tools.append(control(textButton(`Edit ${fragment}`, 'quiet'), () => studio.open(fragment)));
      } else {
        if (block.inProject) {
          const styles = iconButton('wand', `Try styles for ${block.title}`);
          tools.append(control(styles, () => tryStyles(block, styles), { edit: true }));
        }
        if (!block.inProject) {
          tools.append(control(iconButton('download', 'Install without inserting'), () => run(async () => {
            await install(block);
            studio.message(`Installed blocks/${block.name}/.`);
            render();
          }), { blocked: block.conflict }));
        }
        const insertButton = control(iconButton('add', `Insert ${block.title}`, { className: 'primary' }), () => insert(block), { edit: true, blocked: block.conflict });
        insertButton.dataset.tip = block.conflict || (block.inProject ? `Insert ${block.title}`
          : 'Install from the Adobe collection and insert');
        tools.append(insertButton);
      }
      const meta = element('small', { className: 'meta', textContent: pagesText(block.usage) });
      if (block.usage.length) {
        meta.title = block.usage.join('\n');
      }
      const about = element('summary', { className: 'icon-button' }, icon('info'));
      about.setAttribute('aria-label', `About ${block.title}`);
      about.dataset.tip = block.description;
      const information = element(
        'details',
        { className: 'block-info' },
        about,
        element('p', { className: 'block-description', textContent: block.description }),
      );
      information.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && information.open) {
          information.open = false;
          about.focus();
          event.stopPropagation();
        }
      });
      let entry = cards.get(block.name);
      if (!entry) {
        const card = element('li', { className: 'card' });
        card.dataset.name = block.name;
        entry = { card };
        cards.set(block.name, entry);
      }
      const previewUrl = block.livePreview
        ? `${studio.route}/developer/playground?name=${encodeURIComponent(block.name)}&requestId=thumbnail-${loaded}`
        : null;
      const key = previewUrl || `static|${block.exampleUrl || ''}`;
      if (entry.key !== key) {
        const thumbnail = blockThumbnail(block, showPreview, { previewUrl });
        if (entry.thumbnail) {
          entry.thumbnail.replaceWith(thumbnail);
        } else {
          entry.card.prepend(thumbnail);
        }
        entry.thumbnail = thumbnail;
        entry.key = key;
      }
      while (entry.thumbnail.nextSibling) {
        entry.thumbnail.nextSibling.remove();
      }
      entry.card.append(
        element('div', { className: 'card-head' }, icon('block'), element('strong', { textContent: block.title }), badge(block), information),
        ...(block.conflict ? [element('p', { className: 'hint', textContent: block.conflict })] : []),
        element('div', { className: 'card-foot' }, meta, tools),
      );
      entry.card.hidden = !matches(block);
      shown += entry.card.hidden ? 0 : 1;
      // Keep catalog order without moving cards that are already in place.
      const next = previous ? previous.nextSibling : list.firstChild;
      if (entry.card !== next) {
        list.insertBefore(entry.card, next);
      }
      previous = entry.card;
    }
    const names = new Set(blocks.map(({ name }) => name));
    for (const [name, entry] of cards) {
      if (!names.has(name)) {
        entry.card.remove();
        cards.delete(name);
      }
    }
    empty.textContent = blocks.length ? 'No blocks match.' : 'No blocks yet.';
    if (shown) {
      empty.remove();
    } else {
      list.append(empty);
    }
  };

  const load = async ({ refresh = false } = {}) => {
    generation += 1;
    const current = generation;
    say('Loading blocks…');
    refreshButton.disabled = true;
    try {
      const local = await studio.request(`${studio.route}/blocks?source=project`);
      if (current !== generation) {
        return;
      }
      ({ blocks } = local);
      loaded = current;
      render();
      say(`${blocks.length} in project · Checking Adobe collection…`);
      const result = await studio.request(`${studio.route}/blocks${refresh ? '?refresh=true' : ''}`);
      if (current !== generation) {
        return;
      }
      ({ blocks, collectionError } = result);
      render();
      const installed = blocks.filter((block) => block.inProject).length;
      const collection = blocks.filter((block) => block.inCollection).length;
      const available = blocks.filter((block) => block.inCollection && !block.inProject).length;
      say(`${installed} in project · ${collection} in Adobe collection (${available} not installed)${collectionError ? `. ${collectionError}` : ''}`);
    } catch (error) {
      if (current === generation) {
        say(`${error.message} Use Refresh to retry.`);
      }
    } finally {
      if (current === generation) {
        refreshButton.disabled = false;
      }
    }
  };

  const options = [...document.querySelectorAll('#block-filter button')];
  options.forEach((option) => option.addEventListener('click', () => {
    filter = option.dataset.filter;
    options.forEach((other) => other.setAttribute('aria-pressed', String(other === option)));
    render();
  }));
  createForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = createInput.value.trim().toLowerCase();
    run(async () => {
      await studio.mutate(`${studio.route}/blocks`, 'POST', { name });
      createInput.value = '';
      await load();
      toggleForm(createToggle, createForm, false);
      studio.message(`Created blocks/${name}/. Style it in ${name}.css.`);
      search.value = name;
      render();
    });
  });
  refreshButton.addEventListener('click', () => load({ refresh: true }));
  search.addEventListener('input', render);
  studio.on('select', describeTarget);
  studio.on('page', describeTarget);
  studio.on('change', describeTarget);
  studio.on('saved', () => load());
  studio.on('project-changed', () => load());
  studio.on('insert-block', async ({ name, resolve, reject }) => {
    try {
      const result = await studio.request(`${studio.route}/blocks?source=project`);
      const block = result.blocks.find((entry) => entry.name === name && entry.inProject);
      if (!block || block.conflict || ['header', 'footer'].includes(name)) {
        throw Error('Choose an installed, insertable project block.');
      }
      if (!await insert(block)) {
        throw Error('Studio could not insert the block. Check its error before retrying.');
      }
      resolve();
    } catch (error) {
      reject(error);
    }
  });
  load();
}
