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
/* global document */
export default async function adapt(block, decorate) {
  if (block.shadowRoot?.querySelector('[data-blocks-ui-content]')) {
    return undefined;
  }
  const root = block.shadowRoot || block.attachShadow({ mode: 'open', delegatesFocus: true });
  const slot = root.querySelector('slot') || document.createElement('slot');
  root.append(slot);
  const links = [];
  try {
    // Keep authored content projected until all private styles are ready.
    await Promise.all(['tokens.css', 'base.css', 'canonical.css'].map((file) => new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = new URL(file, import.meta.url).href;
      link.onload = resolve;
      link.onerror = () => reject(new Error(`Unable to load Blocks UI styles: ${file}`));
      links.push(link);
      root.append(link);
    })));
    const content = document.createElement('div');
    content.className = `${block.className} blocks-ui-root`;
    content.dataset.blocksUiContent = '';
    content.setAttribute('part', 'content');
    for (const attribute of ['data-label', 'data-demo']) {
      if (block.hasAttribute(attribute)) {
        content.setAttribute(attribute, block.getAttribute(attribute));
      }
    }
    const theme = block.dataset.theme || document.documentElement.dataset.theme;
    if (theme === 'light' || theme === 'dark') {
      content.dataset.theme = theme;
    }
    content.append(...block.childNodes);
    try {
      const cleanup = await decorate(content);
      root.append(content);
      slot.remove();
      return cleanup;
    } catch (error) {
      block.append(...content.childNodes);
      throw error;
    }
  } catch (error) {
    links.forEach((link) => link.remove());
    throw error;
  }
}
