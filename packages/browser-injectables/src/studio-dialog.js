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

// eslint-disable-next-line import/prefer-default-export
export function createDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'studio-dialog';
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  dialog.setAttribute('aria-describedby', 'dialog-description');
  const form = document.createElement('form');
  form.method = 'dialog';
  const title = document.createElement('h2');
  title.id = 'dialog-title';
  const description = document.createElement('p');
  description.id = 'dialog-description';
  const comparison = document.createElement('details');
  comparison.className = 'dialog-comparison';
  comparison.hidden = true;
  const review = document.createElement('summary');
  review.textContent = 'Review page changes';
  const columns = document.createElement('div');
  columns.className = 'dialog-comparison-columns';
  for (const [side, text] of [['before', 'DA source'], ['after', 'Saved locally']]) {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    heading.textContent = text;
    const frame = document.createElement('iframe');
    frame.title = text;
    frame.dataset.side = side;
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.referrerPolicy = 'no-referrer';
    section.append(heading, frame);
    columns.append(section);
  }
  comparison.append(review, columns);
  const field = document.createElement('label');
  field.className = 'dialog-field';
  const label = document.createElement('span');
  const input = document.createElement('input');
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.value = 'confirm';
  field.append(label, input);
  actions.append(cancel, submit);
  form.append(title, description, comparison, field, actions);
  dialog.append(form);
  document.body.append(dialog);
  let pending = false;
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right
        || event.clientY < bounds.top || event.clientY > bounds.bottom) {
        dialog.close();
      }
    }
  });

  const ask = (options) => {
    if (pending) {
      return Promise.resolve(null);
    }
    pending = true;
    const previous = document.activeElement;
    title.textContent = options.title;
    description.textContent = options.description || '';
    comparison.hidden = !options.comparison;
    comparison.open = Boolean(options.comparison);
    dialog.classList.toggle('dialog-review', Boolean(options.comparison));
    const documents = options.comparison
      ? createComparisonDocuments(
        options.comparison.before || '<p>No earlier DA page.</p>',
        options.comparison.after || '<p>This page was deleted locally.</p>',
        options.comparison.file,
      ) : null;
    comparison.querySelectorAll('iframe').forEach((frame) => {
      const labels = {
        before: options.comparison?.beforeLabel || 'DA source',
        after: options.comparison?.afterLabel || 'Saved locally',
      };
      frame.setAttribute('title', labels[frame.dataset.side]);
      frame.previousElementSibling.replaceChildren(frame.title);
      if (documents) {
        frame.setAttribute('srcdoc', documents[frame.dataset.side]);
      } else {
        frame.removeAttribute('srcdoc');
      }
    });
    label.textContent = options.label || '';
    field.hidden = !options.label;
    input.disabled = field.hidden;
    input.required = !field.hidden;
    input.value = options.value || '';
    input.placeholder = options.placeholder || '';
    submit.textContent = options.confirmLabel;
    submit.className = options.danger ? 'danger' : 'primary';
    dialog.returnValue = '';
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => {
        const result = dialog.returnValue === 'confirm' ? (field.hidden || input.value.trim()) : null;
        pending = false;
        if (previous?.isConnected) {
          previous.focus({ preventScroll: true });
        }
        resolve(result);
      }, { once: true });
      dialog.showModal();
      if (field.hidden) {
        cancel.focus();
      } else {
        input.focus();
        input.select();
      }
    });
  };

  return {
    confirm: (options) => ask(options).then(Boolean),
    prompt: ask,
    get open() { return pending; },
  };
}
