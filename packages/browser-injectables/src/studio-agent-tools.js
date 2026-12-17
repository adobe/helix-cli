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
import { reviewDaContent } from './studio-da-conflicts.js';

const currentPage = (studio) => {
  if (!studio.pagePath || studio.busy) {
    throw Error('Open an idle page in Studio first.');
  }
};
const savedPage = (studio) => {
  currentPage(studio);
  if (studio.dirty) {
    throw Error('Save the current editor draft before DA or EDS operations.');
  }
};
const confirm = async (
  studio,
  title,
  description,
  confirmLabel,
  danger = false,
  comparison = null,
) => {
  if (!await studio.confirm({
    title, description, confirmLabel, danger, ...(comparison ? { comparison } : {}),
  })) {
    throw Error('The author cancelled this Studio action.');
  }
};

// eslint-disable-next-line import/prefer-default-export
export async function executeStudioAction(studio, action, isActive = () => true) {
  const { name, args = {} } = action;
  const draft = studio.html;
  const check = () => {
    if (!isActive()) {
      throw Error('This Studio action is no longer active.');
    }
    if (action.page !== (studio.pagePath || null)
      || (action.revision && action.revision !== studio.revision) || studio.html !== draft) {
      throw Error('The editor changed since this action was requested. Read get_context and try again.');
    }
  };
  const ask = async (...options) => {
    await confirm(...options);
    check();
  };
  const mutate = (...options) => {
    check();
    return studio.mutate(...options);
  };
  check();
  if (studio.busy) {
    throw Error('Wait for the current Studio operation to finish.');
  }
  if (name === 'show_panel') {
    studio.showTab(args.panel === 'workspace' ? 'pages' : args.panel);
    return { panel: args.panel };
  }
  if (name === 'open_page') {
    if (!await studio.open(args.path)) {
      throw Error('The author cancelled navigation or the page could not be opened.');
    }
    return { page: studio.pagePath };
  }
  if (name === 'read_local_pdf') {
    await ask(
      studio,
      'Read this local PDF?',
      `${args.path}\n\nExtracted text will be shared with your connected AI assistant. The original PDF stays on this machine. Images and scanned pages are not imported. Nothing is saved, uploaded to DA or published.`,
      'Share PDF text',
    );
    return mutate(`${studio.route}/agent/documents/pdf`, 'POST', { path: args.path, confirm: true });
  }
  if (name === 'set_page_content') {
    currentPage(studio);
    await ask(
      studio,
      'Replace this page draft?',
      `Review the proposed content for ${studio.pagePath}. This replaces its current draft as one undoable edit. Save and publishing are separate steps.`,
      'Apply page draft',
      false,
      {
        file: studio.pagePath,
        before: studio.html,
        after: args.html,
        beforeLabel: 'Current draft',
        afterLabel: 'Proposed draft',
      },
    );
    const content = await mutate(`${studio.route}/agent/page-content`, 'POST', { html: args.html });
    check();
    studio.transaction(() => {
      studio.select(null);
      const editor = studio.editor;
      editor.innerHTML = content.html;
    });
    studio.showTab('outline');
    return { page: studio.pagePath, dirty: studio.dirty, blocks: content.blocks };
  }
  if (name === 'create_page' || name === 'create_block') {
    const page = name === 'create_page';
    await ask(
      studio,
      page ? 'Create this local page?' : 'Create this local block?',
      page ? args.path : `blocks/${args.name}/. No code is pushed to Git.`,
      'Create locally',
    );
    const result = await mutate(`${studio.route}/${page ? 'pages' : 'blocks'}`, 'POST', args);
    studio.emit('project-changed');
    return result;
  }
  if (name === 'insert_block') {
    currentPage(studio);
    await ask(studio, 'Insert this block?', `${args.name} is inserted into ${studio.pagePath}. This is an undoable local draft, not a publish.`, 'Insert block');
    if (action.page !== studio.pagePath || action.revision !== studio.revision) {
      throw Error('The editor changed while confirming insertion.');
    }
    await new Promise((resolve, reject) => {
      studio.emit('insert-block', { name: args.name, resolve, reject });
    });
    return { page: studio.pagePath, dirty: studio.dirty };
  }
  if (name === 'save_page') {
    currentPage(studio);
    await studio.save();
    if (studio.dirty) {
      throw Error('Studio could not save the draft. Check its error before retrying.');
    }
    return { page: studio.pagePath, revision: studio.revision, saved: true };
  }
  if (name === 'undo' || name === 'redo') {
    currentPage(studio);
    const button = document.querySelector(`#${name}`);
    if (!button || button.disabled) {
      throw Error(`Nothing to ${name}.`);
    }
    await ask(
      studio,
      `${name === 'undo' ? 'Undo' : 'Redo'} this editor change?`,
      `This changes the local draft for ${studio.pagePath}.`,
      name === 'undo' ? 'Undo' : 'Redo',
    );
    if (action.page !== studio.pagePath || action.revision !== studio.revision || button.disabled) {
      throw Error('The editor changed while confirming this action.');
    }
    button.click();
    return { page: studio.pagePath, dirty: studio.dirty };
  }
  if (name === 'refresh_preview') {
    currentPage(studio);
    studio.refreshPreview();
    return { refreshed: true };
  }
  if (name === 'push_to_da') {
    savedPage(studio);
    const page = { path: studio.pagePath, revision: studio.revision };
    const delivery = await studio.request(`${studio.route}/eds?path=${encodeURIComponent(page.path)}`);
    if (delivery.synced && delivery.revision === page.revision) {
      return { synced: true, page: page.path };
    }
    let { content } = await studio.request(`${studio.route}/changes`);
    const file = delivery.file;
    if (!content.destination || !file || !content.files.some((entry) => entry.path === file)) {
      throw Error(content.reason || 'Connect DA publishing and save this page before uploading.');
    }
    if (content.mode !== 'http') {
      const destination = /^([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)$/.exec(content.destination);
      if (!destination) {
        throw Error('Connect API-only DA publishing in Changes before uploading this page.');
      }
      await ask(
        studio,
        'Enable page-only DA uploads?',
        `Switch the DA publishing connection for ${content.destination} to its API so only ${file} is reviewed. Local pages and legacy Git history are preserved. This avoids uploading unrelated changes and does not upload or publish anything yet.`,
        'Use DA API',
        true,
      );
      await mutate(`${studio.route}/changes/content/connect`, 'POST', {
        org: destination[1], site: destination[2],
      });
      ({ content } = await studio.request(`${studio.route}/changes`));
      if (content.mode !== 'http') {
        throw Error('DA publishing did not switch to API mode. Check Changes before retrying.');
      }
    }
    if (content.mode === 'http') {
      const reviewed = await reviewDaContent(studio, [file], content.revision, check);
      if (reviewed.cancelled || reviewed.resolved) {
        return reviewed;
      }
      ({ content } = await studio.request(`${studio.route}/changes`));
    }
    const diff = await studio.request(`${studio.route}/changes/diff?target=content&path=${encodeURIComponent(file)}`);
    studio.showTab('changes');
    await ask(
      studio,
      'Push this page to DA?',
      `Upload only ${file} to ${content.destination}.\nThis updates DA source. The live site is unchanged.`,
      'Push to DA',
      true,
      { file, before: diff.before, after: diff.after },
    );
    savedPage(studio);
    if (studio.pagePath !== page.path || studio.revision !== page.revision) {
      throw Error('The page changed during review. Review it again.');
    }
    let result;
    try {
      result = await mutate(`${studio.route}/changes/publish/content`, 'POST', {
        paths: [file], revision: content.revision,
      });
    } catch (error) {
      if (error.status === 409 && content.mode === 'http') {
        ({ content } = await studio.request(`${studio.route}/changes`));
        const reviewed = await reviewDaContent(studio, [file], content.revision, check);
        if (reviewed.cancelled || reviewed.resolved) {
          return reviewed;
        }
      }
      throw error;
    }
    studio.emit('project-changed');
    return result;
  }
  if (name === 'eds_preview' || name === 'publish_page') {
    savedPage(studio);
    const page = { path: studio.pagePath, revision: studio.revision };
    const publishing = name === 'publish_page';
    if (publishing) {
      await ask(
        studio,
        'Publish this page live?',
        `${page.path} becomes public using the synced DA page and remote Git code. Local JS/CSS is not pushed. Other pages are not published.`,
        'Publish live',
        true,
      );
    }
    savedPage(studio);
    if (studio.pagePath !== page.path || studio.revision !== page.revision) {
      throw Error('The page changed before EDS delivery.');
    }
    const result = await mutate(`${studio.route}/eds/${publishing ? 'publish' : 'preview'}`, 'POST', {
      ...page, ...(publishing ? { confirm: true } : {}),
    });
    studio.emit('project-changed');
    return result;
  }
  if (name === 'open_url') {
    currentPage(studio);
    const configuration = args.target === 'local' ? null
      : await studio.request(`${studio.route}/eds?path=${encodeURIComponent(studio.pagePath)}`);
    const origin = args.target === 'local' ? window.location.origin
      : configuration[args.target === 'live' ? 'liveOrigin' : 'previewOrigin'];
    if (!origin) {
      throw Error('This project has no configured EDS URL.');
    }
    const url = new URL(studio.pagePath, origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw Error('Invalid project URL.');
    }
    await ask(studio, 'Open this page?', url.href, 'Open page');
    if (action.page !== studio.pagePath) {
      throw Error('The open page changed while confirming.');
    }
    window.open(url.href, '_blank', 'noopener,noreferrer');
    return { url: url.href, requested: true };
  }
  throw Error('Unsupported Studio action.');
}
