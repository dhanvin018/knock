import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextMode } from '../popup/stage.js';

const run = (events, mode = 'hidden') => events.reduce(nextMode, mode);

test('a request peeks, then rests on the taskbar until everything is answered', () => {
  assert.equal(run(['arrived']), 'peek');
  assert.equal(run(['arrived', 'peek-over']), 'resting');
  assert.equal(run(['arrived', 'peek-over', 'peek-over']), 'resting');
  assert.equal(run(['arrived', 'peek-over', 'empty']), 'hidden');
});

test('nothing but a click ever shows the details', () => {
  for (const mode of ['hidden', 'peek', 'resting']) {
    for (const event of ['arrived', 'peek-over', 'empty']) {
      assert.notEqual(nextMode(mode, event), 'open', `${mode} + ${event}`);
    }
  }
  assert.equal(nextMode('peek', 'toggle'), 'open');
  assert.equal(nextMode('resting', 'toggle'), 'open');
});

test('a new request knocks again while resting, but leaves open details alone', () => {
  assert.equal(nextMode('resting', 'arrived'), 'peek');
  assert.equal(nextMode('open', 'arrived'), 'open');
  assert.equal(nextMode('open', 'peek-over'), 'open');
});

test('clicking again collapses, and never hides a waiting request', () => {
  assert.equal(nextMode('open', 'toggle'), 'resting');
  assert.equal(nextMode('hidden', 'toggle'), 'hidden');
});

test('unknown events are a bug', () => assert.throws(() => nextMode('hidden', 'oops')));
