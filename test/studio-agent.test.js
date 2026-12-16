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
import assert from 'assert';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import sinon from 'sinon';
import StudioAgentBridge from '../src/server/StudioAgentBridge.js';

const tick = () => new Promise((resolve) => {
  setImmediate(resolve);
});

describe('Studio native agent conversation', () => {
  let bridge;
  let children;
  let spawnAgent;
  let autoInitialize;
  let capabilities;

  function fakeAgent() {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.requests = [];
    child.reply = (id, result) => child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
    child.notify = (update) => child.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'native-session', update },
    })}\n`);
    child.stdin.on('data', (data) => {
      const request = JSON.parse(String(data));
      child.requests.push(request);
      if (request.method === 'initialize' && autoInitialize) {
        child.reply(request.id, { protocolVersion: 1, agentCapabilities: capabilities });
      } else if (request.method === 'session/new') {
        child.reply(request.id, { sessionId: 'native-session' });
      }
    });
    child.kill = sinon.spy();
    children.push(child);
    return child;
  }

  beforeEach(() => {
    children = [];
    autoInitialize = true;
    capabilities = undefined;
    spawnAgent = sinon.spy(fakeAgent);
    bridge = new StudioAgentBridge('/test/project', { spawnAgent, platform: 'darwin' });
  });

  afterEach(() => bridge.close());

  it('starts only an allowlisted native agent in the project without auto-approval flags', async () => {
    await assert.rejects(bridge.connect('__proto__'), { status: 400 });
    await assert.rejects(bridge.connect('claude'), { status: 400 });
    await bridge.connect('copilot');
    assert.equal(spawnAgent.firstCall.args[0], 'copilot');
    assert.deepEqual(spawnAgent.firstCall.args[1], ['--acp']);
    assert.equal(spawnAgent.firstCall.args[2].cwd, '/test/project');
    assert.equal(bridge.snapshot().state, 'ready');
    await assert.rejects(bridge.connect('gemini'), { status: 409 });
    assert.deepEqual(children[0].requests[1].params, { cwd: '/test/project', mcpServers: [] });
  });

  it('exposes project-scoped MCP tools to new and resumed native sessions', async () => {
    const mcpServers = [{
      name: 'aem-studio', command: 'node', args: ['studio-mcp.js'], env: [],
    }];
    await bridge.connect('copilot', { mcpServers });
    assert.deepEqual(children[0].requests[1].params.mcpServers, mcpServers);
    assert.equal(spawnAgent.firstCall.args[2].env.SKILL_CHAR_BUDGET, process.env.SKILL_CHAR_BUDGET || '64000');
    bridge.close();
    capabilities = { loadSession: true };
    const connecting = bridge.connect('copilot', { sessionId: 'old-session', mcpServers });
    await tick();
    await tick();
    const load = children[1].requests.find((request) => request.method === 'session/load');
    assert.deepEqual(load.params.mcpServers, mcpServers);
    children[1].reply(load.id, {});
    await connecting;
  });

  it('routes one Studio action to its originating browser and returns its real result', async () => {
    await bridge.connect('copilot');
    bridge.send('Save this page');
    const result = bridge.requestAction('save_page', {}, {
      clientId: 'browser-one', page: '/about', editorRevision: 'revision',
    });
    const [action] = bridge.snapshot().actions;
    assert.equal(action.page, '/about');
    assert.equal(action.revision, 'revision');
    assert.throws(() => bridge.completeAction(action.id, 'wrong-browser', {}), { status: 404 });
    assert.throws(() => bridge.requestAction('undo', {}, {}), { status: 409 });
    bridge.completeAction(action.id, 'browser-one', { saved: true });
    assert.deepEqual(await result, { saved: true });
    assert.deepEqual(bridge.snapshot().actions, []);
    assert.equal(bridge.snapshot().events.filter((event) => event.type === 'artifact').length, 1);
    for (const response of [{ cancelled: true }, { resolved: true }]) {
      const review = bridge.requestAction('push_to_da', {}, { clientId: 'browser-one', page: '/about' });
      bridge.completeAction(bridge.snapshot().actions[0].id, 'browser-one', response);
      // eslint-disable-next-line no-await-in-loop
      await review;
    }
    assert.equal(bridge.snapshot().events.filter((event) => event.type === 'artifact').length, 1);
    const cancelled = bridge.requestAction('publish_page', {}, { clientId: 'browser-one' });
    bridge.completeAction(bridge.snapshot().actions[0].id, 'browser-one', null, 'Author cancelled.');
    await assert.rejects(cancelled, /Author cancelled/);
    const stopped = bridge.requestAction('publish_page', {}, { clientId: 'browser-one' });
    const rejection = assert.rejects(stopped, /author stopped/);
    bridge.cancel();
    await rejection;
    assert.deepEqual(bridge.snapshot().actions, []);
  });

  it('resumes a previous session by ID, replaying its history when the agent can load it', async () => {
    capabilities = { loadSession: true };
    const connecting = bridge.connect('opencode', { sessionId: 'ses_old-1' });
    await tick();
    await tick();
    const child = children[0];
    const load = child.requests.find((request) => request.method === 'session/load');
    assert.deepEqual(load.params, { sessionId: 'ses_old-1', cwd: '/test/project', mcpServers: [] });
    assert.equal(child.requests.some((request) => request.method === 'session/new'), false);
    child.notify({ sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: 'Make the hero ' } });
    child.notify({ sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: 'blue' } });
    child.notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done, the hero is blue.' } });
    child.notify({ sessionUpdate: 'user_message_chunk', messageId: 'u2', content: { type: 'text', text: 'Thanks' } });
    await tick();
    child.reply(load.id, {});
    const snapshot = await connecting;
    assert.equal(snapshot.state, 'ready');
    assert.equal(snapshot.sessionId, 'ses_old-1');
    assert.deepEqual(snapshot.events.filter(({ type }) => ['user', 'assistant'].includes(type))
      .map(({ type, text }) => [type, text]), [
      ['user', 'Make the hero blue'], ['assistant', 'Done, the hero is blue.'], ['user', 'Thanks'],
    ]);
    assert.match(snapshot.events.at(-1).text, /Resumed session ses_old-1/);
    // Live user chunks outside a replay are ignored; Studio records its own messages.
    child.notify({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'echo' } });
    await tick();
    assert.doesNotMatch(JSON.stringify(bridge.snapshot().events), /echo/);
    bridge.send('Now make it green');
    const prompt = child.requests.find((request) => request.method === 'session/prompt');
    assert.equal(prompt.params.sessionId, 'ses_old-1');
  });

  it('continues a session without replay when the agent only supports resume', async () => {
    capabilities = { sessionCapabilities: { resume: {} } };
    const connecting = bridge.connect('copilot', { sessionId: '4b1e2a90-aaaa' });
    await tick();
    await tick();
    const child = children[0];
    const resume = child.requests.find((request) => request.method === 'session/resume');
    assert.equal(resume.params.sessionId, '4b1e2a90-aaaa');
    child.reply(resume.id, {});
    assert.equal((await connecting).sessionId, '4b1e2a90-aaaa');
  });

  it('rejects invalid session IDs and agents that cannot resume, and reports unknown sessions', async () => {
    await assert.rejects(bridge.connect('opencode', { sessionId: 'bad id; rm -rf' }), { status: 400 });
    await assert.rejects(bridge.connect('opencode', { sessionId: '' }), { status: 400 });
    assert.equal(spawnAgent.callCount, 0);
    capabilities = {};
    await assert.rejects(bridge.connect('opencode', { sessionId: 'ses_1' }), { status: 409, message: /cannot resume sessions/ });
    assert.equal(bridge.snapshot().state, 'disconnected');
    capabilities = { loadSession: true };
    const connecting = bridge.connect('opencode', { sessionId: 'ses_missing' });
    await tick();
    await tick();
    const child = children.at(-1);
    const load = child.requests.find((request) => request.method === 'session/load');
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: load.id, error: { code: -32002, message: 'Session not found.' } })}\n`);
    await assert.rejects(connecting, { status: 502, message: /Could not resume session ses_missing: Session not found\. Check the session ID, or start fresh\./ });
    assert.equal(bridge.snapshot().state, 'disconnected');
  });

  it('streams user-visible output and keeps follow-ups in the same agent session', async () => {
    await bridge.connect('copilot');
    const child = children[0];
    bridge.send('Change the heading', 'Current page: /launch');
    assert.throws(() => bridge.send('overlap'), { status: 409 });
    child.notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Updated ' } });
    child.notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'the page.' } });
    child.notify({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private reasoning' } });
    const first = child.requests.find((request) => request.method === 'session/prompt');
    assert.equal(first.params.sessionId, 'native-session');
    assert.match(first.params.prompt[0].text, /Current page: \/launch/);
    assert.equal(bridge.snapshot().events.filter((event) => event.type === 'assistant').map((event) => event.text).join(''), 'Updated the page.');
    assert.doesNotMatch(JSON.stringify(bridge.snapshot()), /private reasoning/);
    child.reply(first.id, { stopReason: 'end_turn' });
    await tick();
    assert.equal(bridge.snapshot().turn, 1);
    bridge.send('Make it shorter');
    const prompts = child.requests.filter((request) => request.method === 'session/prompt');
    assert.equal(prompts[1].params.sessionId, first.params.sessionId);
    child.reply(prompts[1].id, { stopReason: 'end_turn' });
    await tick();
    assert.equal(bridge.snapshot().turn, 2);
    assert.equal(spawnAgent.callCount, 1);
    assert.throws(() => bridge.send(''), { status: 400 });
    assert.throws(() => bridge.send('a'.repeat(16001)), { status: 400 });
  });

  it('archives every visible event, updates keyed steps and flushes completed and disconnected chats', async () => {
    const history = {
      flush: sinon.stub().resolves(),
      start: sinon.spy(),
      record: sinon.spy(),
      current: {},
    };
    bridge.history = history;
    await bridge.connect('copilot');
    assert.equal(history.current.sessionId, 'native-session');
    bridge.send('Create my demo page');
    children[0].notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Created it.' } });
    children[0].notify({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private' } });
    bridge.tool({ toolCallId: 'one', title: 'Save', status: 'in_progress' });
    bridge.tool({ toolCallId: 'one', title: 'Save', status: 'completed' });
    const flushes = history.flush.callCount;
    bridge.finishTurn('end_turn');
    assert.equal(history.flush.callCount, flushes + 1);
    bridge.close();
    assert.equal(history.flush.callCount, flushes + 2);
    assert.ok(history.start.calledOnceWith('copilot', undefined));
    const events = history.record.args.map(([event]) => event);
    assert.ok(events.some((event) => event.type === 'user' && event.text === 'Create my demo page'));
    assert.ok(events.some((event) => event.type === 'assistant' && event.text === 'Created it.'));
    assert.ok(events.some((event) => event.type === 'tool' && event.status === 'completed'));
    assert.ok(!events.some((event) => event.text === 'private'));
  });

  it('waits for explicit one-time approvals and rejects invented or persistent options', async () => {
    await bridge.connect('copilot');
    const child = children[0];
    child.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 'tool-permission',
      method: 'session/request_permission',
      params: {
        toolCall: { kind: 'edit', title: 'Edit page', rawInput: { path: '/test/project/content/index.html' } },
        options: [
          { optionId: 'once', name: 'Approve', kind: 'allow_once' },
          { optionId: 'always', name: 'Approve all', kind: 'allow_always' },
        ],
      },
    })}\n`);
    const permission = bridge.snapshot().permissions[0];
    assert.equal(permission.options.length, 1);
    assert.match(JSON.stringify(permission.tool), /content\/index.html/);
    assert.throws(() => bridge.approve(permission.id, 'always'), { status: 400 });
    assert.equal(child.requests.some((request) => request.id === 'tool-permission'), false);
    bridge.approve(permission.id, 'once');
    assert.deepEqual(child.requests.at(-1).result, { outcome: { outcome: 'selected', optionId: 'once' } });
    assert.equal(bridge.snapshot().permissions.length, 0);
    assert.throws(() => bridge.approve(permission.id, 'once'), { status: 404 });
  });

  it('cancels outstanding work and does not let an old turn close a new connection', async () => {
    await bridge.connect('copilot');
    bridge.send('Work on this page');
    bridge.close();
    await bridge.connect('opencode');
    await tick();
    assert.equal(bridge.snapshot().state, 'ready');
    assert.equal(bridge.snapshot().agent, 'opencode');
    assert.equal(children[0].kill.calledOnce, true);
    assert.equal(children[0].requests.some((request) => request.method === 'session/cancel'), true);
    assert.equal(children[1].kill.called, false);
  });

  it('does not let a cancelled connection attempt close its replacement', async () => {
    autoInitialize = false;
    const first = assert.rejects(bridge.connect('copilot'), { status: 502 });
    bridge.close();
    autoInitialize = true;
    await bridge.connect('opencode');
    await first;
    children[0].emit('error', new Error('Late process failure'));
    assert.equal(bridge.snapshot().state, 'ready');
    assert.equal(children[1].kill.called, false);
  });

  it('reports authentication failures and unsupported client requests without executing tools', async () => {
    await bridge.connect('copilot');
    const child = children[0];
    child.stdout.write('not protocol JSON\n');
    child.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0', id: 88, method: 'terminal/create', params: { command: 'bad' },
    })}\n`);
    assert.equal(child.requests.at(-1).error.code, -32601);
    bridge.send('Check sign-in');
    const prompt = child.requests.find((request) => request.method === 'session/prompt');
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: prompt.id, error: { code: -32000, message: 'Authentication required' } })}\n`);
    await tick();
    assert.equal(bridge.snapshot().state, 'disconnected');
    assert.match(JSON.stringify(bridge.snapshot().events), /Authentication required/);
  });

  it('updates tool calls in place and summarizes files changed in the turn', async () => {
    await bridge.connect('copilot');
    const child = children[0];
    bridge.send('Rename the hero');
    assert.equal(bridge.snapshot().activity, 'thinking');
    child.notify({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hidden' } });
    child.notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'Edit hero',
      kind: 'edit',
      status: 'pending',
      locations: [{ path: '/test/project/blocks/hero/hero.css' }],
    });
    const { sequence } = bridge.snapshot();
    child.notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'completed',
      content: [{
        type: 'diff', path: '/test/project/content/index.html', oldText: 'a', newText: 'b',
      }],
    });
    child.notify({
      sessionUpdate: 'tool_call', toolCallId: 'call-2', title: 'Read file', kind: 'read', status: 'completed', locations: [{ path: '/test/project/README.md' }],
    });
    child.notify({
      sessionUpdate: 'plan',
      entries: [{ content: 'Edit hero', status: 'completed', priority: 'high' }, { content: 'Verify', status: 'bogus' }],
    });
    assert.equal(bridge.snapshot().activity, null);
    const tools = bridge.snapshot().events.filter((event) => event.type === 'tool');
    assert.equal(tools.length, 2);
    assert.deepEqual(tools[0], {
      id: 'tool:call-1',
      title: 'Edit hero',
      kind: 'edit',
      status: 'completed',
      files: ['blocks/hero/hero.css', 'content/index.html'],
      text: 'Edit hero',
      sequence: tools[0].sequence,
      type: 'tool',
    });
    assert.ok(tools[0].sequence > sequence);
    assert.deepEqual(bridge.snapshot(sequence).events.map((event) => event.id), ['tool:call-1', 'tool:call-2', 'plan:0']);
    const plan = bridge.snapshot().events.find((event) => event.type === 'plan');
    assert.deepEqual(plan.entries, [{ content: 'Edit hero', status: 'completed' }, { content: 'Verify', status: 'pending' }]);
    child.reply(child.requests.find((request) => request.method === 'session/prompt').id, { stopReason: 'end_turn' });
    await tick();
    const turn = bridge.snapshot().events.at(-1);
    assert.equal(turn.type, 'turn');
    assert.equal(turn.stopReason, 'end_turn');
    assert.deepEqual(turn.files, ['blocks/hero/hero.css', 'content/index.html']);
    assert.doesNotMatch(JSON.stringify(bridge.snapshot()), /hidden/);
  });

  it('auto-approves with one-time options only for the current conversation', async () => {
    assert.throws(() => bridge.setAutoApprove(true), { status: 409 });
    await bridge.connect('copilot');
    const child = children[0];
    assert.throws(() => bridge.setAutoApprove('yes'), { status: 400 });
    const request = (id, options, toolCallId) => child.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'session/request_permission',
      params: { toolCall: { toolCallId, kind: 'edit' }, options },
    })}\n`);
    const once = { optionId: 'once', kind: 'allow_once' };
    const always = { optionId: 'always', kind: 'allow_always' };
    const reject = { optionId: 'no', kind: 'reject_once' };
    bridge.send('Edit two files');
    request('first', [always, once, reject], 'call-1');
    assert.equal(bridge.snapshot().permissions.length, 1);
    const snapshot = bridge.setAutoApprove(true);
    assert.equal(snapshot.autoApprove, true);
    assert.equal(snapshot.permissions.length, 0);
    assert.deepEqual(child.requests.find((entry) => entry.id === 'first').result, { outcome: { outcome: 'selected', optionId: 'once' } });
    child.notify({
      sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Edit', kind: 'edit', status: 'completed',
    });
    assert.equal(bridge.snapshot().events.find((event) => event.id === 'tool:call-1').autoApproved, true);
    request('second', [always, once], 'call-2');
    assert.deepEqual(child.requests.find((entry) => entry.id === 'second').result, { outcome: { outcome: 'selected', optionId: 'once' } });
    request('reject-only', [reject], 'call-3');
    assert.equal(bridge.snapshot().permissions.length, 1);
    assert.equal(child.requests.some((entry) => entry.id === 'reject-only'), false);
    assert.equal(child.requests.some((entry) => entry.result?.outcome?.optionId === 'always'), false);
    bridge.setAutoApprove(false);
    request('third', [once], 'call-4');
    assert.equal(child.requests.some((entry) => entry.id === 'third'), false);
    bridge.setAutoApprove(true);
    bridge.close();
    await bridge.connect('opencode');
    assert.equal(bridge.snapshot().autoApprove, false);
  });

  it('offers a terminal command that resumes the same CLI session, even after disconnecting', async () => {
    assert.equal(bridge.snapshot().handoff, null);
    for (const agent of ['constructor', 'toString', '__proto__']) {
      const unknown = new StudioAgentBridge('/test/project');
      unknown.agent = agent;
      unknown.sessionId = 'native-session';
      assert.equal(unknown.handoff(), null);
    }
    await bridge.connect('copilot');
    assert.deepEqual(bridge.snapshot().handoff, {
      agent: 'copilot',
      sessionId: 'native-session',
      directory: '/test/project',
      command: 'cd /test/project && copilot --resume native-session',
    });
    bridge.close();
    assert.equal(bridge.snapshot().handoff.command, 'cd /test/project && copilot --resume native-session');
    await bridge.connect('opencode');
    assert.equal(bridge.snapshot().handoff.command, 'cd /test/project && opencode --session native-session');
    bridge.close();
    await bridge.connect('gemini');
    assert.equal(bridge.snapshot().handoff, null);
    bridge.close();

    const quoted = new StudioAgentBridge("/Users/me/My Site's", { spawnAgent, platform: 'darwin' });
    await quoted.connect('copilot');
    assert.equal(quoted.snapshot().handoff.command, "cd '/Users/me/My Site'\\''s' && copilot --resume native-session");
    quoted.sessionId = 'abc; rm -rf ~';
    assert.equal(quoted.snapshot().handoff, null);
    quoted.close();

    const windows = new StudioAgentBridge('C:\\Sites\\My Site', { spawnAgent, platform: 'win32' });
    await windows.connect('opencode');
    assert.equal(windows.snapshot().handoff.command, 'cd /d "C:\\Sites\\My Site" && opencode --session native-session');
    windows.close();
  });

  it('sends a sketch only to image-capable agents and scopes approvals to the drawn block', async () => {
    await bridge.connect('copilot');
    assert.equal(bridge.snapshot().images, false);
    assert.throws(() => bridge.send('Build it', '', { image: 'iVBORw0KGgo=' }), { status: 400 });
    bridge.close();
    capabilities = { promptCapabilities: { image: true } };
    await bridge.connect('copilot');
    const child = children[1];
    assert.equal(bridge.snapshot().images, true);
    bridge.send('Build the "promo" block from my sketch.', 'Instructions', {
      image: 'iVBORw0KGgo=',
      draft: 'promo',
      approve: { kinds: ['edit', 'read'], directory: 'blocks/promo' },
    });
    const prompt = child.requests.find((request) => request.method === 'session/prompt');
    assert.deepEqual(prompt.params.prompt[1], { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' });
    assert.equal(bridge.snapshot().draft, 'promo');
    assert.equal(bridge.snapshot().events.find((event) => event.type === 'user').image, 'iVBORw0KGgo=');
    const request = (id, toolCall) => child.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0', id, method: 'session/request_permission', params: { toolCall, options: [{ optionId: 'once', kind: 'allow_once' }] },
    })}\n`);
    request('inside', { kind: 'edit', locations: [{ path: '/test/project/blocks/promo/promo.js' }] });
    request('sample', { kind: 'edit', content: [{ type: 'diff', path: 'blocks/promo/_studio/sample.html', newText: 'x' }] });
    request('read', { kind: 'read', locations: [{ path: '/test/project/styles/styles.css' }] });
    request('outside', { kind: 'edit', locations: [{ path: '/test/project/blocks/hero/hero.css' }] });
    request('escape', { kind: 'edit', rawInput: { path: '/test/project/blocks/promo/../../scripts/aem.js' } });
    request('mixed', { kind: 'edit', locations: [{ path: 'blocks/promo/promo.css' }, { path: 'styles/styles.css' }] });
    request('unnamed', { kind: 'edit' });
    request('command', { kind: 'execute', rawInput: { command: 'npm test' } });
    const answered = (id) => child.requests.some((entry) => entry.id === id && entry.result);
    assert.deepEqual(['inside', 'sample', 'read'].map(answered), [true, true, true]);
    assert.deepEqual(['outside', 'escape', 'mixed', 'unnamed', 'command'].map(answered), [false, false, false, false, false]);
    assert.equal(bridge.snapshot().permissions.length, 5);
    for (const permission of bridge.snapshot().permissions) {
      bridge.approve(permission.id, null);
    }
    child.reply(prompt.id, { stopReason: 'end_turn' });
    await tick();
    const turn = bridge.snapshot().events.at(-1);
    assert.equal(turn.draft, 'promo');
    assert.equal(bridge.snapshot().draft, null);
    bridge.send('Plain follow-up');
    request('later', { kind: 'edit', locations: [{ path: 'blocks/promo/promo.js' }] });
    assert.equal(answered('later'), false);
  });

  it('stops a turn without disconnecting and cancels pending approvals', async () => {
    await bridge.connect('copilot');
    const child = children[0];
    assert.throws(() => bridge.cancel(), { status: 409 });
    bridge.send('Do a long task');
    child.notify({
      sessionUpdate: 'tool_call', toolCallId: 'run', title: 'Run build', kind: 'execute', status: 'in_progress',
    });
    child.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 'perm',
      method: 'session/request_permission',
      params: { toolCall: { kind: 'execute' }, options: [{ optionId: 'once', kind: 'allow_once' }] },
    })}\n`);
    assert.equal(bridge.snapshot().permissions.length, 1);
    const snapshot = bridge.cancel();
    assert.equal(snapshot.cancelling, true);
    assert.equal(snapshot.permissions.length, 0);
    bridge.cancel();
    assert.equal(child.requests.filter((request) => request.method === 'session/cancel').length, 1);
    assert.deepEqual(child.requests.find((request) => request.id === 'perm').result, { outcome: { outcome: 'cancelled' } });
    child.reply(child.requests.find((request) => request.method === 'session/prompt').id, { stopReason: 'cancelled' });
    await tick();
    const after = bridge.snapshot();
    assert.equal(after.state, 'ready');
    assert.equal(after.cancelling, false);
    assert.equal(after.events.find((event) => event.id === 'tool:run').status, 'cancelled');
    assert.equal(after.events.at(-1).stopReason, 'cancelled');
    assert.equal(child.kill.called, false);
  });
});
