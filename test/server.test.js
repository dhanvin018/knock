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
  const list = await fetch(`${base}/api/requests`, { headers: { Authorization: `Bearer ${HOOK}` } });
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

test('questions and plans are left to the terminal', async () => {
  for (const tool of ['AskUserQuestion', 'ExitPlanMode']) {
    const response = await post('/hook', HOOK, event('', tool));
    assert.deepEqual(await response.json(), {});
  }
});

test('malformed input is rejected and never queued', async () => {
  assert.equal((await post('/hook', 'wrong', event('ls'))).status, 401);
  assert.equal((await post('/hook', HOOK, 'not json')).status, 400);
  assert.equal((await post('/hook', HOOK, 'null')).status, 400);
  assert.equal((await post('/hook', HOOK, { hook_event_name: 'Stop' })).status, 400);
  assert.equal((await decide('missing', 'maybe')).status, 400);
  assert.equal(app.pending.list().length, 0);
});

test('a foreign Host header is refused', async () => {
  const req = request(base, { headers: { Host: 'evil.example' } }).end();
  const [res] = await once(req, 'response');
  res.resume();
  assert.equal(res.statusCode, 403);
});

test('the stream sends the list now and after each change', async () => {
  const response = await fetch(`${base}/api/requests`, { headers: { Authorization: `Bearer ${UI}` } });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.deepEqual(JSON.parse((await reader.read()).value), []);
  const reply = ask('ls');
  const [item] = JSON.parse((await reader.read()).value);
  assert.equal(item.input.command, 'ls');
  await reader.cancel();
  await decide(item.id, 'allow');
  await reply;
});

test('open-session uses the stored session and needs the page token', async () => {
  const sessionId = '40faf39e-82e0-46ac-8ee6-ce427bfd9975';
  const opened = [];
  await app.close();
  await start({ openSession: async (target) => (opened.push(target), 'focused') });
  const withSession = post('/hook', HOOK, { ...event('ls'), session_id: sessionId });
  const [{ id, canOpenSession }] = await waitForCount(1);
  assert.equal(canOpenSession, true);
  assert.equal((await post(`/api/requests/${id}/open-session`, HOOK, {})).status, 401);
  const response = await post(`/api/requests/${id}/open-session`, UI, { sessionId: 'other' });
  assert.deepEqual(await response.json(), { result: 'focused' });
  assert.deepEqual(opened, [{ sessionId, cwd: 'C:/demo' }]);
  assert.equal(app.pending.list().length, 1, 'opening the session answers nothing');
  assert.equal((await post('/api/requests/gone/open-session', UI, {})).status, 409);
  await decide(id, 'deny');
  await withSession;

  const withoutSession = ask('ls');
  const [other] = await waitForCount(1);
  assert.equal(other.canOpenSession, false);
  assert.equal((await post(`/api/requests/${other.id}/open-session`, UI, {})).status, 400);
  await decide(other.id, 'deny');
  await withoutSession;
});
