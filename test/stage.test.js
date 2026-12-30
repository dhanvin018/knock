import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COOLDOWN_MS, mayPeek, nextMode, windowsFor } from '../popup/stage.js';

const run = (...events) => events.reduce(nextMode, 'resting');
const windows = (state) => windowsFor({ mode: 'resting', fitsOnTaskbar: true, waiting: 0, fullScreen: false, ...state });

test('a request peeks, then rests on the taskbar', () => {
  assert.equal(run('arrived'), 'peek');
  assert.equal(run('arrived', 'peek-over'), 'resting');
  assert.equal(run('arrived', 'answered'), 'resting');
});

test('nothing but a click ever shows the panel', () => {
  for (const mode of ['resting', 'peek']) {
    for (const event of ['arrived', 'peek-over', 'answered']) assert.notEqual(nextMode(mode, event), 'open');
    assert.equal(nextMode(mode, 'toggle'), 'open');
  }
});

test('the open panel only closes with a click', () => {
  for (const event of ['arrived', 'peek-over', 'answered']) assert.equal(nextMode('open', event), 'open');
  assert.equal(nextMode('open', 'toggle'), 'resting');
});

test('unknown events are a bug', () => assert.throws(() => nextMode('resting', 'oops')));

test('Tapper is always on the taskbar', () => {
  assert.deepEqual(windows({}), ['strip']);
  assert.deepEqual(windows({ waiting: 2 }), ['strip']);
  assert.deepEqual(windows({ mode: 'open' }), ['popup', 'strip']);
});

test('without room there, he only covers other windows when you are needed', () => {
  assert.deepEqual(windows({ fitsOnTaskbar: false }), []);
  assert.deepEqual(windows({ fitsOnTaskbar: false, waiting: 1 }), ['peek']);
});

test('full-screen apps are left alone, unless you opened the panel', () => {
  for (const mode of ['resting', 'peek']) assert.deepEqual(windows({ mode, waiting: 1, fullScreen: true }), []);
  assert.deepEqual(windows({ mode: 'open', fullScreen: true }), ['popup', 'strip']);
});

test('Tapper pops up at most once per cooldown', () => {
  const at = (now, fitsOnTaskbar = true) => mayPeek({ now, lastPeekAt: 1000, fitsOnTaskbar });
  assert.equal(mayPeek({ now: 0, lastPeekAt: -Infinity, fitsOnTaskbar: true }), true, 'the first request');
  assert.equal(at(1000 + COOLDOWN_MS - 1), false);
  assert.equal(at(1000 + COOLDOWN_MS), true);
  assert.equal(at(1001, false), true, 'nothing else shows that you are needed');
});
