import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../src/server.js';

const HOOK = 'hook-secret';
const UI = 'ui-secret';
let app;
let base;

async function start(options = {}) {
  app = createApp({ hookToken: HOOK, uiToken: UI, ...options });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  base = `http://127.0.0.1:${app.server.address().port}`;
}
beforeEach(() => start());
afterEach(() => app.close());

const post = (path, token, body, options = {}) =>
  fetch(base + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...options,
  });
const event = (command, tool = 'Bash') => ({
  hook_event_name: 'PermissionRequest', session_id: 's1', cwd: 'C:/demo', tool_name: tool, tool_input: { command },
});
const ask = (command, options) => post('/hook', HOOK, event(command), options);
const decide = (id, behavior, token = UI) => post(`/api/requests/${id}/decision`, token, { behavior });

async function waitForCount(count) {
  while (app.pending.list().length !== count) await once(app.pending, 'change', { signal: AbortSignal.timeout(2000) });
  return app.pending.list();
}

test('allow and deny reach Claude Code in the documented shape', async () => {
  for (const behavior of ['allow', 'deny']) {
    const reply = ask('ls');
    const [{ id }] = await waitForCount(1);
    assert.equal((await decide(id, behavior)).status, 200);
    const { hookSpecificOutput } = await (await reply).json();
    assert.equal(hookSpecificOutput.hookEventName, 'PermissionRequest');
    assert.equal(hookSpecificOutput.decision.behavior, behavior);
  }
});

test('concurrent requests each get their own answer', async () => {
  const first = ask('first');
  await waitForCount(1);
  const second = ask('second');
  const list = await waitForCount(2);
  const idOf = (command) => list.find((item) => item.input.command === command).id;
  await decide(idOf('second'), 'deny');
  await decide(idOf('first'), 'allow');
  assert.equal((await (await first).json()).hookSpecificOutput.decision.behavior, 'allow');
  assert.equal((await (await second).json()).hookSpecificOutput.decision.behavior, 'deny');
});

test('a second answer to the same request is rejected', async () => {
  const reply = ask('ls');
  const [{ id }] = await waitForCount(1);
  await decide(id, 'deny');
  assert.equal((await decide(id, 'allow')).status, 409);
  assert.equal((await (await reply).json()).hookSpecificOutput.decision.behavior, 'deny');
});

test('the hook token cannot approve or list requests', async () => {
  const reply = ask('ls');
  const [{ id }] = await waitForCount(1);
  assert.equal((await decide(id, 'allow', HOOK)).status, 401);
  const list = await fetch(`${base}/api/state`, { headers: { Authorization: `Bearer ${HOOK}` } });
  assert.equal(list.status, 401);
  assert.equal(app.pending.list().length, 1);
  await decide(id, 'deny');
  await reply;
});

test('timeout and shutdown give no decision', async () => {
  await app.close();
  await start({ timeoutMs: 20 });
  assert.deepEqual(await (await ask('slow')).json(), {});

  await app.close();
  await start();
  const reply = ask('stopping');
  await waitForCount(1);
  await app.close();
  assert.deepEqual(await (await reply).json(), {});
  await start();
});

test('a request is dropped when Claude Code hangs up', async () => {
  const abort = new AbortController();
  const reply = ask('ls', { signal: abort.signal });
  await waitForCount(1);
  abort.abort();
  await assert.rejects(reply);
  await waitForCount(0);
});

test('permission to ask a question or show a plan is left to the terminal', async () => {
  for (const tool of ['AskUserQuestion', 'ExitPlanMode']) {
    const response = await post('/hook', HOOK, event('', tool));
    assert.deepEqual(await response.json(), {});
  }
});

test('a request can be handed back to the terminal', async () => {
  const reply = ask('ls');
  const [{ id }] = await waitForCount(1);
  assert.equal((await decide(id, 'maybe')).status, 400);
  assert.equal((await decide(id, 'terminal')).status, 200);
  assert.deepEqual(await (await reply).json(), {});
});

test('a question is answered with typed text', async () => {
  const input = { questions: [{ question: 'Which colour?', options: [{ label: 'Red' }] }] };
  const reply = post('/hook', HOOK, { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'AskUserQuestion', tool_input: input });
  const [{ id, kind }] = await waitForCount(1);
  assert.equal(kind, 'question');
  const answer = (answers) => post(`/api/requests/${id}/decision`, UI, { behavior: 'answer', answers });
  assert.equal((await decide(id, 'allow')).status, 400);
  for (const bad of [undefined, {}, { 'Which colour?': ' ' }, { 'Which colour?': 'Red', extra: 'x' }]) {
    assert.equal((await answer(bad)).status, 400);
  }
  assert.equal((await answer({ 'Which colour?': 'Purple' })).status, 200);
  assert.deepEqual((await (await reply).json()).hookSpecificOutput, {
    hookEventName: 'PreToolUse',
    permissionDecision: 'allow',
    updatedInput: { ...input, answers: { 'Which colour?': 'Purple' } },
  });
});

test('malformed input is rejected and never queued', async () => {
  assert.equal((await post('/hook', 'wrong', event('ls'))).status, 401);
  assert.equal((await post('/hook', HOOK, 'not json')).status, 400);
  assert.equal((await post('/hook', HOOK, 'null')).status, 400);
  assert.equal((await post('/hook', HOOK, {})).status, 400);
  assert.equal((await decide('missing', 'allow')).status, 409);
  assert.equal(app.pending.list().length, 0);
});

test('a foreign Host header is refused', async () => {
  const req = request(base, { headers: { Host: 'evil.example' } }).end();
  const [res] = await once(req, 'response');
  res.resume();
  assert.equal(res.statusCode, 403);
});

test('the stream sends everything now and after changes', async () => {
  const response = await fetch(`${base}/api/state`, { headers: { Authorization: `Bearer ${UI}` } });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.deepEqual(JSON.parse((await reader.read()).value), { requests: [], sessions: [] });
  const reply = ask('ls');
  const { requests, sessions } = JSON.parse((await reader.read()).value);
  assert.equal(requests[0].input.command, 'ls');
  assert.equal(sessions[0].id, 's1');
  await reader.cancel();
  await decide(requests[0].id, 'allow');
  await reply;
});

test('messages need the page token, and reach a waiting session', async () => {
  const waiter = post('/wait', HOOK, { session_id: 's1', cwd: 'C:/demo' });
  while (!app.sessions.list()[0]?.reachable) await once(app.sessions, 'change', { signal: AbortSignal.timeout(2000) });
  const send = (body, token = UI) => post('/api/sessions/s1/messages', token, body);
  assert.equal((await send({ text: 'hi', mode: 'queue' }, HOOK)).status, 401);
  assert.equal((await send({ text: '  ', mode: 'queue' })).status, 400);
  assert.equal((await send({ text: 'x'.repeat(8001), mode: 'queue' })).status, 413);
  assert.equal((await send({ text: 'hi', mode: 'shout' })).status, 400);
  assert.equal((await post('/api/sessions/other/messages', UI, { text: 'hi', mode: 'queue' })).status, 409);
  assert.equal((await send({ text: ' hi ', mode: 'queue' })).status, 200);
  assert.match((await (await waiter).json()).message, /from the user.*:\nhi$/);
});

test('opening a session needs the page token and a known session', async () => {
  const sessionId = '40faf39e-82e0-46ac-8ee6-ce427bfd9975';
  const opened = [];
  await app.close();
  await start({ openSession: async (target) => (opened.push(target), 'focused') });
  await post('/hook', HOOK, { hook_event_name: 'UserPromptSubmit', session_id: sessionId, cwd: 'C:/demo' });
  await post('/hook', HOOK, { hook_event_name: 'UserPromptSubmit', session_id: 'mock', cwd: 'C:/demo' });
  const open = (id, token = UI) => post(`/api/sessions/${id}/open`, token, {});
  assert.equal((await open(sessionId, HOOK)).status, 401);
  assert.equal((await open('gone')).status, 409);
  assert.equal((await open('mock')).status, 400);
  assert.deepEqual(await (await open(sessionId)).json(), { result: 'focused' });
  assert.deepEqual(opened, [{ sessionId, cwd: 'C:/demo' }]);
});

test('a request answered in the terminal disappears', async () => {
  const hook = (hook_event_name, extra) => post('/hook', HOOK, { hook_event_name, session_id: 's1', ...extra });
  const request = (command) => hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command } });
  const result = (command, extra) => hook('PostToolUse', { tool_name: 'Bash', tool_input: { command }, ...extra });
  const commands = () => app.pending.list().map((item) => item.input.command);

  const first = request('one');
  await waitForCount(1);
  const second = request('two');
  await waitForCount(2);
  await result('something else');
  await result('one', { session_id: 'another' });
  assert.equal(commands().length, 2, 'unrelated results change nothing');
  await result('one');
  assert.deepEqual(commands(), ['two']);
  assert.deepEqual(await (await first).json(), {}, 'and gives no decision');
  await hook('Stop', { agent_id: 'sub' });
  assert.deepEqual(commands(), ['two'], 'a subagent finishing is not the end of the turn');
  await hook('Interrupt');
  assert.deepEqual(commands(), []);
  assert.deepEqual(await (await second).json(), {});
});
