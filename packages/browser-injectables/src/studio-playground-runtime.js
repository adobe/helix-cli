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

const {
  blockName, blockModule, requestId, aemHelpers,
} = document.body.dataset;
const status = document.getElementById('aem-studio-playground-status');

function signal(state, message) {
  document.body.classList.add('appear');
  document.documentElement.dataset.playgroundStatus = state;
  status.hidden = state === 'ready';
  if (message) {
    status.textContent = message;
  }
  window.parent.postMessage({
    type: 'aem-studio-playground',
    requestId,
    status: state,
    ...(message ? { message } : {}),
  }, window.location.origin);
}

// Links and authored controls are visual content here, not navigation or submissions.
document.addEventListener('click', (event) => {
  if (event.target.closest('a')) {
    event.preventDefault();
  }
}, true);
document.addEventListener('submit', (event) => event.preventDefault(), true);

function visible(block) {
  const { width, height } = block.getBoundingClientRect();
  if (!block.isConnected || width <= 0 || height <= 0) {
    return false;
  }
  for (let ancestor = block; ancestor; ancestor = ancestor.parentElement) {
    const style = window.getComputedStyle(ancestor);
    if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)
      || Number(style.opacity) === 0) {
      return false;
    }
  }
  return true;
}

async function decorate() {
  try {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(blockName)) {
      throw new Error('Invalid project block selection.');
    }
    const main = document.querySelector('main');
    const block = main?.firstElementChild?.firstElementChild;
    if (!block || block.classList[0] !== blockName) {
      throw new Error('The selected block sample is missing.');
    }
    if (aemHelpers === 'true') {
      const helperPath = '/scripts/aem.js';
      const helpers = await import(helperPath);
      helpers.decorateButtons?.(main);
      await helpers.decorateIcons?.(main);
      helpers.decorateSections?.(main);
      helpers.decorateBlock?.(block);
    }
    block.classList.add('block');
    block.dataset.blockName = blockName;
    block.dataset.blockStatus = 'loading';
    const module = await import(blockModule || `/blocks/${blockName}/${blockName}.js`);
    if (typeof module.default === 'function') {
      await module.default(block);
    }
    block.dataset.blockStatus = 'loaded';
    const section = block.closest('.section');
    if (section) {
      section.dataset.sectionStatus = 'loaded';
      // EDS loadSection normally clears the hiding style installed by decorateSections.
      section.style.removeProperty('display');
    }
    main.closest('body').classList.add('appear');
    const images = [...block.querySelectorAll('img')].map((image) => {
      image.setAttribute('loading', 'eager');
      return image.decode?.().catch(() => {});
    });
    await Promise.race([
      Promise.all([document.fonts.ready, ...images]),
      new Promise((resolve) => { window.setTimeout(resolve, 3000); }),
    ]);
    const deadline = window.performance.now() + 2000;
    while (!visible(block) && window.performance.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        window.setTimeout(resolve, 50);
      });
    }
    if (!visible(block)) {
      throw new Error('The selected block is empty or hidden after decoration. Check its project CSS and module.');
    }
    signal('ready');
  } catch (error) {
    signal('error', `Unable to render ${blockName || 'block'}: ${error.message}`);
  }
}

decorate();
