import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { connectionState, setConnected } from '../src/connection.js';

let dir;
let file;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'knock-'));
  file = join(dir, 'claude', 'settings.json');
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const load = async (path = file) => JSON.parse(await readFile(path, 'utf8'));

test('connects without an existing file, and disconnects again', async () => {
  assert.equal(await connectionState(file), 'off');
  assert.equal(await setConnected(true, file), false, 'there was nothing to back up');
  assert.equal(await connectionState(file), 'on');
  await setConnected(false, file);
  assert.equal(await connectionState(file), 'off');
  assert.deepEqual(await load(), {});
});

test('keeps other settings and the previous file', async () => {
  await setConnected(true, file);
  await writeFile(file, '{"theme":"dark"}');
  assert.equal(await setConnected(true, file), true);
  assert.equal((await load()).theme, 'dark');
  assert.deepEqual(await load(`${file}.before-knock`), { theme: 'dark' });
  assert.equal(await setConnected(true, file), false, 'nothing to change, so the copy is kept');
  assert.deepEqual(await load(`${file}.before-knock`), { theme: 'dark' });
});

test('notices hooks that point to another copy of Knock', async () => {
  await setConnected(true, file);
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll(/"[^"]*relay\.js"/g, '"/old/hook/relay.js"'));
  assert.equal(await connectionState(file), 'outdated');
  await setConnected(true, file);
  assert.equal(await connectionState(file), 'on');
});

test('leaves a file alone that it cannot read', async () => {
  await setConnected(true, file);
  await writeFile(file, '{ broken');
  await assert.rejects(setConnected(true, file), /left alone/);
  assert.equal(await readFile(file, 'utf8'), '{ broken');
});
