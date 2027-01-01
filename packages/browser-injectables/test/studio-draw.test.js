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
/* global KeyboardEvent, PointerEvent */
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';
import {
  createDrawDialog, paint, CANVAS_WIDTH, CANVAS_HEIGHT,
} from '../src/studio-draw.js';

describe('Studio draw a block', () => {
  let draw;
  let dialog;

  const canvas = () => dialog.querySelector('canvas');
  const pointer = (type, x, y) => {
    const bounds = canvas().getBoundingClientRect();
    canvas().dispatchEvent(new PointerEvent(type, {
      bubbles: true,
      button: 0,
      pointerId: 1,
      clientX: bounds.left + (x / CANVAS_WIDTH) * bounds.width,
      clientY: bounds.top + (y / CANVAS_HEIGHT) * bounds.height,
    }));
  };
  const stroke = (from, to) => {
    pointer('pointerdown', ...from);
    pointer('pointermove', ...to);
    pointer('pointerup', ...to);
  };
  const pick = (selector) => dialog.querySelector(selector).click();

  beforeEach(() => {
    window.localStorage.removeItem('aem-studio-draw-theme');
    draw = createDrawDialog({ exists: (name) => name === 'hero' });
    dialog = draw.element;
  });

  afterEach(() => {
    if (dialog.open) {
      dialog.close();
    }
    dialog.remove();
  });

  it('only submits a named, non-empty sketch and returns it as a PNG', async () => {
    const result = draw.open();
    const submit = dialog.querySelector('[type="submit"]');
    const name = dialog.querySelector('input[name="name"]');
    assert.isTrue(dialog.open);
    assert.isTrue(submit.disabled);
    assert.isFalse(dialog.querySelector('.draw-placeholder').hidden);
    stroke([100, 100], [400, 300]);
    assert.isTrue(dialog.querySelector('.draw-placeholder').hidden);
    assert.isTrue(submit.disabled);
    name.value = 'Promo Banner';
    name.dispatchEvent(new Event('input'));
    assert.include(dialog.querySelector('.draw-field .hint').textContent, 'lowercase');
    assert.equal(name.getAttribute('aria-invalid'), 'true');
    name.value = 'hero';
    name.dispatchEvent(new Event('input'));
    assert.include(dialog.querySelector('.draw-field .hint').textContent, 'already exists');
    assert.isTrue(submit.disabled);
    name.value = 'promo-banner';
    name.dispatchEvent(new Event('input'));
    assert.isFalse(submit.disabled);
    dialog.querySelector('textarea').value = '  Three cards per row  ';
    submit.click();
    const sketch = await result;
    assert.equal(sketch.name, 'promo-banner');
    assert.equal(sketch.notes, 'Three cards per row');
    assert.match(sketch.image, /^iVBORw0KGgo/);
    assert.isFalse(dialog.open);
  });

  it('applies the site theme by default and remembers when the author turns it off', async () => {
    let result = draw.open();
    const theme = dialog.querySelector('input[name="theme"]');
    assert.isTrue(theme.checked);
    assert.include(dialog.querySelector('.draw-theme').textContent, 'Add colors and theme automatically');
    stroke([100, 100], [300, 300]);
    const name = dialog.querySelector('input[name="name"]');
    name.value = 'search-box';
    name.dispatchEvent(new Event('input'));
    dialog.querySelector('[type="submit"]').click();
    assert.isTrue((await result).theme);
    result = draw.open();
    theme.click();
    assert.isFalse(theme.checked);
    assert.equal(window.localStorage.getItem('aem-studio-draw-theme'), 'false');
    dialog.querySelector('[type="submit"]').click();
    assert.isFalse((await result).theme);
    result = draw.open();
    assert.isFalse(theme.checked, 'the choice is remembered');
    dialog.close();
    await result;
  });

  it('draws shapes and labels with undo, redo and clear', async () => {
    draw.open();
    const undo = dialog.querySelector('[aria-label="Undo"]');
    const redo = dialog.querySelector('[aria-label="Redo"]');
    const clear = dialog.querySelector('[aria-label="Clear canvas"]');
    assert.isTrue(undo.disabled);
    pick('[data-tool="rect"]');
    assert.equal(dialog.querySelector('[data-tool="rect"]').getAttribute('aria-pressed'), 'true');
    stroke([50, 50], [300, 200]);
    pick('[data-tool="ellipse"]');
    stroke([400, 50], [500, 150]);
    pick('[data-tool="line"]');
    stroke([50, 400], [600, 400]);
    pick('[data-color="#d73220"]');
    pick('[data-size="8"]');
    pick('[data-tool="text"]');
    pointer('pointerdown', 60, 60);
    const label = dialog.querySelector('.draw-text');
    assert.isFalse(label.hidden);
    label.value = 'Image';
    label.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.isTrue(label.hidden);
    assert.isFalse(undo.disabled);
    undo.click();
    undo.click();
    assert.isFalse(redo.disabled);
    redo.click();
    clear.click();
    assert.isTrue(clear.disabled);
    assert.isTrue(undo.disabled);
    // A click without movement does not add an empty shape.
    pick('[data-tool="rect"]');
    stroke([10, 10], [11, 11]);
    assert.isTrue(undo.disabled);
    // Tool shortcuts work outside text fields.
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    assert.equal(dialog.querySelector('[data-tool="eraser"]').getAttribute('aria-pressed'), 'true');
  });

  it('cancels without a result and resets for the next sketch', async () => {
    let result = draw.open();
    stroke([100, 100], [200, 200]);
    dialog.querySelector('.dialog-actions button:not(.primary)').click();
    assert.isNull(await result);
    result = draw.open();
    assert.isFalse(dialog.querySelector('[aria-label="Undo"]').disabled, 'sketch survives cancel');
    draw.reset();
    assert.isTrue(dialog.querySelector('[aria-label="Undo"]').disabled);
    assert.equal(dialog.querySelector('input[name="name"]').value, '');
    dialog.close();
    assert.isNull(await result);
  });

  it('paints a white background, erases to white and renders every item type', () => {
    const output = document.createElement('canvas');
    output.width = CANVAS_WIDTH;
    output.height = CANVAS_HEIGHT;
    const context = output.getContext('2d');
    paint(context, [
      {
        tool: 'pen', color: '#1f1f1f', size: 4, points: [{ x: 10, y: 10 }, { x: 200, y: 10 }],
      },
      {
        tool: 'eraser', color: '#1f1f1f', size: 4, points: [{ x: 100, y: 10 }],
      },
      {
        tool: 'rect', color: '#3b63fb', size: 2, x1: 300, y1: 300, x2: 400, y2: 400,
      },
      {
        tool: 'text', color: '#d73220', size: 4, x: 500, y: 500, text: 'Title',
      },
    ]);
    const at = (x, y) => [...context.getImageData(x, y, 1, 1).data];
    assert.deepEqual(at(5, 700), [255, 255, 255, 255]);
    assert.isBelow(at(50, 10)[0], 100);
    assert.deepEqual(at(100, 10), [255, 255, 255, 255]);
    assert.isAbove(at(300, 350)[2], 200);
  });
});
