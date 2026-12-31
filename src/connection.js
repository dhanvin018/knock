import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { addHooks, removeHooks } from './hook-settings.js';

/** Claude Code's settings for every project. */
export const userSettingsFile = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');

async function read(file) {
  try {
    return { existed: true, settings: JSON.parse(await readFile(file, 'utf8')) };
  } catch (error) {
    if (error.code === 'ENOENT') return { existed: false, settings: {} };
    throw new Error(`Could not read ${file}, so it was left alone`, { cause: error });
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 'on', 'off', or 'outdated': connected to a copy of Knock in another place or version. */
export async function connectionState(file = userSettingsFile()) {
  const { settings } = await read(file);
  if (same(settings.hooks, addHooks(settings).hooks)) return 'on';
  return same(settings, removeHooks(settings)) ? 'off' : 'outdated';
}

/** Keeps every other setting, and a copy of the previous file. Returns whether there was one. */
export async function setConnected(connected, file = userSettingsFile()) {
  const { existed, settings } = await read(file);
  const updated = connected ? addHooks(settings) : removeHooks(settings);
  if (same(settings, updated)) return false;
  await mkdir(dirname(file), { recursive: true });
  if (existed) await copyFile(file, `${file}.before-knock`);
  await writeFile(file, `${JSON.stringify(updated, null, 2)}\n`);
  return existed;
}
