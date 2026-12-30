// Adds the Knock hook to <folder>/.claude/settings.local.json, keeping everything else in it.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadHookToken, PORT } from '../src/config.js';

const folder = process.argv[2];
if (!folder) {
  console.error('Usage: npm run install-hook -- <project folder>');
  process.exit(1);
}

const file = join(resolve(folder), '.claude', 'settings.local.json');
let settings = {};
try {
  settings = JSON.parse(await readFile(file, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw new Error(`Could not read ${file}, so it was left alone`, { cause: error });
}

const url = `http://127.0.0.1:${PORT}/hook`;
settings.hooks ??= {};
const others = (settings.hooks.PermissionRequest ?? []).filter(
  (group) => !group.hooks?.some((hook) => hook.url === url),
);
settings.hooks.PermissionRequest = [
  ...others,
  {
    hooks: [
      {
        type: 'http',
        url,
        timeout: 600, // longer than the server's own 9-minute limit
        headers: { Authorization: `Bearer ${await loadHookToken()}` },
      },
    ],
  },
];

await mkdir(join(resolve(folder), '.claude'), { recursive: true });
await writeFile(file, `${JSON.stringify(settings, null, 2)}\n`);
console.log(`Hook added to ${file}\nIt contains a token, so keep this file out of git. Restart Claude Code in that folder.`);
