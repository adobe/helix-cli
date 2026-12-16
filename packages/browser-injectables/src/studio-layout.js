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

const KEY = 'aem-studio-layout';
const MIN_PANE = 220;
const MIN_SIDEBAR = 200;
const MIN_AI = 320;
const DEFAULT_SIDEBAR = 300;
const DEFAULT_AI = 420;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// eslint-disable-next-line import/prefer-default-export
export function initLayout(workspace = document.querySelector('.workspace')) {
  if (!workspace) {
    return () => {};
  }
  const handles = [...workspace.querySelectorAll('[data-resize]')];
  const controller = new AbortController();
  const { signal } = controller;
  let sidebar = DEFAULT_SIDEBAR;
  let ai = DEFAULT_AI;
  let ratio = 0.5;
  let active;
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY));
    if (Number.isFinite(saved?.sidebar) && Number.isFinite(saved?.ratio)) {
      sidebar = saved.sidebar;
      ratio = saved.ratio;
    }
    if (Number.isFinite(saved?.ai)) {
      ai = saved.ai;
    }
  } catch {
    // Resizing still works when storage is unavailable.
  }
  // The AI assistant replaces the sidebar panel and keeps its own, wider width.
  const assistant = () => {
    const panel = workspace.querySelector('#panel-ai');
    return Boolean(panel && !panel.hidden);
  };
  const minSide = () => (assistant() ? MIN_AI : MIN_SIDEBAR);
  const dimensions = () => {
    const style = window.getComputedStyle(workspace);
    const spacing = (parseFloat(style.columnGap) || 0) * 3
      + (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const width = workspace.clientWidth - workspace.querySelector('.rail').offsetWidth - spacing;
    const side = clamp(assistant() ? ai : sidebar, minSide(), width - MIN_PANE * 2);
    const remaining = width - side;
    const editor = clamp(remaining * ratio, MIN_PANE, remaining - MIN_PANE);
    return {
      width, side, remaining, editor,
    };
  };
  const render = () => {
    if (!window.matchMedia('(min-width: 1101px)').matches) {
      return;
    }
    const {
      width, side, remaining, editor,
    } = dimensions();
    workspace.style.setProperty('--studio-sidebar', `${side}px`);
    workspace.style.setProperty('--studio-editor', `${editor}px`);
    handles.forEach((handle) => {
      const isSidebar = handle.dataset.resize === 'sidebar';
      handle.setAttribute('aria-valuemin', isSidebar ? minSide() : MIN_PANE);
      handle.setAttribute('aria-valuemax', Math.round(isSidebar
        ? width - MIN_PANE * 2 : remaining - MIN_PANE));
      handle.setAttribute('aria-valuenow', Math.round(isSidebar ? side : editor));
      handle.setAttribute('aria-valuetext', `${Math.round(isSidebar ? side : editor)} pixels`);
    });
  };
  const persist = () => {
    try {
      window.localStorage.setItem(KEY, JSON.stringify({ sidebar, ai, ratio }));
    } catch {
      // Private browsing may disable persistent storage.
    }
  };
  const resize = (handle, value) => {
    const { width, remaining } = dimensions();
    if (handle.dataset.resize === 'sidebar') {
      const side = clamp(value, minSide(), width - MIN_PANE * 2);
      if (assistant()) {
        ai = side;
      } else {
        sidebar = side;
      }
    } else {
      ratio = clamp(value, MIN_PANE, remaining - MIN_PANE) / remaining;
    }
    render();
  };
  const finish = () => {
    if (active) {
      active = null;
      document.body.classList.remove('resizing');
      persist();
    }
  };
  handles.forEach((handle) => {
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !window.matchMedia('(min-width: 1101px)').matches) {
        return;
      }
      event.preventDefault();
      const { side, editor } = dimensions();
      active = {
        handle, id: event.pointerId, start: event.clientX, size: handle.dataset.resize === 'sidebar' ? side : editor,
      };
      handle.setPointerCapture(event.pointerId);
      handle.focus();
      document.body.classList.add('resizing');
    }, { signal });
    handle.addEventListener('pointermove', (event) => {
      if (active?.handle === handle && active.id === event.pointerId) {
        resize(handle, active.size + event.clientX - active.start);
      }
    }, { signal });
    handle.addEventListener('pointerup', finish, { signal });
    handle.addEventListener('pointercancel', finish, { signal });
    handle.addEventListener('lostpointercapture', finish, { signal });
    handle.addEventListener('dblclick', () => {
      if (assistant()) {
        ai = DEFAULT_AI;
      } else {
        sidebar = DEFAULT_SIDEBAR;
      }
      ratio = 0.5;
      render();
      persist();
    }, { signal });
    handle.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        return;
      }
      event.preventDefault();
      let value = Number(handle.getAttribute('aria-valuenow'));
      if (event.key === 'Home' || event.key === 'End') {
        value = Number(handle.getAttribute(event.key === 'Home' ? 'aria-valuemin' : 'aria-valuemax'));
      } else {
        value += (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 64 : 16);
      }
      resize(handle, value);
      persist();
    }, { signal });
  });
  const observer = new window.ResizeObserver(render);
  observer.observe(workspace);
  const panels = new window.MutationObserver(render);
  const panel = workspace.querySelector('#panel-ai');
  if (panel) {
    panels.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  }
  render();
  return () => {
    finish();
    controller.abort();
    observer.disconnect();
    panels.disconnect();
  };
}
