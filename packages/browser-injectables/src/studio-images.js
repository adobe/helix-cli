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
/* global FileReader */
import { icon } from './studio-icons.js';
import { isBlock, isSection } from './studio-model.js';

const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];
const LIMIT = 10 * 1024 * 1024;
const MARK = 'data-studio-selected';

function readData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function isCell(element) {
  return ['TD', 'TH'].includes(element.tagName)
    || (element.tagName === 'DIV' && isBlock(element.parentElement?.parentElement));
}

/**
 * Places new image paragraphs after the content item at the caret, inside the block cell or
 * section that holds it, or at the end of the target section.
 */
export function placeNodes(editor, range, nodes, fallback) {
  let start = range?.startContainer;
  if (start && !editor.contains(start)) {
    start = null;
  }
  let current = start?.nodeType === 1 ? start : start?.parentElement;
  let child = null;
  let container = null;
  while (current && current !== editor) {
    if (isSection(current) || isCell(current)) {
      container = current;
      break;
    }
    if (isBlock(current)) {
      container = current.parentElement;
      child = current;
      break;
    }
    child = current;
    current = current.parentElement;
  }
  if (container && child) {
    child.after(...nodes);
    return nodes[0];
  }
  if (!container) {
    container = fallback || [...editor.children].reverse().find(isSection);
  }
  if (!container) {
    container = editor.ownerDocument.createElement('div');
    editor.append(container);
  }
  container.append(...nodes);
  return nodes[0];
}

function createPicture(doc, src) {
  const paragraph = doc.createElement('p');
  const picture = doc.createElement('picture');
  const img = doc.createElement('img');
  img.setAttribute('src', src);
  img.setAttribute('alt', '');
  picture.append(img);
  paragraph.append(picture);
  return paragraph;
}

// eslint-disable-next-line import/prefer-default-export
export function initImages(studio) {
  const button = document.querySelector('#insert-image');
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = TYPES.join(',');
  picker.hidden = true;
  picker.setAttribute('aria-hidden', 'true');
  document.body.append(picker);
  let action = null;
  let bar = null;
  let current = null;

  const caret = () => {
    const selection = studio.editor?.ownerDocument.defaultView.getSelection();
    return selection?.rangeCount && studio.editor.contains(selection.getRangeAt(0).startContainer)
      ? selection.getRangeAt(0).cloneRange() : null;
  };

  const hideBar = () => {
    current?.removeAttribute(MARK);
    current = null;
    if (bar) {
      bar.hidden = true;
    }
  };

  const placeBar = () => {
    if (!bar) {
      return;
    }
    if (!current?.isConnected || studio.busy || !studio.editor?.contains(current)) {
      hideBar();
      return;
    }
    const view = current.ownerDocument.defaultView;
    const bounds = current.getBoundingClientRect();
    bar.hidden = false;
    const left = Math.max(4, Math.min(bounds.left, view.innerWidth - bar.offsetWidth - 4));
    bar.style.left = `${left + view.scrollX}px`;
    bar.style.top = `${bounds.bottom + view.scrollY + 6}px`;
  };

  const showBar = (img) => {
    if (current !== img) {
      hideBar();
    }
    current = img;
    img.setAttribute(MARK, '');
    placeBar();
  };

  const upload = async (editor, files) => {
    const results = [];
    studio.setBusy(true, 'Uploading image…');
    try {
      for (const file of files) {
        if (!TYPES.includes(file.type)) {
          throw new Error(`${file.name || 'This file'} is not a supported image. Use PNG, JPEG, GIF, WebP or AVIF.`);
        }
        if (file.size > LIMIT) {
          throw new Error(`${file.name || 'This image'} is larger than 10 MB.`);
        }
        // eslint-disable-next-line no-await-in-loop
        const data = await readData(file);
        // eslint-disable-next-line no-await-in-loop
        results.push(await studio.mutate(`${studio.route}/media`, 'POST', { page: studio.pagePath, data }));
      }
    } catch (error) {
      studio.message(error.message, true);
      return [];
    } finally {
      studio.setBusy(false);
    }
    return studio.editor === editor ? results : [];
  };

  const insert = async (files, range) => {
    const editor = studio.editor;
    if (!editor || studio.busy || !files.length) {
      return;
    }
    const uploaded = await upload(editor, files);
    if (!uploaded.length) {
      return;
    }
    const doc = editor.ownerDocument;
    const nodes = uploaded.map(({ src }) => createPicture(doc, src));
    const placed = studio.transaction(() => placeNodes(
      editor,
      range?.startContainer.isConnected ? range : null,
      nodes,
      studio.targetSection(),
    ));
    if (placed) {
      const img = placed.querySelector('img');
      img.scrollIntoView({ block: 'nearest' });
      showBar(img);
      studio.message(`${nodes.length === 1 ? 'Image' : `${nodes.length} images`} added. Add alt text from the image toolbar, then save.`);
    }
  };

  const replace = async (img, file) => {
    const editor = studio.editor;
    if (!editor || studio.busy || !img?.isConnected) {
      return;
    }
    const [uploaded] = await upload(editor, [file]);
    if (!uploaded || !img.isConnected) {
      return;
    }
    const changed = studio.transaction(() => {
      img.closest('picture')?.querySelectorAll('source').forEach((source) => source.remove());
      ['srcset', 'width', 'height'].forEach((name) => img.removeAttribute(name));
      img.setAttribute('src', uploaded.src);
      return img;
    });
    if (changed) {
      showBar(img);
      studio.message('Image replaced. Save to keep the change.');
    }
  };

  const editAlt = async (img) => {
    const value = await studio.prompt({
      title: 'Image alt text',
      description: 'Describe what the image shows for people using screen readers and when it cannot load.',
      label: 'Alt text',
      value: img.getAttribute('alt') || '',
      placeholder: 'A person hiking at sunrise',
      confirmLabel: 'Save alt text',
    });
    if (value === null || !img.isConnected || studio.busy) {
      return;
    }
    if (studio.transaction(() => {
      if (img.getAttribute('alt') === value) {
        return false;
      }
      img.setAttribute('alt', value);
      return img;
    }) !== false) {
      studio.message('Alt text updated.');
    }
    placeBar();
  };

  const remove = (img) => {
    if (!img?.isConnected || studio.busy) {
      return;
    }
    const media = img.closest('picture') || img;
    const parent = media.parentElement;
    const alone = parent?.tagName === 'P' && parent.children.length === 1 && !parent.textContent.trim();
    hideBar();
    if (studio.transaction(() => (alone ? parent : media).remove()) !== false) {
      studio.message('Image removed. Use Undo to restore it.');
    }
  };

  const choose = (next) => {
    action = next;
    picker.value = '';
    picker.multiple = next.kind === 'insert';
    picker.click();
  };

  picker.addEventListener('change', () => {
    const files = [...picker.files];
    const next = action;
    action = null;
    if (!files.length || !next) {
      return;
    }
    if (next.kind === 'replace') {
      replace(next.img, files[0]);
    } else {
      insert(files, next.range);
    }
  });

  if (button) {
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      if (studio.editor && !studio.busy) {
        choose({ kind: 'insert', range: caret() });
      }
    });
  }

  const attach = () => {
    bar = null;
    current = null;
    const editor = studio.editor;
    if (!editor) {
      return;
    }
    const doc = editor.ownerDocument;
    bar = doc.createElement('div');
    bar.className = 'studio-image-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Image');
    bar.hidden = true;
    [['replace', 'Replace', 'image'], ['alt', 'Alt text', 'text'], ['remove', 'Remove', 'delete']].forEach(([kind, label, name]) => {
      const control = doc.createElement('button');
      control.type = 'button';
      control.dataset.imageAction = kind;
      control.append(doc.importNode(icon(name), true), label);
      control.addEventListener('mousedown', (event) => event.preventDefault());
      control.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const img = current;
        if (!img?.isConnected || studio.busy) {
          return;
        }
        if (kind === 'replace') {
          choose({ kind: 'replace', img });
        } else if (kind === 'alt') {
          editAlt(img);
        } else {
          remove(img);
        }
      });
      bar.append(control);
    });
    doc.documentElement.append(bar);
    doc.addEventListener('click', (event) => {
      if (bar.contains(event.target)) {
        return;
      }
      const img = event.target.closest?.('img');
      if (img && editor.contains(img)) {
        showBar(img);
      } else {
        hideBar();
      }
    });
    doc.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        hideBar();
      }
    });
    doc.defaultView.addEventListener('resize', placeBar);
    doc.defaultView.addEventListener('scroll', placeBar);
  };

  studio.on('image-files', ({ files, x, y }) => {
    const editor = studio.editor;
    if (!editor) {
      return;
    }
    let range = caret();
    if (x !== undefined) {
      const doc = editor.ownerDocument;
      if (doc.caretRangeFromPoint) {
        range = doc.caretRangeFromPoint(x, y) || range;
      } else if (doc.caretPositionFromPoint) {
        const position = doc.caretPositionFromPoint(x, y);
        if (position) {
          range = doc.createRange();
          range.setStart(position.offsetNode, position.offset);
        }
      }
    }
    insert(files, range);
  });
  studio.on('page', attach);
  studio.on('change', placeBar);
}
