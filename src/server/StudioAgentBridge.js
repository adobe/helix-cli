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
import { spawn } from 'child_process';
import crypto from 'crypto';
import path from 'path';
import { ACP_COMMANDS, RESUME_COMMANDS } from './StudioAgents.js';

const FILE_KINDS = ['edit', 'delete', 'move'];
const TOOL_STATUSES = ['pending', 'in_progress', 'completed', 'failed', 'cancelled'];
const PLAN_STATUSES = ['pending', 'in_progress', 'completed'];
const SESSION_ID = /^[\w.:-]{1,200}$/;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const clip = (value, length) => (typeof value === 'string' ? value.slice(0, length) : '');

function quote(value, platform) {
  if (/^[\w./:@%+=,-]+$/.test(value)) {
    return value;
  }
  return platform === 'win32' ? `"${value.replace(/"/g, '""')}"` : `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * One project-scoped ACP conversation. Only fixed, native CLI launch commands are accepted.
 * Agents retain their own tool permissions; requests are never auto-approved by Studio.
 */
export default class StudioAgentBridge {
  constructor(directory, {
    spawnAgent = spawn, platform = process.platform, history = null,
  } = {}) {
    this.platform = platform;
    this.directory = directory;
    this.spawnAgent = spawnAgent;
    this.history = history;
    this.child = null;
    this.pending = new Map();
    this.permissions = new Map();
    this.sequence = 0;
    this.requestId = 0;
    this.events = [];
    this.state = 'disconnected';
    this.turn = 0;
    this.idleTimer = null;
    this.activity = null;
    this.cancelling = false;
    this.autoApprove = false;
    this.autoApproved = new Set();
    this.keyed = new Map();
    this.turnTools = new Map();
    this.actions = new Map();
  }

  event(type, text, fields = {}) {
    this.sequence += 1;
    const event = {
      ...fields, sequence: this.sequence, type, text: String(text).slice(0, 32000),
    };
    this.events.push(event);
    this.history?.record(event);
    if (this.events.length > 1000) {
      const [removed] = this.events.splice(0, 1);
      if (removed.id) {
        this.keyed.delete(removed.id);
      }
    }
    return event;
  }

  /**
   * Updates one keyed event in place. It moves to a new sequence so incremental polls see it.
   */
  upsert(id, type, fields) {
    const existing = this.keyed.get(id);
    if (existing) {
      this.sequence += 1;
      Object.assign(existing, fields, { sequence: this.sequence });
      this.history?.record(existing);
      return existing;
    }
    const event = this.event(type, fields.text || '', { ...fields, id });
    this.keyed.set(id, event);
    return event;
  }

  relative(file) {
    if (typeof file !== 'string' || !file) {
      return null;
    }
    const resolved = path.resolve(this.directory, file);
    const relative = path.relative(this.directory, resolved);
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative)
      ? relative.split(path.sep).join('/') : clip(file, 500);
  }

  tool(update) {
    const id = clip(update.toolCallId, 200);
    if (!id) {
      return;
    }
    const key = `tool:${id}`;
    const previous = this.keyed.get(key) || {};
    const files = new Set(previous.files || []);
    for (const location of Array.isArray(update.locations) ? update.locations : []) {
      const file = this.relative(location?.path);
      if (file) {
        files.add(file);
      }
    }
    for (const content of Array.isArray(update.content) ? update.content : []) {
      const file = content?.type === 'diff' ? this.relative(content.path) : null;
      if (file) {
        files.add(file);
      }
    }
    const fields = {
      title: clip(update.title, 500) || previous.title || 'Tool',
      kind: clip(update.kind, 40) || previous.kind || 'other',
      status: TOOL_STATUSES.includes(update.status) ? update.status : previous.status || 'pending',
      files: [...files].slice(0, 50),
    };
    fields.text = fields.title;
    if (this.autoApproved.has(id)) {
      fields.autoApproved = true;
    }
    this.upsert(key, 'tool', fields);
    this.turnTools.set(key, fields);
    this.activity = fields.status === 'completed' || fields.status === 'failed' ? null : 'tool';
  }

  plan(entries) {
    if (!Array.isArray(entries)) {
      return;
    }
    this.upsert(`plan:${this.turn}`, 'plan', {
      text: 'Plan',
      entries: entries.slice(0, 50).map((entry) => ({
        content: clip(entry?.content, 1000),
        status: PLAN_STATUSES.includes(entry?.status) ? entry.status : 'pending',
      })),
    });
  }

  /**
   * The terminal command that resumes this conversation in the agent's own CLI. Session IDs
   * come from the agent, so only plain identifiers are ever placed in a shell command.
   */
  handoff() {
    const resume = Object.hasOwn(RESUME_COMMANDS, this.agent) ? RESUME_COMMANDS[this.agent] : null;
    if (typeof resume !== 'function' || typeof this.sessionId !== 'string' || !/^[\w-]{1,200}$/.test(this.sessionId)) {
      return null;
    }
    const windows = this.platform === 'win32';
    const directory = quote(this.directory, this.platform);
    const command = resume(this.sessionId).map((part) => quote(part, this.platform)).join(' ');
    return {
      agent: this.agent,
      sessionId: this.sessionId,
      directory: this.directory,
      command: `cd ${windows ? '/d ' : ''}${directory} && ${command}`,
    };
  }

  snapshot(after = 0) {
    return {
      state: this.state,
      agent: this.agent || null,
      sessionId: this.sessionId || null,
      turn: this.turn,
      sequence: this.sequence,
      activity: this.state === 'working' ? this.activity : null,
      cancelling: this.cancelling,
      autoApprove: this.autoApprove,
      historyError: this.history?.error || null,
      handoff: this.handoff(),
      images: Boolean(this.capabilities?.promptCapabilities?.image),
      draft: this.draft || null,
      experiment: this.experiment || null,
      events: this.events.filter((event) => event.sequence > after),
      permissions: [...this.permissions.values()]
        .map(({ id, tool, options }) => ({ id, tool, options })),
      actions: [...this.actions.values()].map(({ action }) => action),
    };
  }

  write(message) {
    if (this.child?.stdin.writable) {
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    }
  }

  rpc(method, params, timeout = 60000) {
    this.requestId += 1;
    const id = this.requestId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('The local agent timed out. Disconnect and try again.'));
      }, timeout);
      timer.unref();
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.write({ id, method, params });
    });
  }

  receive(message) {
    if (!message.method && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message || 'The agent rejected this request.'));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method === 'session/update') {
      const update = message.params?.update;
      if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
        this.event('assistant', update.content.text);
        this.activity = 'writing';
      } else if (update?.sessionUpdate === 'user_message_chunk' && update.content?.type === 'text'
        && this.state === 'loading') {
        this.replayUser(update);
      } else if (update?.sessionUpdate === 'agent_thought_chunk') {
        // Reasoning stays private; Studio only shows that the agent is thinking.
        this.activity = 'thinking';
      } else if (['tool_call', 'tool_call_update'].includes(update?.sessionUpdate)) {
        this.tool(update);
      } else if (update?.sessionUpdate === 'plan') {
        this.plan(update.entries);
      }
    } else if (message.method === 'session/request_permission' && message.id !== undefined) {
      const params = message.params || {};
      const id = crypto.randomUUID();
      this.permissions.set(id, {
        id,
        requestId: message.id,
        tool: params.toolCall || {},
        // Never offer persistent changes to a customer's CLI permission configuration.
        options: (params.options || []).filter((option) => ['allow_once', 'reject_once'].includes(option.kind)),
      });
      if (this.turnApproval?.restrict && ['edit', 'delete', 'move'].includes(params.toolCall?.kind)
        && !this.inScope(params.toolCall)) {
        this.approve(id, null);
      } else if (this.autoApprove && !this.turnApproval?.restrict) {
        this.approvePending();
      } else if (this.turnApproval) {
        this.approvePending((permission) => this.inScope(permission.tool));
      }
    } else if (message.id !== undefined && message.method) {
      this.write({ id: message.id, error: { code: -32601, message: 'Client capability not supported.' } });
    }
  }

  /**
   * Shows a user message replayed while loading a previous session. Chunks of one message
   * share a messageId; without IDs, consecutive chunks belong to the same message.
   */
  replayUser(update) {
    const last = this.events.at(-1);
    const messageId = clip(update.messageId, 200) || null;
    if (last?.type === 'user' && last.replayed && last.messageId === messageId) {
      last.text = `${last.text}${update.content.text}`.slice(0, 32000);
      this.sequence += 1;
      last.sequence = this.sequence;
      this.history?.record(last, true);
    } else {
      this.event('user', update.content.text, { replayed: true, messageId });
    }
  }

  /**
   * Starts the agent and opens a conversation: a new one, or with `sessionId` a previous one
   * (session/load replays its history; session/resume continues it without history).
   */
  async connect(agent, { sessionId, mcpServers = [] } = {}) {
    if (this.child) {
      fail(409, 'Disconnect the current agent before starting another conversation.');
    }
    if (!Object.hasOwn(ACP_COMMANDS, agent)) {
      fail(400, 'This agent has no native ACP adapter. Choose Copilot, Gemini CLI, or OpenCode.');
    }
    if (sessionId !== undefined && (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId))) {
      fail(400, 'Enter a session ID of letters, numbers, dots, dashes, underscores or colons.');
    }
    if (this.history) {
      await this.history.flush();
      if (this.child) {
        fail(409, 'Disconnect the current agent before starting another conversation.');
      }
      this.history.start(agent, sessionId);
    }
    const [command, ...args] = ACP_COMMANDS[agent];
    this.agent = agent;
    this.mcpServers = mcpServers;
    this.sessionId = null;
    this.events = [];
    this.keyed.clear();
    this.turnTools.clear();
    this.autoApproved.clear();
    this.permissions.clear();
    this.turn = 0;
    this.activity = null;
    this.cancelling = false;
    this.autoApprove = false;
    this.state = 'connecting';
    const child = this.spawnAgent(command, args, {
      cwd: this.directory,
      shell: process.platform === 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, SKILL_CHAR_BUDGET: process.env.SKILL_CHAR_BUDGET || '64000' },
    });
    this.child = child;
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      if (this.child !== child) {
        return;
      }
      buffer += data;
      if (buffer.length > 4 * 1024 * 1024) {
        this.event('error', 'Agent protocol output exceeded the limit.');
        this.close();
        return;
      }
      let end = buffer.indexOf('\n');
      while (end !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          this.receive(JSON.parse(line));
        } catch {
          // Non-protocol diagnostics belong on stderr, not in the conversation.
        }
        end = buffer.indexOf('\n');
      }
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (data) => {
      stderr = `${stderr}${data}`.slice(-4000);
    });
    child.stdin.on('error', () => {});
    child.on('error', (error) => {
      if (this.child === child) {
        this.event('error', `Unable to start ${command}: ${error.message}`);
        this.close();
      }
    });
    child.on('exit', (code) => {
      if (this.child === child) {
        this.event('error', `Local agent exited (${code ?? 'signal'}). ${stderr}`);
        this.close();
      }
    });
    try {
      const initialized = await this.rpc('initialize', {
        protocolVersion: 1,
        clientInfo: { name: 'aem-studio', title: 'AEM Studio', version: '1.0.0' },
        clientCapabilities: { _meta: { 'github.com/copilot': { interactive: true } } },
      });
      this.capabilities = initialized?.agentCapabilities || {};
      if (initialized.protocolVersion !== 1) {
        throw new Error('This agent uses an unsupported ACP protocol version.');
      }
      if (sessionId) {
        await this.resume(sessionId);
      } else {
        const session = await this.rpc('session/new', { cwd: this.directory, mcpServers: this.mcpServers });
        this.sessionId = session.sessionId;
        if (!this.sessionId) {
          throw new Error('The agent did not create a conversation.');
        }
      }
      this.state = 'ready';
      this.activity = null;
      if (this.history?.current) {
        this.history.current.sessionId = this.sessionId;
      }
      this.event('status', sessionId
        ? `Resumed session ${sessionId}. New messages continue that conversation.`
        : 'Connected. Messages use your local CLI account and project permissions.');
      this.touch();
      this.history?.flush();
    } catch (error) {
      if (this.child === child) {
        this.close();
      }
      if (error.status) {
        throw error;
      }
      fail(502, sessionId
        ? `Could not resume session ${sessionId}: ${error.message} Check the session ID, or start fresh.`
        : `${error.message} Check the CLI's sign-in in your terminal, then reconnect.`);
    }
    return this.snapshot();
  }

  async resume(sessionId) {
    const params = { sessionId, cwd: this.directory, mcpServers: this.mcpServers };
    if (this.capabilities.loadSession) {
      this.sessionId = sessionId;
      this.state = 'loading';
      await this.rpc('session/load', params, 5 * 60 * 1000);
      // Replayed history is complete; replayed tool calls are not part of a live turn.
      this.turnTools.clear();
    } else if (this.capabilities.sessionCapabilities?.resume) {
      await this.rpc('session/resume', params);
      this.sessionId = sessionId;
    } else {
      fail(409, 'This agent cannot resume sessions in Studio. Start fresh instead.');
    }
  }

  touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.event('status', 'Disconnected after 30 minutes without a message.');
      this.close();
    }, 30 * 60 * 1000);
    this.idleTimer.unref();
  }

  requestAction(name, args, context) {
    if (this.state !== 'working' || this.actions.size) {
      fail(409, 'Studio actions require a working agent and run one at a time.');
    }
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.actions.delete(id);
        reject(Object.assign(Error('Studio did not complete the action. Check the browser before retrying.'), { status: 408 }));
      }, 120000);
      timer.unref();
      this.actions.set(id, {
        action: {
          id,
          name,
          args,
          clientId: context.clientId,
          page: context.page,
          revision: context.editorRevision,
        },
        finish: (result, error) => {
          clearTimeout(timer);
          this.actions.delete(id);
          if (error) {
            reject(Object.assign(Error(error), { status: 409 }));
          } else {
            resolve(result);
          }
        },
      });
    });
  }

  completeAction(id, clientId, result, error) {
    const pending = this.actions.get(id);
    if (!pending || pending.action.clientId !== clientId) {
      fail(404, 'This Studio action is no longer pending for this browser.');
    }
    if (!error && result && !result.cancelled && !result.resolved) {
      const { name, args, page } = pending.action;
      if (['create_page', 'open_page', 'save_page', 'push_to_da', 'eds_preview', 'publish_page'].includes(name)) {
        this.event('artifact', 'Page output', {
          kind: 'page',
          path: ['create_page', 'open_page'].includes(name) ? args.path : page,
          operation: name,
        });
      } else if (name === 'create_block') {
        this.event('artifact', 'Block output', { kind: 'block', name: args.name, operation: name });
      }
    }
    pending.finish(result, typeof error === 'string' ? error.slice(0, 1000) : null);
  }

  /**
   * Sends one turn. Options: image (base64 PNG shown to the agent and in the conversation),
   * approve ({ kinds, directory }: one-time approvals for this turn only, for edits inside
   * that project directory and the other listed kinds) and draft (a block being built).
   */
  send(text, context = '', {
    image, approve, draft, experiment,
  } = {}) {
    if (this.state !== 'ready') {
      fail(409, 'Connect an idle agent before sending a message.');
    }
    if (typeof text !== 'string' || !text.trim() || text.length > 16000) {
      fail(400, 'Write a message of up to 16,000 characters.');
    }
    if (image && !this.capabilities?.promptCapabilities?.image) {
      fail(400, 'This agent cannot read images. Connect GitHub Copilot or OpenCode to draw blocks.');
    }
    clearTimeout(this.idleTimer);
    this.state = 'working';
    this.activity = 'thinking';
    this.cancelling = false;
    this.turnTools.clear();
    this.turnApproval = approve || null;
    this.draft = draft || null;
    this.experiment = experiment || null;
    const { child } = this;
    this.event('user', text, image ? { image } : {});
    const prompt = [{ type: 'text', text: `${context}\n\n${text}`.trim() }];
    if (image) {
      prompt.push({ type: 'image', mimeType: 'image/png', data: image });
    }
    this.rpc('session/prompt', {
      sessionId: this.sessionId,
      prompt,
    }, 10 * 60 * 1000).then((result) => {
      if (this.child !== child) {
        return;
      }
      this.finishTurn(result?.stopReason);
    }).catch((error) => {
      if (this.child === child) {
        this.event('error', error.message);
        this.close();
      }
    });
    return this.snapshot();
  }

  finishTurn(stopReason) {
    const stopped = stopReason === 'cancelled';
    const files = new Set();
    for (const [key, tool] of this.turnTools) {
      if (['pending', 'in_progress'].includes(tool.status)) {
        this.upsert(key, 'tool', { status: stopped ? 'cancelled' : 'completed' });
      }
      if (FILE_KINDS.includes(tool.kind) && this.keyed.get(key)?.status === 'completed') {
        tool.files.forEach((file) => files.add(file));
      }
    }
    this.turnTools.clear();
    this.turnApproval = null;
    this.state = 'ready';
    this.activity = null;
    this.cancelling = false;
    this.turn += 1;
    this.event('turn', stopped ? 'Stopped. Review any partial file changes.' : 'Turn complete. Review the project diff.', {
      stopReason: clip(stopReason, 40) || 'end_turn',
      files: [...files].slice(0, 50),
      ...(this.draft ? { draft: this.draft } : {}),
      ...(this.experiment ? { experiment: this.experiment } : {}),
    });
    this.draft = null;
    this.experiment = null;
    this.touch();
    if (!stopped) {
      this.history?.capture?.([...files]);
    }
    this.history?.flush();
  }

  cancel() {
    if (this.state !== 'working') {
      fail(409, 'The agent is not working on a message.');
    }
    if (!this.cancelling) {
      this.cancelling = true;
      this.write({ method: 'session/cancel', params: { sessionId: this.sessionId } });
      for (const permission of this.permissions.values()) {
        this.write({ id: permission.requestId, result: { outcome: { outcome: 'cancelled' } } });
      }
      this.permissions.clear();
      for (const pending of this.actions.values()) {
        pending.finish(null, 'The author stopped this Studio action.');
      }
    }
    return this.snapshot();
  }

  approve(id, optionId) {
    const permission = this.permissions.get(id);
    if (!permission) {
      fail(404, 'This permission request is no longer pending.');
    }
    if (optionId !== null && !permission.options.some((option) => option.optionId === optionId)) {
      fail(400, 'Choose an offered one-time permission.');
    }
    this.write({
      id: permission.requestId,
      result: { outcome: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId } },
    });
    this.permissions.delete(id);
    return this.snapshot();
  }

  /**
   * Answers permission requests for the rest of this conversation with each request's own
   * one-time allow option. It never selects persistent options, so CLI settings are unchanged.
   */
  setAutoApprove(enabled) {
    if (typeof enabled !== 'boolean') {
      fail(400, 'Choose whether to approve tool requests automatically.');
    }
    if (this.state === 'disconnected') {
      fail(409, 'Connect an agent before changing its approvals.');
    }
    this.autoApprove = enabled;
    if (enabled) {
      this.approvePending();
    }
    return this.snapshot();
  }

  /**
   * Whether a tool request matches this turn's scoped approvals. Edits must name at least
   * one file, and every file must be inside the approved directory.
   */
  inScope(tool) {
    const scope = this.turnApproval;
    if (!scope || !scope.kinds.includes(tool?.kind)) {
      return false;
    }
    if (tool.kind !== 'edit') {
      return true;
    }
    const input = tool.rawInput || {};
    const files = [
      ...(Array.isArray(tool.locations) ? tool.locations.map((location) => location?.path) : []),
      ...(Array.isArray(tool.content) ? tool.content.filter((entry) => entry?.type === 'diff').map((entry) => entry.path) : []),
      input.path, input.fileName, input.file_path, input.filePath,
    ].filter((file) => typeof file === 'string' && file);
    const root = path.resolve(this.directory, scope.directory);
    return files.length > 0 && files.every((file) => {
      const relative = path.relative(root, path.resolve(this.directory, file));
      return relative && !relative.startsWith('..') && !path.isAbsolute(relative);
    });
  }

  approvePending(filter = () => true) {
    for (const permission of [...this.permissions.values()].filter(filter)) {
      if (this.turnApproval?.restrict && !this.inScope(permission.tool)) {
        // eslint-disable-next-line no-continue
        continue;
      }
      const allow = permission.options.find((option) => option.kind === 'allow_once');
      if (allow) {
        this.approve(permission.id, allow.optionId);
        const toolCallId = clip(permission.tool.toolCallId, 200);
        if (toolCallId) {
          this.autoApproved.add(toolCallId);
          if (this.keyed.has(`tool:${toolCallId}`)) {
            this.upsert(`tool:${toolCallId}`, 'tool', { autoApproved: true });
          }
        }
      }
    }
  }

  close() {
    clearTimeout(this.idleTimer);
    if (this.state === 'working') {
      this.write({ method: 'session/cancel', params: { sessionId: this.sessionId } });
    }
    for (const permission of this.permissions.values()) {
      this.write({ id: permission.requestId, result: { outcome: { outcome: 'cancelled' } } });
    }
    this.permissions.clear();
    for (const action of this.actions.values()) {
      action.finish(null, 'The agent disconnected before the Studio action completed.');
    }
    const { child } = this;
    this.child = null;
    this.state = 'disconnected';
    this.activity = null;
    this.cancelling = false;
    this.autoApprove = false;
    this.turnApproval = null;
    this.draft = null;
    this.experiment = null;
    for (const pending of this.pending.values()) {
      pending.reject(new Error('The local agent disconnected.'));
    }
    this.pending.clear();
    child?.stdin.end();
    child?.kill();
    this.history?.flush();
  }
}
