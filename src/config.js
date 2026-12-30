import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const PORT = Number(process.env.KNOCK_PORT ?? 4477);

export const newToken = () => randomBytes(32).toString('hex');

/** The hook token must survive restarts, because settings files refer to it. */
export async function loadHookToken(dir = join(homedir(), '.knock')) {
  const file = join(dir, 'hook-token');
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(file, newToken(), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return (await readFile(file, 'utf8')).trim();
}
