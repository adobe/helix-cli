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
import { icon } from './studio-icons.js';

export const CANVAS_WIDTH = 1200;
export const CANVAS_HEIGHT = 750;
export const BLOCK_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const THEME_KEY = 'aem-studio-draw-theme';

const remembered = () => {
  try {
    return window.localStorage.getItem(THEME_KEY) !== 'false';
  } catch {
    return true;
  }
};

const TOOLS = [
  { id: 'pen', label: 'Pen', key: 'p' },
  { id: 'eraser', label: 'Eraser', key: 'e' },
  { id: 'rect', label: 'Rectangle', key: 'r' },
  { id: 'ellipse', label: 'Ellipse', key: 'o' },
  { id: 'line', label: 'Line', key: 'l' },
  { id: 'text', label: 'Text label', key: 't' },
];
const ICONS = {
  pen: 'pen', eraser: 'eraser', rect: 'square', ellipse: 'circle', line: 'line', text: 'type',
};
const COLORS = [
  { value: '#1f1f1f', label: 'Black' },
  { value: '#6e6e6e', label: 'Gray' },
  { value: '#3b63fb', label: 'Blue' },
  { value: '#d73220', label: 'Red' },
];
const SIZES = [{ value: 2, label: 'Thin' }, { value: 4, label: 'Medium' }, { value: 8, label: 'Thick' }];

const node = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) {
    element.className = className;
  }
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
};

/**
 * Paints the vector drawing. Eraser strokes paint the background, so the exported PNG is a
 * plain white sketch without transparency.
 */
export function paint(context, items, { grid = false } = {}) {
  context.save();
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  if (grid) {
    context.fillStyle = '#dcdcdc';
    for (let x = 24; x < CANVAS_WIDTH; x += 24) {
      for (let y = 24; y < CANVAS_HEIGHT; y += 24) {
        context.fillRect(x, y, 1.5, 1.5);
      }
    }
  }
  context.lineCap = 'round';
  context.lineJoin = 'round';
  for (const item of items) {
    context.strokeStyle = item.tool === 'eraser' ? '#ffffff' : item.color;
    context.fillStyle = item.color;
    context.lineWidth = item.tool === 'eraser' ? item.size * 5 : item.size;
    context.beginPath();
    if (item.tool === 'pen' || item.tool === 'eraser') {
      const [first, ...rest] = item.points;
      context.moveTo(first.x, first.y);
      if (!rest.length) {
        context.lineTo(first.x + 0.01, first.y);
      }
      rest.forEach((point) => context.lineTo(point.x, point.y));
      context.stroke();
    } else if (item.tool === 'rect') {
      context.strokeRect(
        Math.min(item.x1, item.x2),
        Math.min(item.y1, item.y2),
        Math.abs(item.x2 - item.x1),
        Math.abs(item.y2 - item.y1),
      );
    } else if (item.tool === 'ellipse') {
      context.ellipse(
        (item.x1 + item.x2) / 2,
        (item.y1 + item.y2) / 2,
        Math.abs(item.x2 - item.x1) / 2,
        Math.abs(item.y2 - item.y1) / 2,
        0,
        0,
        Math.PI * 2,
      );
      context.stroke();
    } else if (item.tool === 'line') {
      context.moveTo(item.x1, item.y1);
      context.lineTo(item.x2, item.y2);
      context.stroke();
    } else if (item.tool === 'text') {
      context.font = `600 ${12 + item.size * 3}px "Adobe Clean", system-ui, sans-serif`;
      context.textBaseline = 'top';
      context.fillText(item.text, item.x, item.y);
    }
  }
  context.restore();
}

/**
 * Creates the "Draw a block" dialog. open() resolves with { name, notes, image } where image
 * is a base64 PNG without the data URL prefix, or null when cancelled.
 */
export function createDrawDialog({ exists = () => false } = {}) {
  const dialog = node('dialog', 'studio-dialog draw-dialog');
  dialog.setAttribute('aria-labelledby', 'draw-title');
  const form = node('form', 'draw-form');
  form.noValidate = true;

  const head = node('div', 'draw-head');
  const mark = node('span', 'draw-mark');
  mark.append(icon('pen'));
  const titles = node('div', 'draw-titles');
  const title = node('h2', '', 'Draw a block');
  title.id = 'draw-title';
  titles.append(title, node('p', '', 'Sketch the layout. The agent builds a matching block with sample content for you to preview.'));
  const close = node('button', 'icon-button');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.append(icon('close'));
  head.append(mark, titles, close);

  const toolbar = node('div', 'draw-toolbar');
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Drawing tools');
  const toolGroup = node('div', 'draw-group');
  toolGroup.setAttribute('role', 'group');
  toolGroup.setAttribute('aria-label', 'Tool');
  const toolButtons = TOOLS.map((tool) => {
    const button = node('button', 'icon-button');
    button.type = 'button';
    button.dataset.tool = tool.id;
    button.dataset.tip = `${tool.label} (${tool.key.toUpperCase()})`;
    button.setAttribute('aria-label', tool.label);
    button.append(icon(ICONS[tool.id]));
    toolGroup.append(button);
    return button;
  });
  const colorGroup = node('div', 'draw-group');
  colorGroup.setAttribute('role', 'group');
  colorGroup.setAttribute('aria-label', 'Color');
  const colorButtons = COLORS.map((color) => {
    const button = node('button', 'draw-swatch');
    button.type = 'button';
    button.dataset.color = color.value;
    button.dataset.tip = color.label;
    button.setAttribute('aria-label', color.label);
    button.style.setProperty('--swatch', color.value);
    colorGroup.append(button);
    return button;
  });
  const sizeGroup = node('div', 'draw-group');
  sizeGroup.setAttribute('role', 'group');
  sizeGroup.setAttribute('aria-label', 'Stroke size');
  const sizeButtons = SIZES.map((size) => {
    const button = node('button', 'draw-size');
    button.type = 'button';
    button.dataset.size = String(size.value);
    button.dataset.tip = size.label;
    button.setAttribute('aria-label', `${size.label} stroke`);
    const dot = node('span');
    dot.style.setProperty('--dot', `${size.value + 2}px`);
    button.append(dot);
    sizeGroup.append(button);
    return button;
  });
  const historyGroup = node('div', 'draw-group');
  const action = (name, label, tip) => {
    const button = node('button', 'icon-button');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.dataset.tip = tip;
    button.append(icon(name));
    historyGroup.append(button);
    return button;
  };
  const undo = action('undo', 'Undo', 'Undo (Ctrl / ⌘ Z)');
  const redo = action('redo', 'Redo', 'Redo (Ctrl / ⌘ Shift Z)');
  const clear = action('delete', 'Clear canvas', 'Clear canvas');
  toolbar.append(toolGroup, node('span', 'divider'), colorGroup, node('span', 'divider'), sizeGroup, node('span', 'divider'), historyGroup);

  const stage = node('div', 'draw-stage');
  const canvas = node('canvas', 'draw-canvas');
  canvas.width = CANVAS_WIDTH;
  canvas.height = CANVAS_HEIGHT;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Block sketch');
  const placeholder = node('p', 'draw-placeholder', 'Draw boxes for images, lines for text, and label each part — for example “Title”, “Image”, “CTA button”.');
  const textInput = node('input', 'draw-text');
  textInput.type = 'text';
  textInput.setAttribute('aria-label', 'Label text');
  textInput.hidden = true;
  stage.append(canvas, placeholder, textInput);

  const fields = node('div', 'draw-fields');
  const nameField = node('label', 'draw-field');
  const nameInput = node('input');
  nameInput.name = 'name';
  nameInput.placeholder = 'promo-banner';
  nameInput.spellcheck = false;
  nameInput.autocomplete = 'off';
  nameInput.required = true;
  const nameHint = node('span', 'hint', 'Lowercase words separated by hyphens.');
  nameField.append(node('span', 'draw-label', 'Block name'), nameInput, nameHint);
  const notesField = node('label', 'draw-field draw-notes');
  const notesInput = node('textarea');
  notesInput.name = 'notes';
  notesInput.rows = 2;
  notesInput.maxLength = 2000;
  notesInput.placeholder = 'Optional: behaviour or style, e.g. “cards link to articles, 3 per row on desktop”';
  notesField.append(node('span', 'draw-label', 'Notes for the agent'), notesInput);
  fields.append(nameField, notesField);

  const themeField = node('label', 'draw-theme');
  const themeInput = node('input');
  themeInput.type = 'checkbox';
  themeInput.name = 'theme';
  const themeText = node('span', 'draw-theme-text');
  themeText.append(
    node('strong', '', 'Add colors and theme automatically'),
    node('span', 'hint', 'Styles the block with this site\'s colors, fonts and buttons instead of copying the sketch lines.'),
  );
  themeField.append(themeInput, icon('sparkles'), themeText);
  themeInput.addEventListener('change', () => {
    try {
      window.localStorage.setItem(THEME_KEY, String(themeInput.checked));
    } catch {
      // The choice still applies to this sketch.
    }
  });

  const actions = node('div', 'dialog-actions');
  const cancel = node('button', '', 'Cancel');
  cancel.type = 'button';
  const submit = node('button', 'primary', 'Create block');
  submit.type = 'submit';
  submit.prepend(icon('sparkles'));
  actions.append(themeField, cancel, submit);

  form.append(head, toolbar, stage, fields, actions);
  dialog.append(form);
  document.body.append(dialog);

  const context = canvas.getContext('2d');
  let items = [];
  let undone = [];
  let tool = 'pen';
  let color = COLORS[0].value;
  let size = SIZES[1].value;
  let drawing = null;
  let pendingText = null;
  let resolver = null;

  const nameError = () => {
    const name = nameInput.value.trim();
    if (!name) {
      return 'Name the block.';
    }
    if (!BLOCK_NAME.test(name)) {
      return 'Use lowercase letters, numbers and single hyphens.';
    }
    if (exists(name)) {
      return 'A block with this name already exists.';
    }
    return '';
  };
  const sync = () => {
    toolButtons.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.tool === tool)));
    colorButtons.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.color === color)));
    sizeButtons.forEach((button) => button.setAttribute('aria-pressed', String(Number(button.dataset.size) === size)));
    undo.disabled = !items.length;
    redo.disabled = !undone.length;
    clear.disabled = !items.length;
    placeholder.hidden = items.length > 0 || Boolean(drawing) || !textInput.hidden;
    const error = nameInput.value ? nameError() : '';
    nameHint.textContent = error || 'Lowercase words separated by hyphens.';
    nameHint.classList.toggle('error', Boolean(error));
    nameInput.setAttribute('aria-invalid', String(Boolean(error)));
    submit.disabled = !items.length || Boolean(nameError());
    stage.dataset.tool = tool;
  };
  const redraw = () => {
    paint(context, drawing ? [...items, drawing] : items, { grid: true });
    sync();
  };
  const commit = (item) => {
    items.push(item);
    undone = [];
    redraw();
  };
  const point = (event) => {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: Math.round(((event.clientX - bounds.left) / bounds.width) * CANVAS_WIDTH),
      y: Math.round(((event.clientY - bounds.top) / bounds.height) * CANVAS_HEIGHT),
    };
  };
  const finishText = (keep = true) => {
    if (!pendingText) {
      return;
    }
    const text = textInput.value.trim();
    const label = pendingText;
    pendingText = null;
    textInput.hidden = true;
    textInput.value = '';
    if (keep && text) {
      commit({
        tool: 'text', color, size, x: label.x, y: label.y, text: text.slice(0, 200),
      });
    } else {
      sync();
    }
  };
  const startText = (at, event) => {
    finishText();
    pendingText = at;
    const bounds = canvas.getBoundingClientRect();
    const stageBounds = stage.getBoundingClientRect();
    textInput.style.left = `${event.clientX - stageBounds.left}px`;
    textInput.style.top = `${event.clientY - stageBounds.top}px`;
    textInput.style.fontSize = `${((12 + size * 3) * bounds.width) / CANVAS_WIDTH}px`;
    textInput.style.color = color;
    textInput.hidden = false;
    sync();
    textInput.focus({ preventScroll: true });
  };

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    const at = point(event);
    if (tool === 'text') {
      startText(at, event);
      return;
    }
    finishText();
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic or already-released pointers cannot be captured; drawing still works.
    }
    drawing = tool === 'pen' || tool === 'eraser'
      ? {
        tool, color, size, points: [at],
      }
      : {
        tool, color, size, x1: at.x, y1: at.y, x2: at.x, y2: at.y,
      };
    redraw();
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!drawing) {
      return;
    }
    const at = point(event);
    if (drawing.points) {
      drawing.points.push(at);
    } else {
      drawing.x2 = at.x;
      drawing.y2 = at.y;
    }
    redraw();
  });
  const endStroke = () => {
    if (!drawing) {
      return;
    }
    const item = drawing;
    drawing = null;
    const tiny = !item.points && Math.abs(item.x2 - item.x1) < 3 && Math.abs(item.y2 - item.y1) < 3;
    if (tiny) {
      redraw();
    } else {
      commit(item);
    }
  };
  canvas.addEventListener('pointerup', endStroke);
  canvas.addEventListener('pointercancel', endStroke);
  canvas.addEventListener('lostpointercapture', endStroke);
  // The click that placed a label must not move focus away from it.
  canvas.addEventListener('click', () => {
    if (pendingText && document.activeElement !== textInput) {
      textInput.focus({ preventScroll: true });
    }
  });
  textInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finishText();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finishText(false);
    }
  });
  textInput.addEventListener('blur', () => finishText());

  toolButtons.forEach((button) => button.addEventListener('click', () => {
    finishText();
    tool = button.dataset.tool;
    sync();
  }));
  colorButtons.forEach((button) => button.addEventListener('click', () => {
    color = button.dataset.color;
    sync();
  }));
  sizeButtons.forEach((button) => button.addEventListener('click', () => {
    size = Number(button.dataset.size);
    sync();
  }));
  const history = (back) => {
    finishText();
    const from = back ? items : undone;
    const to = back ? undone : items;
    if (from.length) {
      to.push(from.pop());
      redraw();
    }
  };
  undo.addEventListener('click', () => history(true));
  redo.addEventListener('click', () => history(false));
  clear.addEventListener('click', () => {
    finishText(false);
    if (items.length) {
      // Clearing is one undoable step.
      undone = [];
      items = [];
      redraw();
    }
  });
  nameInput.addEventListener('input', sync);
  dialog.addEventListener('keydown', (event) => {
    const typing = ['INPUT', 'TEXTAREA'].includes(event.target.tagName);
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !typing) {
      event.preventDefault();
      history(!event.shiftKey);
      return;
    }
    if (!typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const match = TOOLS.find((entry) => entry.key === event.key.toLowerCase());
      if (match) {
        tool = match.id;
        sync();
      }
    }
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right
        || event.clientY < bounds.top || event.clientY > bounds.bottom) {
        dialog.close();
      }
    }
  });
  close.addEventListener('click', () => dialog.close());
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    finishText(false);
    const resolve = resolver;
    resolver = null;
    resolve?.(dialog.returnValue === 'submit' ? dialog.result : null);
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    finishText();
    if (submit.disabled) {
      nameInput.focus();
      return;
    }
    const output = node('canvas');
    output.width = CANVAS_WIDTH;
    output.height = CANVAS_HEIGHT;
    paint(output.getContext('2d'), items);
    dialog.result = {
      name: nameInput.value.trim(),
      notes: notesInput.value.trim(),
      theme: themeInput.checked,
      image: output.toDataURL('image/png').replace(/^data:image\/png;base64,/, ''),
    };
    dialog.close('submit');
  });

  return {
    open() {
      if (dialog.open) {
        return Promise.resolve(null);
      }
      dialog.returnValue = '';
      dialog.result = null;
      themeInput.checked = remembered();
      sync();
      redraw();
      dialog.showModal();
      nameInput.focus();
      return new Promise((resolve) => {
        resolver = resolve;
      });
    },
    get element() { return dialog; },
    /** Replaces the drawing; used by tests and to restore a sketch after an error. */
    load(next) {
      items = next.slice();
      undone = [];
      redraw();
    },
    /** Starts a fresh sketch after the agent accepted the previous one. */
    reset() {
      items = [];
      undone = [];
      nameInput.value = '';
      notesInput.value = '';
      redraw();
    },
  };
}
