import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeArguments, cleanEnvironment, createSessionOpener, isSessionId } from '../src/session/open.js';

const ID = '40faf39e-82e0-46ac-8ee6-ce427bfd9975';
const background = { sessionId: ID, id: '40faf39e', kind: 'background', name: 'my job' };
const interactive = { sessionId: ID, pid: 42, kind: 'interactive', name: 'my chat' };

function opener({ sessions = [], focus = 'none' }) {
  const calls = [];
  const open = createSessionOpener({
    listSessions: async () => sessions,
    focusWindow: async (target) => (calls.push(['focus', target]), focus),
    openTerminal: async (args, cwd) => calls.push(['open', args, cwd]),
  });
  return { calls, open: () => open({ sessionId: ID, cwd: process.cwd() }) };
}

test('a session with a window is focused, never opened twice', async () => {
  for (const focus of ['focused', 'blocked']) {
    const { calls, open } = opener({ sessions: [interactive], focus });
    assert.equal(await open(), focus);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].pid, 42);
    assert.equal(calls[0][1].name, 'my chat');
  }
});

test('without a window, background sessions are attached and others resumed', async () => {
  for (const [sessions, args] of [
    [[background], ['attach', '40faf39e']],
    [[interactive], ['--resume', ID]],
    [[], ['--resume', ID]],
  ]) {
    const { calls, open } = opener({ sessions });
    assert.equal(await open(), 'opened');
    assert.deepEqual(calls.at(-1), ['open', args, process.cwd()]);
  }
});

test('only real session ids reach a command line', () => {
  assert.equal(isSessionId(ID), true);
  for (const bad of ['mock', '', undefined, `${ID} & calc`, `--resume`, `${ID}\n`]) {
    assert.equal(isSessionId(bad), false, String(bad));
    assert.throws(() => claudeArguments(bad));
  }
  assert.deepEqual(claudeArguments(ID, { kind: 'background', id: 'x; calc' }), ['--resume', ID]);
});

test('a new terminal does not inherit the session that started Knock', () => {
  const env = { PATH: 'x', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: ID };
  assert.deepEqual(cleanEnvironment(env), { PATH: 'x' });
  const own = { PATH: 'x', CLAUDE_CONFIG_DIR: 'y' };
  assert.deepEqual(cleanEnvironment(own), own);
});
