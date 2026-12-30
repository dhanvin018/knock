import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addHooks, removeHooks } from '../src/hook-settings.js';

const own = {
  theme: 'dark',
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check' }] }] },
};

test("adding keeps the user's settings, and removing restores them exactly", () => {
  const added = addHooks(own);
  assert.equal(added.theme, 'dark');
  assert.deepEqual(added.hooks.Stop[0], own.hooks.Stop[0]);
  assert.deepEqual(removeHooks(added), own);
  assert.deepEqual(removeHooks(addHooks({ theme: 'dark' })), { theme: 'dark' });
});

test('adding twice changes nothing', () => assert.deepEqual(addHooks(addHooks(own)), addHooks(own)));

test('replaces the http hook of earlier versions', () => {
  const old = { hooks: { PermissionRequest: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:4477/hook' }] }] } };
  assert.equal(addHooks(old).hooks.PermissionRequest.length, 1);
  assert.deepEqual(removeHooks(old), {});
});

test('questions are held, and other tools are only reported', () => {
  const [question, others] = addHooks({}).hooks.PreToolUse;
  assert.equal(question.matcher, 'AskUserQuestion');
  assert.ok(!question.hooks[0].async);
  assert.equal(others.hooks[0].async, true);
  const matches = (name) => new RegExp(others.matcher).test(name);
  assert.deepEqual(['Bash', 'mcp__a__b', 'AskUserQuestion'].map(matches), [true, true, false]);
});
