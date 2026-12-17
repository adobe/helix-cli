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
// Helpers for the two authored block shapes: canonical `<div class="name variant">` rows,
// and authoring tables whose first cell is "Name (variant, variant)".
const PLACEHOLDER = '<p>New content</p>';

export const toBlockName = (text) => text.trim().toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export const toTitle = (name) => name.split('-').filter(Boolean)
  .map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');

export function isSection(element) {
  return element?.tagName === 'DIV' && element.parentElement === element.ownerDocument.body;
}

export function isBlock(element) {
  return isSection(element?.parentElement)
    && ((element.tagName === 'DIV' && element.classList.length > 0) || element.tagName === 'TABLE');
}

export function blockInfo(block) {
  if (block.tagName === 'TABLE') {
    const text = block.rows[0]?.cells[0]?.textContent || '';
    const match = /^([^(]*)(?:\(([^)]*)\))?/.exec(text);
    return {
      name: toBlockName(match[1]),
      variants: (match[2] || '').split(',').map(toBlockName).filter(Boolean),
      form: 'table',
    };
  }
  const [name, ...variants] = block.classList;
  return { name, variants, form: 'div' };
}

export function setBlockInfo(block, name, variants) {
  if (block.tagName === 'TABLE') {
    const heading = block.rows[0].cells[0];
    heading.textContent = `${toTitle(name)}${variants.length ? ` (${variants.join(', ')})` : ''}`;
  } else {
    // eslint-disable-next-line no-param-reassign
    block.className = [name, ...variants].join(' ');
  }
}

export function rowsOf(block) {
  return block.tagName === 'TABLE' ? [...block.rows].slice(1) : [...block.children];
}

export function columnCount(block) {
  return Math.max(1, ...rowsOf(block).map((row) => row.children.length));
}

function newCell(block) {
  const cell = block.ownerDocument.createElement(block.tagName === 'TABLE' ? 'td' : 'div');
  cell.innerHTML = PLACEHOLDER;
  return cell;
}

function updateHeading(block) {
  if (block.tagName === 'TABLE') {
    // eslint-disable-next-line no-param-reassign
    block.rows[0].cells[0].colSpan = columnCount(block);
  }
}

export function addRow(block) {
  const rows = rowsOf(block);
  const last = rows[rows.length - 1];
  let row;
  if (last) {
    row = last.cloneNode(false);
    [...last.children].forEach(() => row.append(newCell(block)));
    last.after(row);
  } else {
    row = block.tagName === 'TABLE' ? block.insertRow() : block.ownerDocument.createElement('div');
    for (let index = 0; index < columnCount(block); index += 1) {
      row.append(newCell(block));
    }
    if (block.tagName !== 'TABLE') {
      block.append(row);
    }
  }
  return row;
}

export function addColumn(block) {
  rowsOf(block).forEach((row) => row.append(newCell(block)));
  updateHeading(block);
}

export function removeColumn(block) {
  const count = columnCount(block);
  if (count < 2) {
    return false;
  }
  rowsOf(block).filter((row) => row.children.length === count)
    .forEach((row) => row.lastElementChild.remove());
  updateHeading(block);
  return true;
}

export function excerpt(element, length = 48) {
  // innerText separates headings and paragraphs; textContent runs them together.
  const text = (element.innerText ?? element.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!text) {
    return element.querySelector('img') ? 'Image' : 'Empty';
  }
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

export function usesTables(editor) {
  return !!editor.querySelector(':scope > div > table');
}

export function toTable(block, doc) {
  if (block.tagName === 'TABLE') {
    return block;
  }
  const { name, variants } = blockInfo(block);
  const table = doc.createElement('table');
  const heading = doc.createElement('th');
  table.insertRow().append(heading);
  [...block.children].forEach((row) => {
    const tr = table.insertRow();
    [...row.children].forEach((cell) => {
      tr.insertCell().innerHTML = cell.innerHTML;
    });
  });
  setBlockInfo(table, name, variants);
  updateHeading(table);
  return table;
}

export function toDiv(block, doc) {
  if (block.tagName !== 'TABLE') {
    return block;
  }
  const { name, variants } = blockInfo(block);
  const div = doc.createElement('div');
  setBlockInfo(div, name, variants);
  rowsOf(block).forEach((row) => {
    const line = doc.createElement('div');
    [...row.cells].forEach((cell) => {
      const item = doc.createElement('div');
      item.innerHTML = cell.innerHTML;
      line.append(item);
    });
    div.append(line);
  });
  return div;
}

export function sectionMetadata(section) {
  return [...section.children].find((child) => isBlock(child) && blockInfo(child).name === 'section-metadata');
}

export function sectionStyle(section) {
  const metadata = sectionMetadata(section);
  const row = metadata && rowsOf(metadata)
    .find((candidate) => toBlockName(candidate.children[0]?.textContent || '') === 'style');
  return row?.children[1]?.textContent.trim() || '';
}

export function setSectionStyle(section, value, tables) {
  const doc = section.ownerDocument;
  let metadata = sectionMetadata(section);
  let row = metadata && rowsOf(metadata)
    .find((candidate) => toBlockName(candidate.children[0]?.textContent || '') === 'style');
  if (!value) {
    row?.remove();
    if (metadata && !rowsOf(metadata).length) {
      metadata.remove();
    }
    return;
  }
  if (!metadata) {
    metadata = doc.createElement('div');
    metadata.className = 'section-metadata';
    if (tables) {
      metadata = toTable(metadata, doc);
    }
    section.append(metadata);
  }
  if (!row) {
    row = addRow(metadata);
    while (row.children.length < 2) {
      row.append(newCell(metadata));
    }
    updateHeading(metadata);
    row.children[0].textContent = 'Style';
  }
  row.children[1].textContent = value;
}
