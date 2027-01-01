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
// eslint-disable-next-line import/no-unresolved
import { assert } from '@esm-bundle/chai';
import { createDialog } from '../src/studio-dialog.js';

describe('Studio confirmation review', () => {
  let controller;
  let dialog;

  beforeEach(() => {
    controller = createDialog();
    dialog = document.querySelector('dialog');
  });

  afterEach(() => {
    dialog.remove();
  });

  it('shows complete, inert before/after content instead of raw HTML in the description', async () => {
    const description = 'Upload only example.html to org/site.\nThe live site is unchanged.';
    const result = controller.confirm({
      title: 'Push this page to DA?',
      description,
      confirmLabel: 'Push to DA',
      comparison: {
        file: 'example.html',
        before: '<main><h1>Example</h1><p>Original text</p></main>',
        after: `<main><h1>Example</h1><p>Hello</p>${'<p>More content</p>'.repeat(150)}<p>Last paragraph</p><script>parent.badComparison = true;</script><img src="javascript:bad()" onerror="bad()"><a href="javascript:bad()">Link</a></main>`,
      },
    });
    assert.equal(dialog.querySelector('#dialog-description').textContent, description);
    assert.isTrue(dialog.querySelector('.dialog-comparison').open);
    const before = dialog.querySelector('[data-side="before"]');
    const after = dialog.querySelector('[data-side="after"]');
    assert.include(before.srcdoc, 'Original');
    assert.include(after.srcdoc, 'Last paragraph');
    assert.include(after.srcdoc, 'data-comparison-change="added"');
    assert.notInclude(after.srcdoc, 'onerror');
    assert.notMatch(after.srcdoc, /javascript:/);
    assert.notInclude(after.srcdoc, 'badComparison');
    assert.equal(after.getAttribute('sandbox'), 'allow-same-origin');
    dialog.querySelector('[value="confirm"]').click();
    assert.isTrue(await result);
  });

  it('clears the comparison for subsequent prompts and still respects cancellation', async () => {
    const reviewed = controller.confirm({
      title: 'Review page',
      confirmLabel: 'Continue',
      comparison: { file: 'example.html', before: '<p>Before</p>', after: '<p>After</p>' },
    });
    dialog.querySelector('[type="button"]').click();
    assert.isFalse(await reviewed);
    const prompted = controller.prompt({
      title: 'DA destination', label: 'Organization/site', confirmLabel: 'Save',
    });
    assert.isTrue(dialog.querySelector('.dialog-comparison').hidden);
    assert.isFalse(dialog.classList.contains('dialog-review'));
    assert.isNull(dialog.querySelector('[data-side="after"]').getAttribute('srcdoc'));
    dialog.querySelector('input').value = 'org/site';
    dialog.querySelector('[value="confirm"]').click();
    assert.equal(await prompted, 'org/site');
  });
});
