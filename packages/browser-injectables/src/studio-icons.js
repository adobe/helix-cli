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

// 20px stroke icons in the spirit of Spectrum workflow icons.
const PATHS = {
  studio: 'M3.5 16.5l5-13h3l5 13h-4l-3.5-9l-2 5h3',
  github: 'M7 17v-3c-3 .5-3-1.5-4-2 M13 17v-3c0-1-.5-1.5-1-1.5c3-.5 5-1.5 5-5c0-1-.5-2-1-2.5c.5-1.5 0-3 0-3s-1.5 0-3 1c-2-.5-4-.5-6 0c-1.5-1-3-1-3-1s-.5 1.5 0 3C3.5 5.5 3 6.5 3 7.5c0 3.5 2 4.5 5 5c-.5.5-1 1-1 1.5',
  da: 'M4 3h7l5 5v9H4z M11 3v5h5 M6.5 10v4h1a2 2 0 0 0 0-4z M11 14l1.5-4L14 14 M11.5 12.5h2',
  pages: 'M5 2.75h6.5L15 6.25v11H5z M11.5 2.75v3.5H15 M7.5 10h5 M7.5 13h5',
  folder: 'M2.5 5.5V16h15V6H10L8 4H2.5z',
  'folder-open': 'M2.5 8V4h5l2 2h8v3 M2.5 8h15l-2 8H4z',
  'chevron-right': 'M7.5 5l5 5l-5 5',
  'arrow-right': 'M3.5 10h13 M11 4.5l5.5 5.5l-5.5 5.5',
  changes: 'M6 3a2 2 0 1 0 0 4a2 2 0 1 0 0-4z M14 13a2 2 0 1 0 0 4a2 2 0 1 0 0-4z M6 7v10 M6 8c0 3 8 1 8 5',
  outline: 'M3 4.5h14 M6 10h11 M6 15.5h11 M3 8v9.5',
  blocks: 'M3 3h6v6H3z M11 3h6v6h-6z M3 11h6v6H3z M11 11h6v6h-6z',
  sparkles: 'M8 3l1.8 5.2L15 10l-5.2 1.8L8 17l-1.8-5.2L1 10l5.2-1.8z M15.5 2v5 M13 4.5h5 M17 13v5 M14.5 15.5h5',
  add: 'M10 4v12 M4 10h12',
  info: 'M10 2.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15z M10 9v5 M10 6h.01',
  remove: 'M4 10h12',
  search: 'M8.5 3.5a5 5 0 1 0 0 10a5 5 0 1 0 0-10z M12.25 12.25L16.5 16.5',
  undo: 'M7 5L3.5 8.5L7 12 M3.5 8.5h8a4.5 4.5 0 0 1 0 9h-3',
  redo: 'M13 5l3.5 3.5L13 12 M16.5 8.5h-8a4.5 4.5 0 0 0 0 9h3',
  eraser: 'M3 12l7-9l7 5l-7 9H7z M7 7l7 5 M10 17h8',
  refresh: 'M16 10a6 6 0 1 1-1.76-4.24 M16 3.5v3h-3',
  reset: 'M4 10a6 6 0 1 0 1.76-4.24 M4 3.5v3h3',
  save: 'M4 3.5h9.5l2.5 2.5v10.5H4z M7 3.5v4h6v-4 M7 16.5v-5h6v5',
  bold: 'M6 4h5a3 3 0 0 1 0 6H6z M6 10h6a3 3 0 0 1 0 6H6z',
  italic: 'M9 4h6 M5 16h6 M12 4L8 16',
  bullets: 'M8 5h9 M8 10h9 M8 15h9 M3.5 5h.01 M3.5 10h.01 M3.5 15h.01',
  numbers: 'M8 5h9 M8 10h9 M8 15h9 M3 3.5h1.5v4 M3 13h2.5l-2.5 3.5h2.5',
  link: 'M8.5 11.5a3 3 0 0 0 4.24 0l2.5-2.5a3 3 0 0 0-4.24-4.24l-.75.75 M11.5 8.5a3 3 0 0 0-4.24 0l-2.5 2.5a3 3 0 0 0 4.24 4.24l.75-.75',
  unlink: 'M11.5 5.5l.25-.25a3 3 0 0 1 4.24 4.24l-1.5 1.5 M8.5 14.5l-.25.25a3 3 0 0 1-4.24-4.24l1.5-1.5 M3 3l14 14',
  desktop: 'M2.5 4h15v9.5h-15z M7 16.5h6 M10 13.5v3',
  tablet: 'M4.5 2.5h11v15h-11z M9 15h2',
  mobile: 'M6.5 2.5h7v15h-7z M9.25 15h1.5',
  external: 'M11 3.5h5.5V9 M16.5 3.5L9 11 M14 12v4.5H3.5V6H8',
  up: 'M10 16V4 M5 9l5-5l5 5',
  down: 'M10 4v12 M5 11l5 5l5-5',
  duplicate: 'M7 7h9.5v9.5H7z M13 7V3.5H3.5V13H7',
  delete: 'M3.5 5.5h13 M8 5.5V3.5h4v2 M5.5 5.5l.75 11h7.5l.75-11 M8.5 9v4.5 M11.5 9v4.5',
  code: 'M7 6l-4 4l4 4 M13 6l4 4l-4 4 M11 4.5l-2 11',
  eye: 'M2 10s3-5.5 8-5.5s8 5.5 8 5.5s-3 5.5-8 5.5S2 10 2 10z M10 7.75a2.25 2.25 0 1 0 0 4.5a2.25 2.25 0 1 0 0-4.5z',
  download: 'M10 3v9.5 M6 9l4 4l4-4 M4 16.5h12',
  check: 'M4 10.5l4 4l8-9',
  close: 'M5 5l10 10 M15 5L5 15',
  section: 'M3 4h14v12H3z M3 8h14',
  block: 'M3.5 3.5h13v13h-13z M3.5 8h13 M10 8v8.5',
  text: 'M4 5h12 M4 9h12 M4 13h8',
  row: 'M3 7h14 M3 13h14',
  column: 'M7 3v14 M13 3v14',
  pin: 'M10 17.5s-5.5-5-5.5-9a5.5 5.5 0 0 1 11 0c0 4-5.5 9-5.5 9z M10 6.25a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5z',
  send: 'M3 9.5l14-6l-6 14l-2-6z M9 11.5l8-8',
  pen: 'M13.5 3.5l3 3L7 16H4v-3z M11.5 5.5l3 3',
  square: 'M4 4h12v12H4z',
  circle: 'M10 3a7 7 0 1 0 0 14a7 7 0 1 0 0-14z',
  line: 'M4 16L16 4',
  type: 'M4 5V3.5h12V5 M10 3.5v13 M7.5 16.5h5',
  stop: 'M6 6h8v8H6z',
  power: 'M10 3v6.5 M6.25 5.5a6 6 0 1 0 7.5 0',
  tool: 'M12.5 3a4 4 0 0 0-4.3 5.3L3 13.5L6.5 17l5.2-5.2A4 4 0 0 0 17 7.5l-2.5 2.5l-2.5-.5l-.5-2.5z',
  file: 'M5 2.5h6.5L15 6v11.5H5z M11.5 2.5V6H15',
  terminal: 'M3 4h14v12H3z M6 8l2.5 2L6 12 M10.5 12H14',
  read: 'M3 4.5h5a2 2 0 0 1 2 2V16a1.5 1.5 0 0 0-1.5-1.5H3z M17 4.5h-5a2 2 0 0 0-2 2V16a1.5 1.5 0 0 1 1.5-1.5H17z',
  globe: 'M10 2.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15z M2.5 10h15 M10 2.5c2.5 2.5 2.5 12.5 0 15 M10 2.5c-2.5 2.5-2.5 12.5 0 15',
  alert: 'M10 3l7.5 13.5h-15z M10 8.5v3.5 M10 14.5h.01',
  wand: 'M4 16l9-9 M11.5 5.5l3 3 M14 2.5v2 M17.5 6h-2 M16.5 3.5l-1.5 1.5',
  translate: 'M3 4.5h8 M7 3v1.5 M9.5 4.5c-1 3.5-3.5 6-6.5 7.5 M5 7c1 2 2.5 3.5 4.5 4.5 M10.5 17l3-7.5l3 7.5 M11.5 14.5h4',
  image: 'M3 4h14v12H3z M3 13l4-4l4 4l2-2l4 4 M13 7.5h.01',
  accessibility: 'M10 2.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3z M4 7.5l6 1l6-1 M10 8.5v4 M7 17.5l3-5l3 5',
};

const SVG = 'http://www.w3.org/2000/svg';

export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('icon');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', PATHS[name] || PATHS.block);
  svg.append(path);
  return svg;
}

/**
 * Creates a quiet icon-only button. The label is used for screen readers and the tooltip.
 */
export function iconButton(name, label, { className = '' } = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `icon-button ${className}`.trim();
  button.setAttribute('aria-label', label);
  button.dataset.tip = label;
  button.append(icon(name));
  return button;
}

// Adds icons to shell markup that declares data-icon.
export function hydrateIcons(root = document) {
  for (const target of root.querySelectorAll('[data-icon]')) {
    if (!target.querySelector(':scope > svg.icon')) {
      target.prepend(icon(target.dataset.icon));
    }
  }
}

export function initTooltips() {
  const tooltip = document.createElement('div');
  tooltip.className = 'studio-tooltip';
  tooltip.id = 'studio-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  document.body.append(tooltip);
  let target;
  let timer;
  let previousDescription;
  const hide = () => {
    clearTimeout(timer);
    tooltip.hidden = true;
    if (target) {
      if (previousDescription) {
        target.setAttribute('aria-describedby', previousDescription);
      } else {
        target.removeAttribute('aria-describedby');
      }
      target = null;
    }
  };
  const show = (element, delay) => {
    if (element === target) {
      return;
    }
    hide();
    target = element;
    previousDescription = element.getAttribute('aria-describedby');
    timer = setTimeout(() => {
      if (!element.isConnected) {
        hide();
        return;
      }
      tooltip.textContent = element.dataset.tip;
      tooltip.hidden = false;
      const description = [previousDescription, tooltip.id].filter(Boolean).join(' ');
      element.setAttribute('aria-describedby', description);
      const bounds = element.getBoundingClientRect();
      const left = Math.max(8, Math.min(bounds.left, window.innerWidth - tooltip.offsetWidth - 8));
      const top = bounds.bottom + tooltip.offsetHeight + 12 < window.innerHeight
        ? bounds.bottom + 8 : Math.max(8, bounds.top - tooltip.offsetHeight - 8);
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
    }, delay);
  };
  document.addEventListener('pointerover', (event) => {
    const element = event.target.closest('[data-tip]');
    if (element) {
      show(element, 800);
    }
  });
  document.addEventListener('pointerout', (event) => {
    if (target?.contains(event.target) && !target.contains(event.relatedTarget)) {
      clearTimeout(timer);
      timer = setTimeout(hide, 100);
    }
  });
  tooltip.addEventListener('pointerenter', () => clearTimeout(timer));
  tooltip.addEventListener('pointerleave', hide);
  document.addEventListener('focusin', (event) => {
    const element = event.target.closest('[data-tip]');
    if (element) {
      hide();
      show(element, 0);
    } else {
      hide();
    }
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      hide();
    }
  });
  document.addEventListener('click', hide);
  window.addEventListener('resize', hide);
  document.addEventListener('scroll', hide, true);
}
