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

export default function pageChecks(doc) {
  const findings = [];
  const add = (severity, title, detail) => findings.push({ severity, title, detail });
  const main = doc.querySelector('main') || doc.body;
  const headings = [...main.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  const h1s = headings.filter((heading) => heading.tagName === 'H1').length;
  if (h1s !== 1) {
    add('warning', 'Primary heading', `Found ${h1s} H1 headings; review the page heading hierarchy.`);
  }
  let level = 0;
  headings.forEach((heading) => {
    const next = Number(heading.tagName.slice(1));
    if (level && next > level + 1) {
      add('warning', 'Skipped heading level', `${heading.tagName}: ${heading.textContent.trim().slice(0, 100)}`);
    }
    level = next;
  });
  const images = [...main.querySelectorAll('img')];
  images.forEach((image, index) => {
    if (!image.hasAttribute('alt')) {
      add('warning', 'Image needs an alt decision', `Image ${index + 1} has no alt attribute. Describe informative images; use an empty alt for decoration.`);
    }
    if (image.complete && !image.naturalWidth && (image.currentSrc || image.getAttribute('src'))) {
      add('error', 'Image did not load', `Image ${index + 1}: check its source in the rendered preview.`);
    }
  });
  const controls = [...main.querySelectorAll('a,button,input,select,textarea')].slice(0, 2000);
  controls.forEach((control) => {
    if (control.matches('input[type="hidden"],a:not([href])')
      || control.closest('[hidden],[aria-hidden="true"]')
      || (doc.defaultView && !control.getClientRects().length)) {
      return;
    }
    const labelled = (control.getAttribute('aria-labelledby') || '').split(/\s+/)
      .some((id) => doc.getElementById(id)?.textContent.trim());
    const named = control.getAttribute('aria-label')?.trim() || labelled
      || [...(control.labels || [])].some((label) => label.textContent.trim())
      || control.textContent.trim() || control.getAttribute('title')?.trim()
      || control.querySelector('img[alt]:not([alt=""])')
      || (control.matches('input[type="submit"],input[type="button"]') && control.value);
    if (!named) {
      add('warning', 'Control needs an accessible name', `${control.tagName.toLowerCase()}${control.getAttribute('type') ? ` (${control.getAttribute('type')})` : ''}: check its visible label or accessible name.`);
    }
    if (control.matches('a[href^="#"]') && control.hash.length > 1) {
      let id;
      try {
        id = decodeURIComponent(control.hash.slice(1));
      } catch {
        id = '';
      }
      if (!id || !doc.getElementById(id)) {
        add('warning', 'Missing anchor target', control.getAttribute('href').slice(0, 100));
      }
    }
  });
  main.querySelectorAll('[data-block-name]').forEach((block) => {
    if (block.dataset.blockStatus !== 'loaded') {
      add('warning', 'Block is not marked loaded', `${block.dataset.blockName}: ${block.dataset.blockStatus || 'no runtime status'}`);
    }
  });
  const resources = doc.defaultView?.performance?.getEntriesByType('resource') || [];
  resources.filter((entry) => entry.responseStatus >= 400).slice(0, 100).forEach((entry) => {
    let pathname;
    try {
      pathname = new URL(entry.name).pathname;
    } catch {
      pathname = '(resource)';
    }
    add('error', 'Resource request failed', `${entry.responseStatus} ${pathname}`);
  });
  const nav = doc.defaultView?.performance?.getEntriesByType('navigation')[0];
  return {
    findings,
    metrics: {
      'DOM ready': nav?.domContentLoadedEventEnd > 0 ? `${Math.round(nav.domContentLoadedEventEnd)} ms` : 'Not recorded',
      'Load event': nav?.loadEventEnd > 0 ? `${Math.round(nav.loadEventEnd)} ms` : 'Not recorded',
      'Resource entries': resources.length,
      'Reported transfer': `${Math.round(resources.reduce((sum, entry) => sum + (entry.transferSize || 0), 0) / 1024)} KiB`,
    },
    note: 'Read-only checks of this saved local preview, not a Lighthouse audit or field telemetry. Cached/cross-origin transfer sizes and failures may not be reported. Manual accessibility review is still required.',
  };
}
