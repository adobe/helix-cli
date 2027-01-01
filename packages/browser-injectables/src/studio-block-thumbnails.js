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

const LAYOUTS = {
  accordion: 'accordion',
  cards: 'cards',
  carousel: 'carousel',
  columns: 'columns',
  hero: 'hero',
  embed: 'media',
  video: 'media',
  form: 'form',
  'contact-form': 'form',
  header: 'header',
  footer: 'footer',
  fragment: 'fragment',
  tabs: 'tabs',
  breadcrumbs: 'breadcrumbs',
  breadcrumb: 'breadcrumbs',
  cta: 'hero',
  pricing: 'cards',
  testimonials: 'cards',
  stats: 'columns',
};

function sketch(layout) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 280 112');
  svg.setAttribute('aria-hidden', 'true');
  const shape = (tag, attributes) => {
    const node = document.createElementNS(svg.namespaceURI, tag);
    Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, value));
    svg.append(node);
  };
  const box = (x, y, width, height, tone = 'paper') => {
    shape('rect', {
      x, y, width, height, rx: 3, class: `thumbnail-${tone}`,
    });
  };
  const lines = (x, y, width) => {
    box(x, y, width, 4, 'ink');
    box(x, y + 9, width * 0.8, 3, 'line');
    box(x, y + 17, width * 0.6, 3, 'line');
  };
  const media = (x, y, width, height) => {
    box(x, y, width, height, 'accent');
    shape('path', {
      d: `M${x + 5} ${y + height - 5} l${width * 0.3} -${height * 0.45} l${width * 0.22} ${height * 0.2} l${width * 0.18} -${height * 0.3} L${x + width - 5} ${y + height - 5} Z`,
      class: 'thumbnail-landscape',
    });
  };
  if (layout === 'accordion') {
    [16, 68, 87].forEach((y) => box(32, y, 216, y === 16 ? 45 : 14));
    box(42, 23, 112, 4, 'ink');
    box(42, 37, 181, 3, 'line');
    box(42, 45, 154, 3, 'line');
    [73, 92].forEach((y) => box(42, y, 96, 3, 'ink'));
    [24, 73, 92].forEach((y) => shape('path', { d: `M232 ${y} l3 3 l3 -3`, class: 'thumbnail-chevron' }));
  } else if (layout === 'cards') {
    [24, 105, 186].forEach((x) => {
      box(x, 15, 70, 82);
      media(x + 5, 20, 60, 36);
      lines(x + 8, 65, 50);
    });
  } else if (layout === 'hero' || layout === 'columns') {
    box(24, 15, 232, 82);
    media(150, 22, 98, 68);
    lines(34, 33, 95);
    if (layout === 'hero') {
      box(34, 68, 45, 12, 'accent');
    } else {
      box(34, 69, 84, 3, 'line');
      box(34, 77, 70, 3, 'line');
    }
  } else if (layout === 'media' || layout === 'carousel') {
    media(38, 13, 204, 76);
    if (layout === 'media') {
      shape('circle', {
        cx: 140, cy: 50, r: 13, class: 'thumbnail-paper',
      });
      shape('path', { d: 'M137 43 l10 7 l-10 7 Z', class: 'thumbnail-ink' });
    } else {
      [129, 140, 151].forEach((cx) => shape('circle', {
        cx, cy: 99, r: 2, class: cx === 129 ? 'thumbnail-landscape' : 'thumbnail-line',
      }));
    }
  } else if (layout === 'form') {
    box(45, 10, 190, 92);
    [23, 47].forEach((y) => {
      box(58, y, 51, 3, 'line');
      box(58, y + 7, 164, 12, 'field');
    });
    box(58, 79, 58, 12, 'accent');
  } else if (layout === 'header' || layout === 'breadcrumbs') {
    box(22, 31, 236, 45);
    box(34, 46, 37, 13, 'accent');
    [93, 143, 193].forEach((x) => box(x, 50, 33, 4, 'ink'));
  } else if (layout === 'footer') {
    box(22, 22, 236, 68);
    [35, 115, 189].forEach((x) => lines(x, 36, 48));
    box(35, 75, 210, 2, 'line');
  } else if (layout === 'tabs') {
    box(28, 35, 224, 61);
    [28, 90, 152].forEach((x) => box(x, 15, 55, 16, x === 28 ? 'accent' : 'paper'));
    lines(43, 52, 164);
    box(43, 79, 190, 3, 'line');
  } else {
    box(44, 13, 198, 72, 'accent');
    box(36, 21, 198, 72);
    lines(52, 38, 110);
    box(52, 73, 165, 3, 'line');
  }
  return svg;
}

/**
 * A scaled-down, non-interactive render of a project block from the local playground.
 * The frame loads lazily and is hidden from assistive technology; the card's preview
 * button is the accessible control.
 */
function live(block, url) {
  const viewport = document.createElement('span');
  viewport.className = 'block-thumbnail-live';
  const frame = document.createElement('iframe');
  frame.title = `${block.title} thumbnail`;
  frame.loading = 'lazy';
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  // Project code renders exactly as on the site; same origin lets its module scripts load.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.src = url;
  viewport.append(frame);
  return viewport;
}

/**
 * Card thumbnail. Known layouts get a sketch; custom project blocks with authored content
 * (options.previewUrl) get a live render of the real block; others get a generic icon.
 */
export default function blockThumbnail(block, onPreview, { previewUrl } = {}) {
  const layout = LAYOUTS[block.name];
  // Online examples stay the preview for collection blocks; other project blocks with
  // authored content preview locally.
  const local = previewUrl && !block.exampleUrl;
  const preview = block.exampleUrl || previewUrl;
  const node = document.createElement(preview ? 'button' : 'div');
  node.className = 'block-thumbnail';
  if (preview) {
    node.type = 'button';
    node.setAttribute('aria-label', `Preview ${block.title}`);
    node.setAttribute('aria-haspopup', 'dialog');
    node.addEventListener('click', () => onPreview(local ? { ...block, exampleUrl: previewUrl, local: true } : block, node));
  }
  // Known layouts keep their sketch; custom blocks show a live render instead of an icon.
  const rendered = previewUrl && !layout;
  if (rendered) {
    node.classList.add('live');
    node.append(live(block, previewUrl));
  } else {
    node.append(layout ? sketch(layout) : icon('block'));
  }
  const caption = document.createElement('span');
  caption.className = 'block-thumbnail-caption';
  const label = document.createElement('span');
  label.textContent = (rendered && 'Live preview') || (layout ? 'Layout sketch' : 'Custom block');
  caption.append(label);
  if (preview) {
    const action = document.createElement('span');
    action.append(icon('eye'), 'Preview');
    caption.append(action);
  }
  node.append(caption);
  return node;
}
