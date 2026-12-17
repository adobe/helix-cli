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
import {
  addColumn, addRow, blockInfo, columnCount, excerpt, isBlock, isSection, removeColumn,
  rowsOf, sectionStyle, setBlockInfo, setSectionStyle, toBlockName, toTitle, usesTables,
} from './studio-model.js';
import { icon, iconButton } from './studio-icons.js';

const MARK = 'data-studio-selected';

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function label(node) {
  if (isBlock(node)) {
    const { name, variants } = blockInfo(node);
    return `${toTitle(name || 'block')}${variants.length ? ` (${variants.join(', ')})` : ''}`;
  }
  if (isSection(node)) {
    return `Section ${[...node.parentElement.children].filter(isSection).indexOf(node) + 1}`;
  }
  return excerpt(node, 36);
}

export function move(node, step) {
  const sibling = step < 0 ? node.previousElementSibling : node.nextElementSibling;
  if (sibling) {
    sibling[step < 0 ? 'before' : 'after'](node);
    return true;
  }
  if (isBlock(node)) {
    // Blocks at the edge of a section move into the neighbouring section.
    const section = node.parentElement;
    const neighbour = step < 0 ? section.previousElementSibling : section.nextElementSibling;
    if (isSection(neighbour)) {
      neighbour[step < 0 ? 'append' : 'prepend'](node);
      if (!section.children.length && !section.textContent.trim()) {
        section.remove();
      }
      return true;
    }
  }
  return false;
}

export function duplicate(node) {
  const copy = node.cloneNode(true);
  copy.removeAttribute(MARK);
  copy.querySelectorAll(`[${MARK}]`).forEach((child) => child.removeAttribute(MARK));
  node.after(copy);
  return copy;
}

// Floating delete controls for the hovered section and the content item inside it. They are
// attached to the editor's <html> element, outside the editable <body>, so they are never saved
// or captured by Undo.
function describe(node) {
  const name = label(node);
  if (isSection(node)) {
    return {
      name,
      title: `Delete ${name}?`,
      description: `This removes ${name} and everything in it, including its blocks, images and text. You can restore it with Undo until you save.`,
      confirmLabel: 'Delete section',
    };
  }
  if (isBlock(node)) {
    return {
      name,
      title: `Delete ${name}?`,
      description: `This removes the ${name} block and all of its content from the page. You can restore it with Undo until you save.`,
      confirmLabel: 'Delete block',
    };
  }
  const image = !node.textContent.trim() && node.querySelector('img, picture, video');
  const kind = image ? 'image' : 'content';
  return {
    name: image ? 'Image' : `"${name}"`,
    title: image ? 'Delete this image?' : 'Delete this content?',
    description: image
      ? 'This removes the image from the page. You can restore it with Undo until you save.'
      : `This removes "${name}" from the page. You can restore it with Undo until you save.`,
    confirmLabel: `Delete ${kind}`,
  };
}

// Returns the top-level content item (block, image, heading, paragraph…) and the section
// that contain a node.
export function hoverTargets(node, editor) {
  let current = node?.nodeType === 1 ? node : node?.parentElement;
  if (!current || current === editor || !editor.contains(current)) {
    return { item: null, section: null };
  }
  while (current.parentElement !== editor && !isSection(current.parentElement)) {
    current = current.parentElement;
  }
  if (isSection(current)) {
    return { item: null, section: current };
  }
  const { parentElement: parent } = current;
  return { item: current, section: isSection(parent) ? parent : null };
}

function initDeleteHover(studio) {
  const controls = { item: null, section: null };
  const hovered = { item: null, section: null };

  const place = () => {
    for (const kind of ['item', 'section']) {
      const button = controls[kind];
      const node = hovered[kind];
      if (!button) {
        // eslint-disable-next-line no-continue
        continue;
      }
      if (!node?.isConnected || studio.busy) {
        hovered[kind] = null;
        button.hidden = true;
        // eslint-disable-next-line no-continue
        continue;
      }
      const view = node.ownerDocument.defaultView;
      const bounds = node.getBoundingClientRect();
      button.hidden = false;
      // Sections get their button on their top edge so it never covers the item button.
      const offset = kind === 'section' ? -button.offsetHeight / 2 : 6;
      const inset = kind === 'section' ? 0 : 6;
      button.style.top = `${bounds.top + view.scrollY + offset}px`;
      button.style.left = `${bounds.right + view.scrollX - button.offsetWidth - inset}px`;
    }
  };

  const hide = () => {
    hovered.item = null;
    hovered.section = null;
    place();
  };

  const remove = async (kind) => {
    const node = hovered[kind];
    if (!node?.isConnected || studio.busy) {
      return;
    }
    const { name, ...options } = describe(node);
    hide();
    const confirmed = await studio.confirm({ ...options, danger: true });
    if (!confirmed || studio.busy || !node.isConnected) {
      return;
    }
    if (studio.transaction(() => node.remove()) !== false) {
      studio.select(null);
      studio.message(`Deleted ${name}. Use Undo to restore it.`);
    }
  };

  const create = (doc, kind) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = `studio-delete studio-delete-${kind}`;
    button.tabIndex = -1;
    button.hidden = true;
    button.append(doc.importNode(icon('delete'), true));
    if (kind === 'section') {
      button.append('Section');
    }
    // Keep the caret where it is; the outline offers keyboard access to the same actions.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      remove(kind);
    });
    doc.documentElement.append(button);
    return button;
  };

  const attach = () => {
    const editor = studio.editor;
    hovered.item = null;
    hovered.section = null;
    controls.item = null;
    controls.section = null;
    if (!editor) {
      return;
    }
    const doc = editor.ownerDocument;
    controls.item = create(doc, 'item');
    controls.section = create(doc, 'section');

    doc.addEventListener('pointermove', (event) => {
      if (controls.item.contains(event.target) || controls.section.contains(event.target)) {
        return;
      }
      const targets = hoverTargets(event.target, editor);
      for (const kind of ['item', 'section']) {
        const node = targets[kind];
        if (node && node !== hovered[kind]) {
          const text = `Delete ${describe(node).name}`;
          controls[kind].setAttribute('aria-label', text);
          controls[kind].title = text;
        }
        hovered[kind] = node;
      }
      place();
    });
    doc.documentElement.addEventListener('pointerleave', hide);
    doc.defaultView.addEventListener('resize', place);
    editor.addEventListener('input', place);
  };

  studio.on('page', attach);
  studio.on('change', place);
}

export function initOutline(studio) {
  initDeleteHover(studio);
  const outline = document.querySelector('#outline');
  if (!outline) {
    return;
  }
  const inspector = document.querySelector('#inspector');
  const collapsed = new WeakSet();
  outline.classList.add('outline', 'studio-tree');
  const addSection = document.querySelector('#add-section');
  addSection.dataset.idle = '';
  addSection.dataset.edit = '';

  const action = (name, title, run, text = '') => {
    const button = iconButton(name, title);
    if (text) {
      button.append(text);
      button.classList.add('with-text');
      delete button.dataset.tip;
    }
    button.dataset.idle = '';
    button.dataset.edit = '';
    button.disabled = studio.busy;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (studio.busy) {
        return;
      }
      const result = studio.transaction(run);
      if (result === false) {
        return;
      }
      // Nodes live in the editor iframe, so instanceof checks against this window fail.
      studio.select(result?.nodeType === 1 ? result : null);
      // eslint-disable-next-line no-use-before-define
      refresh();
    });
    return button;
  };

  const structureActions = (node) => {
    const name = label(node);
    const variants = iconButton('sparkles', `Create variant of ${name}`);
    variants.dataset.idle = '';
    variants.dataset.edit = '';
    variants.disabled = studio.busy;
    variants.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!studio.busy) {
        studio.select(node);
        studio.emit('block-variants', { node });
      }
    });
    return element(
      'span',
      { className: 'actions' },
      ...(isBlock(node) ? [variants] : []),
      action('up', `Move ${name} up`, () => move(node, -1) && node),
      action('down', `Move ${name} down`, () => move(node, 1) && node),
      action('duplicate', `Duplicate ${name}`, () => duplicate(node)),
      action('delete', `Delete ${name}`, () => {
        node.remove();
        studio.message(`Deleted ${name}. Use Undo to restore it.`);
        return null;
      }),
    );
  };

  const item = (node, className, extra) => {
    const li = element('li', { className });
    const text = element('span', { className: 'label' }, element('span', { textContent: label(node) }));
    if (extra) {
      text.append(element('small', { textContent: extra }));
    }
    const spacer = element('span', { className: 'tree-chevron' });
    spacer.setAttribute('aria-hidden', 'true');
    const button = element('button', {
      type: 'button',
      className: 'select tree-row',
      title: [label(node), extra, excerpt(node, 160)].filter(Boolean).join('\n'),
    }, spacer, icon(className), text);
    if (studio.selected === node) {
      button.setAttribute('aria-current', 'true');
    }
    button.addEventListener('click', () => studio.select(node));
    li.append(button);
    return li;
  };

  const render = () => {
    const editor = studio.editor;
    outline.replaceChildren();
    if (!editor) {
      return;
    }
    for (const node of editor.children) {
      if (isSection(node)) {
        const style = sectionStyle(node);
        const li = item(node, 'section', style ? `Style: ${style}` : '');
        li.append(structureActions(node));
        const children = element('ol', {
          className: 'tree-children',
          id: `outline-section-${outline.children.length}`,
          hidden: collapsed.has(node),
        });
        const toggle = iconButton('chevron-right', `Collapse ${label(node)}`, { className: 'tree-toggle' });
        toggle.setAttribute('aria-controls', children.id);
        const updateToggle = () => {
          const title = `${children.hidden ? 'Expand' : 'Collapse'} ${label(node)}`;
          toggle.setAttribute('aria-expanded', String(!children.hidden));
          toggle.setAttribute('aria-label', title);
          toggle.dataset.tip = title;
        };
        updateToggle();
        toggle.addEventListener('click', () => {
          children.hidden = !children.hidden;
          if (children.hidden) {
            collapsed.add(node);
            if (studio.selected !== node && node.contains(studio.selected)) {
              studio.select(node);
              outline.querySelector(`#${children.id}`).parentElement.querySelector('.tree-toggle').focus();
              return;
            }
          } else {
            collapsed.delete(node);
          }
          updateToggle();
        });
        li.prepend(toggle);
        let text = [];
        const flush = () => {
          if (text.length) {
            const first = text[0];
            const entry = item(first, 'text', '');
            entry.querySelector('.label > span').textContent = excerpt(first, 34) || 'Text';
            children.append(entry);
            text = [];
          }
        };
        for (const child of node.children) {
          if (isBlock(child)) {
            flush();
            const entry = item(child, 'block', excerpt(child, 30));
            entry.append(structureActions(child));
            children.append(entry);
          } else if (child.textContent.trim() || child.matches('img, picture, video, audio, iframe, hr, svg, canvas')
              || child.querySelector('img, picture, video, audio, iframe, hr, svg, canvas')
              || child === studio.selected) {
            text.push(child);
          }
        }
        flush();
        li.append(children);
        outline.append(li);
      } else {
        outline.append(item(node, 'text', ''));
      }
    }
    if (!outline.children.length) {
      outline.append(element('li', { className: 'empty', textContent: 'Empty page. Add a section or insert a block.' }));
    }
  };

  const field = (text, value, apply, placeholder = '') => {
    const id = `inspector-${text.toLowerCase().replace(/\W+/g, '-')}`;
    const input = element('input', { id, value, placeholder });
    input.dataset.idle = '';
    input.dataset.edit = '';
    const submit = iconButton('check', `Apply ${text.toLowerCase()}`);
    submit.type = 'submit';
    submit.dataset.idle = '';
    submit.dataset.edit = '';
    const form = element(
      'form',
      { className: 'field' },
      element('label', { htmlFor: id, textContent: text }),
      input,
      submit,
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!studio.busy && studio.transaction(() => apply(input.value)) !== false) {
        // eslint-disable-next-line no-use-before-define
        refresh();
      }
    });
    return form;
  };

  const inspect = () => {
    const node = studio.selected;
    inspector.replaceChildren();
    inspector.hidden = !node || (!isBlock(node) && !isSection(node));
    if (inspector.hidden) {
      return;
    }
    if (isSection(node)) {
      inspector.append(
        element('h3', {}, icon('section'), label(node)),
        field('Style', sectionStyle(node), (value) => {
          setSectionStyle(node, value.split(',').map(toBlockName).filter(Boolean).join(', '), usesTables(studio.editor));
        }, 'e.g. highlight, dark'),
        element('p', { className: 'hint', textContent: 'Saved as Section Metadata.' }),
      );
      const insert = element('button', { type: 'button', className: 'quiet with-text' }, icon('blocks'), 'Insert block here');
      insert.addEventListener('click', () => studio.showTab('blocks'));
      inspector.append(insert);
      return;
    }
    const info = blockInfo(node);
    const rows = rowsOf(node);
    const rowList = element('ol', { className: 'rows' });
    rows.forEach((row, index) => {
      const name = `row ${index + 1}`;
      const li = element('li', {}, element('span', { textContent: excerpt(row, 30) || `Row ${index + 1}` }));
      const actions = element(
        'span',
        { className: 'actions' },
        action('up', `Move ${name} up`, () => {
          if (index === 0) {
            return false;
          }
          rows[index - 1].before(row);
          return node;
        }),
        action('down', `Move ${name} down`, () => {
          if (index === rows.length - 1) {
            return false;
          }
          rows[index + 1].after(row);
          return node;
        }),
        action('delete', `Delete ${name}`, () => {
          if (rows.length < 2) {
            studio.message('A block needs at least one row. Delete the block instead.', true);
            return false;
          }
          row.remove();
          return node;
        }),
      );
      li.append(actions);
      rowList.append(li);
    });
    const columns = columnCount(node);
    const tools = element(
      'div',
      { className: 'tools' },
      action('add', 'Add a row', () => {
        addRow(node);
        return node;
      }, 'Row'),
      action('add', 'Add a column', () => {
        addColumn(node);
        return node;
      }, 'Column'),
      action('remove', 'Remove the last column', () => removeColumn(node) && node, 'Column'),
    );
    inspector.append(
      element('h3', {}, icon('block'), `${toTitle(info.name)}`),
      field('Name', info.name, (value) => {
        const name = toBlockName(value);
        if (!name) {
          studio.message('Block names use letters, numbers and dashes.', true);
          return false;
        }
        setBlockInfo(node, name, blockInfo(node).variants);
        return true;
      }),
      field('Variants', info.variants.join(', '), (value) => {
        setBlockInfo(node, blockInfo(node).name, value.split(',').map(toBlockName).filter(Boolean));
        return true;
      }, 'e.g. dark, wide'),
      element('h4', { textContent: `${rows.length} row${rows.length > 1 ? 's' : ''} · ${columns} column${columns > 1 ? 's' : ''}` }),
      rowList,
      tools,
    );
    const variants = element('button', { type: 'button', className: 'quiet with-text', disabled: studio.busy }, icon('sparkles'), 'Create / compare variants');
    variants.dataset.idle = '';
    variants.dataset.edit = '';
    variants.addEventListener('click', () => studio.emit('block-variants', { node }));
    inspector.prepend(variants);
  };

  const refresh = () => {
    render();
    inspect();
  };

  addSection.addEventListener('click', () => {
    const section = !studio.busy && studio.transaction(() => {
      const created = studio.editor.ownerDocument.createElement('div');
      created.innerHTML = '<p>New section</p>';
      const target = studio.targetSection();
      if (target) {
        target.after(created);
      } else {
        studio.editor.append(created);
      }
      return created;
    });
    if (section) {
      studio.select(section);
    }
  });

  studio.on('page', refresh);
  studio.on('change', () => {
    render();
    if (!inspector.contains(document.activeElement)) {
      inspect();
    }
  });
  studio.on('select', () => {
    const section = studio.selected?.parentElement;
    if (isSection(section)) {
      collapsed.delete(section);
    }
    refresh();
  });
}
