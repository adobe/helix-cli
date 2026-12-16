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

const CONTENT = 'Local pages in content/ are replaced with the latest DA or published version. Saved edits and pages that only exist locally are discarded.';
const CODE = 'This branch is fetched from its Git remote and hard reset. Uncommitted changes, untracked files and unpushed commits are discarded. content/ and credentials are kept.';

const OPTIONS = [
  {
    target: 'content', icon: 'pages', title: 'Reset content', summary: 'Pull the remote pages and discard local content edits.', details: CONTENT,
  },
  {
    target: 'code', icon: 'code', title: 'Reset code', summary: 'Hard reset this branch to its Git remote.', details: CODE,
  },
  {
    target: 'both', icon: 'reset', title: 'Reset both', summary: 'Reset content and code to their remote versions.', details: `${CONTENT} ${CODE}`,
  },
];

function createChooser() {
  const dialog = document.createElement('dialog');
  dialog.className = 'studio-dialog reset-dialog';
  dialog.setAttribute('aria-labelledby', 'reset-title');
  dialog.setAttribute('aria-describedby', 'reset-description');
  const form = document.createElement('form');
  form.method = 'dialog';
  const title = document.createElement('h2');
  title.id = 'reset-title';
  title.textContent = 'Reset to remote';
  const description = document.createElement('p');
  description.id = 'reset-description';
  description.textContent = 'Choose what to replace with the remote version. You confirm before anything is discarded.';
  const list = document.createElement('div');
  list.className = 'reset-options';
  for (const option of OPTIONS) {
    const choice = document.createElement('button');
    choice.type = 'submit';
    choice.value = option.target;
    choice.className = 'reset-option';
    choice.dataset.resetTarget = option.target;
    const text = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = option.title;
    const summary = document.createElement('span');
    summary.textContent = option.summary;
    text.append(name, summary);
    choice.append(icon(option.icon), text);
    list.append(choice);
  }
  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  const cancel = document.createElement('button');
  cancel.type = 'submit';
  cancel.value = 'cancel';
  cancel.textContent = 'Cancel';
  actions.append(cancel);
  form.append(title, description, list, actions);
  dialog.append(form);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right
        || event.clientY < bounds.top || event.clientY > bounds.bottom) {
        dialog.close('cancel');
      }
    }
  });
  document.body.append(dialog);
  return dialog;
}

// eslint-disable-next-line import/prefer-default-export
export function initReset(studio) {
  const button = document.querySelector('#reset-remote');
  if (!button) {
    return;
  }
  const chooser = createChooser();
  let running = false;

  const run = async (option) => {
    const unsaved = studio.dirty && option.target !== 'code'
      ? ' Unsaved edits in the open page are also discarded.' : '';
    if (running || studio.busy || !await studio.confirm({
      title: `${option.title} to remote?`,
      description: `${option.details}${unsaved} This cannot be undone.`,
      confirmLabel: option.title,
      danger: true,
    }) || running || studio.busy) {
      return;
    }
    running = true;
    studio.setBusy(true, 'Resetting…');
    let result;
    try {
      result = await studio.mutate(`${studio.route}/reset/${option.target}`, 'POST', { confirm: true });
    } catch (error) {
      studio.message(error.message, true);
    } finally {
      running = false;
      studio.setBusy(false);
    }
    if (!result) {
      return;
    }
    const page = studio.pagePath;
    if (page && option.target !== 'code') {
      if (!await studio.open(page, { force: true })) {
        studio.clear();
        studio.showTab('pages');
      }
    } else if (page) {
      studio.refreshPreview();
    }
    studio.emit('project-changed');
    studio.message(result.message);
  };

  button.addEventListener('click', () => {
    if (!studio.busy && !running && !chooser.open) {
      chooser.returnValue = '';
      chooser.showModal();
      chooser.querySelector('.reset-option')?.focus();
    }
  });
  chooser.addEventListener('close', () => {
    const option = OPTIONS.find(({ target }) => target === chooser.returnValue);
    if (option) {
      run(option);
    } else {
      button.focus({ preventScroll: true });
    }
  });
}
