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

export const SESSION_ID = /^[\w.:-]{1,200}$/;

const OPTIONS = [
  {
    value: 'fresh', icon: 'sparkles', title: 'Start fresh', text: 'A new conversation with no earlier context.',
  },
  {
    value: 'resume', icon: 'terminal', title: 'Resume a session', text: 'Continue an earlier conversation from Studio or your terminal.',
  },
];

/**
 * Asks whether connecting an agent starts a new conversation or resumes one by session ID.
 * choose() resolves to null when cancelled, {} for a fresh start, or { sessionId }.
 */
// eslint-disable-next-line import/prefer-default-export
export function createSessionDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'studio-dialog session-dialog';
  dialog.setAttribute('aria-labelledby', 'session-title');
  dialog.setAttribute('aria-describedby', 'session-description');
  const form = document.createElement('form');
  form.method = 'dialog';
  form.noValidate = true;
  const title = document.createElement('h2');
  title.id = 'session-title';
  const description = document.createElement('p');
  description.id = 'session-description';
  description.textContent = 'Start a new conversation, or pick up one you had before.';
  const choices = document.createElement('div');
  choices.className = 'session-options';
  choices.setAttribute('role', 'radiogroup');
  choices.setAttribute('aria-label', 'Conversation');
  for (const option of OPTIONS) {
    const label = document.createElement('label');
    label.className = 'session-option';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'session-mode';
    radio.value = option.value;
    const text = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = option.title;
    const detail = document.createElement('span');
    detail.textContent = option.text;
    text.append(name, detail);
    label.append(radio, icon(option.icon), text);
    choices.append(label);
  }
  const field = document.createElement('div');
  field.className = 'session-field';
  const fieldLabel = document.createElement('label');
  fieldLabel.htmlFor = 'session-id';
  fieldLabel.textContent = 'Session ID';
  const input = document.createElement('input');
  input.id = 'session-id';
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = 'ses_7f3c… or 4b1e2a90-…';
  input.setAttribute('aria-describedby', 'session-hint');
  const hint = document.createElement('p');
  hint.id = 'session-hint';
  hint.className = 'hint';
  field.append(fieldLabel, input, hint);
  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'primary';
  actions.append(cancel, submit);
  form.append(title, description, choices, field, actions);
  dialog.append(form);
  document.body.append(dialog);

  const mode = () => form.elements['session-mode'].value;
  const defaultHint = 'Use the Session ID shown under "Continue in your terminal", or one from your CLI\'s session list.';
  const sync = () => {
    const resume = mode() === 'resume';
    field.hidden = !resume;
    input.disabled = !resume;
    submit.replaceChildren(icon(resume ? 'terminal' : 'sparkles'), document.createTextNode(resume ? 'Resume session' : 'Start fresh'));
    input.removeAttribute('aria-invalid');
    hint.classList.remove('error');
    hint.textContent = defaultHint;
  };
  choices.addEventListener('change', () => {
    sync();
    if (mode() === 'resume') {
      input.focus();
      input.select();
    }
  });
  cancel.addEventListener('click', () => dialog.close('cancel'));
  input.addEventListener('input', () => {
    if (input.hasAttribute('aria-invalid')) {
      input.removeAttribute('aria-invalid');
      hint.classList.remove('error');
      hint.textContent = defaultHint;
    }
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right
        || event.clientY < bounds.top || event.clientY > bounds.bottom) {
        dialog.close('cancel');
      }
    }
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (mode() === 'resume') {
      const value = input.value.trim();
      if (!SESSION_ID.test(value)) {
        input.setAttribute('aria-invalid', 'true');
        hint.classList.add('error');
        hint.textContent = value ? 'Session IDs use letters, numbers, dots, dashes, underscores or colons.' : 'Enter the session ID to resume.';
        input.focus();
        return;
      }
      input.value = value;
    }
    dialog.close('confirm');
  });

  return {
    choose({ name, sessionId = '' }) {
      if (dialog.open) {
        return Promise.resolve(null);
      }
      const previous = document.activeElement;
      title.textContent = `Connect ${name}`;
      form.elements['session-mode'].value = 'fresh';
      input.value = sessionId;
      sync();
      dialog.returnValue = '';
      return new Promise((resolve) => {
        dialog.addEventListener('close', () => {
          if (previous?.isConnected) {
            previous.focus({ preventScroll: true });
          }
          if (dialog.returnValue !== 'confirm') {
            resolve(null);
          } else {
            resolve(mode() === 'resume' ? { sessionId: input.value } : {});
          }
        }, { once: true });
        dialog.showModal();
        choices.querySelector('input').focus();
      });
    },
  };
}
