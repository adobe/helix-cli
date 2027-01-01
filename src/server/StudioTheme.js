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
import path from 'path';
import fs from 'fs/promises';

const STYLESHEETS = ['styles/styles.css', 'styles/lazy-styles.css'];
const MAX_BYTES = 512 * 1024;
const MAX_TOKENS = 80;
const TOKEN = /(--[a-zA-Z0-9_-]{1,64})\s*:\s*([^;{}]{1,200});/g;
const SAFE_VALUE = /^[\w\s#%().,'"/+*-]+$/;

/**
 * Collects the site's theme from its global stylesheets: :root custom properties (first
 * value wins, so mobile-first defaults are kept) and the button styles authors already use.
 * Stylesheets are project files, but values are bounded and filtered because they become
 * part of an agent prompt.
 */
export default async function describeTheme(directory) {
  const root = await fs.realpath(directory);
  const tokens = new Map();
  const buttons = [];
  const files = [];
  for (const relative of STYLESHEETS) {
    let css;
    try {
      const file = path.join(root, relative);
      // eslint-disable-next-line no-await-in-loop
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > MAX_BYTES) {
        // eslint-disable-next-line no-continue
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      css = (await fs.readFile(file, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
    } catch (error) {
      if (error.code === 'ENOENT') {
        // eslint-disable-next-line no-continue
        continue;
      }
      throw error;
    }
    files.push(relative);
    for (const [, body] of css.matchAll(/:root\s*\{([^}]*)\}/g)) {
      for (const [, name, raw] of body.matchAll(TOKEN)) {
        const value = raw.trim().replace(/\s+/g, ' ');
        if (tokens.size < MAX_TOKENS && !tokens.has(name) && SAFE_VALUE.test(value)) {
          tokens.set(name, value);
        }
      }
    }
    if (buttons.length < 4) {
      for (const [, selector, body] of css.matchAll(/([^{}]*\bbutton\b[^{}]*)\{([^}]*)\}/g)) {
        const rule = `${selector.trim().replace(/\s+/g, ' ')} { ${body.trim().replace(/\s+/g, ' ')} }`;
        if (buttons.length < 4 && rule.length <= 600 && !/[<>`]/.test(rule.replace(/\s>\s/g, ' '))) {
          buttons.push(rule);
        }
      }
    }
  }
  return { files, tokens: [...tokens].map(([name, value]) => ({ name, value })), buttons };
}

/**
 * Prompt instructions for styling a drawn block with the site's theme instead of copying
 * the sketch's pen strokes.
 */
export function themeInstructions(theme, name) {
  const lines = [
    ' Treat the sketch as a wireframe for layout only: do not copy its black outlines, stroke widths,'
    + ' handwriting or white background. Give the block a polished look that matches this site:'
    + ' use the site\'s colors for backgrounds, accents and hover states, its fonts and heading sizes,'
    + ' generous spacing, rounded corners and subtle depth where they fit the design, and the existing'
    + ' button and form-field styles for any buttons, links styled as buttons, or inputs.'
    + ` Reference the theme through var(--token) custom properties inside .${name} rules rather than`
    + ' hard-coding colors, and add block-specific custom properties for any new shades.'
    + ' Look at the blocks already used on the current page and in blocks/ so the new block fits in visually.',
  ];
  if (theme.tokens.length) {
    lines.push(` Site theme tokens from ${theme.files.join(' and ')}: ${theme.tokens.map(({ name: token, value }) => `${token}: ${value}`).join('; ')}.`);
  } else {
    lines.push(' The project defines no theme tokens; read styles/ to infer its colors and fonts.');
  }
  if (theme.buttons.length) {
    lines.push(` Existing button styles to reuse: ${theme.buttons.join(' ')}`);
  }
  return lines.join('');
}
