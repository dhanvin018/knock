import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Sessions } from '../src/sessions.js';

let sessions;
beforeEach(() => (sessions = new Sessions()));

const fire = (hook_event_name, extra = {}) => sessions.handle({ hook_event_name, session_id: 'a', cwd: '/work/shop', ...extra });
const tool = (id, command) => ({ tool_use_id: id, tool_name: 'Bash', tool_input: { command } });
const only = () => sessions.list()[0];
const listed = (extra = {}) => ({ sessionId: 'a', pid: 1, name: 'Fix the cart', cwd: '/work/shop', status: 'busy', startedAt: 1, ...extra });
const context = (output) => output.hookSpecificOutput?.additionalContext ?? '';

test('titles come from the list, and only running sessions are kept', () => {
  sessions.applyList([listed(), { sessionId: 'b', name: 'Parked', status: 'idle' }]);
  assert.deepEqual(sessions.list().map((s) => [s.title, s.status]), [['Fix the cart', 'working']]);
  sessions.applyList([], Date.now() + 1);
  assert.equal(sessions.list().length, 0);
});

test('an event newer than the list wins', () => {
  const requested = Date.now() - 1000;
  fire('Stop');
  sessions.applyList([listed({ status: 'busy' })], requested);
  assert.equal(only().status, 'idle');
  sessions.applyList([], requested);
  assert.equal(sessions.list().length, 1, 'started after the list was requested');
});

test('shows the command that is running now', () => {
  fire('UserPromptSubmit');
  assert.equal(only().activity, null);
  fire('PreToolUse', tool('1', 'npm test'));
  fire('PreToolUse', tool('2', 'npm run lint'));
  assert.equal(only().activity.preview, 'npm run lint');
  fire('PostToolUse', tool('2'));
  assert.equal(only().activity.preview, 'npm test');
  fire('PostToolUseFailure', tool('1'));
  assert.equal(only().activity, null);
  assert.equal(only().status, 'working');
  fire('Stop', { last_assistant_message: 'Which one?' });
  assert.deepEqual([only().status, only().lastMessage], ['idle', 'Which one?']);
});

test('steering arrives with the next tool result, once', () => {
  fire('UserPromptSubmit');
  sessions.send('a', 'use tabs', 'steer');
  assert.deepEqual(fire('PreToolUse', tool('1', 'ls')), {});
  assert.match(context(fire('PostToolUse', tool('1'))), /user.*\nuse tabs$/);
  assert.deepEqual(fire('PostToolUse', tool('2')), {});
  assert.equal(only().messages.length, 0);
});

test('a message never goes to a subagent, whose commands are not shown either', () => {
  fire('UserPromptSubmit');
  sessions.send('a', 'use tabs', 'steer');
  fire('PreToolUse', { ...tool('9', 'ls'), agent_id: 'sub' });
  assert.equal(only().activity, null);
  assert.deepEqual(fire('PostToolUse', { ...tool('9'), agent_id: 'sub' }), {});
  assert.equal(only().messages.length, 1);
});

test('queued prompts go out one per turn, in order', () => {
  const got = [];
  const finishTurn = () => {
    fire('Stop');
    sessions.wait('a', '/work/shop', (message) => got.push(message));
  };
  fire('UserPromptSubmit');
  sessions.send('a', 'first', 'queue');
  sessions.send('a', 'second', 'queue');
  assert.deepEqual(fire('PostToolUse', tool('1')), {}, 'a queued prompt does not interrupt');
  finishTurn();
  assert.equal(got.length, 1);
  assert.match(got[0], /first$/);
  assert.equal(only().status, 'working');
  finishTurn();
  assert.match(got[1], /second$/);
});

test('steering that found no tool call becomes the next prompt', () => {
  const got = [];
  fire('UserPromptSubmit');
  sessions.send('a', 'later', 'queue');
  sessions.send('a', 'sooner', 'steer');
  fire('Stop');
  sessions.wait('a', '', (message) => got.push(message));
  assert.match(got[0], /sooner$/);
});

test('an idle session is woken at once, or keeps the message until it can be', () => {
  const got = [];
  fire('Interrupt');
  assert.equal(only().reachable, false);
  sessions.send('a', 'go on', 'steer');
  assert.equal(only().messages.length, 1);
  sessions.wait('a', '', (message) => got.push(message));
  assert.match(got[0], /go on$/);
});

test('a waiter is let go when the user prompts, a newer one comes, or the session ends', () => {
  const got = [];
  for (const name of ['one', 'two', 'three']) sessions.wait('a', '', (message) => got.push([name, message]));
  assert.deepEqual(got, [['one', null], ['two', null]]);
  fire('UserPromptSubmit');
  assert.deepEqual(got.at(-1), ['three', null]);
  sessions.wait('a', '', (message) => got.push(['four', message]));
  fire('SessionEnd');
  assert.deepEqual(got.at(-1), ['four', null]);
  assert.equal(sessions.list().length, 0);
});

test('messages can be cancelled, and need a connected session', () => {
  sessions.applyList([listed()]);
  assert.equal(sessions.send('a', 'x', 'queue'), false, 'no hook has reported yet');
  fire('UserPromptSubmit');
  sessions.send('a', 'x', 'queue');
  assert.equal(sessions.cancel('a', only().messages[0].id), true);
  assert.equal(sessions.cancel('a', 'gone'), false);
  assert.equal(only().messages.length, 0);
});

test('a report that arrives after its result does not bring the command back', () => {
  fire('PostToolUse', tool('1'));
  fire('Stop');
  fire('PreToolUse', tool('1', 'ls'));
  assert.deepEqual([only().status, only().activity], ['idle', null]);
});

test('a denied command is no longer shown as running', () => {
  fire('PreToolUse', tool('1', 'rm x'));
  sessions.denied('a', { tool: 'Bash', input: { command: 'rm x' } });
  assert.equal(only().activity, null);
});

test('a waiter that appears mid-turn does not deliver until the turn ends', () => {
  const got = [];
  fire('UserPromptSubmit');
  sessions.send('a', 'next', 'queue');
  sessions.wait('a', '', (message) => got.push(message));
  assert.equal(got.length, 0);
  fire('Stop');
  assert.match(got[0], /next$/);
});

test('steering is not lost when the end of a turn was only seen in the list', () => {
  fire('UserPromptSubmit');
  sessions.send('a', 'x', 'steer');
  sessions.applyList([listed({ status: 'idle' })], Date.now() + 1);
  assert.equal(only().messages[0].mode, 'queue');
});
