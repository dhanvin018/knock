// Connects Claude Code to Knock, keeping everything else in the settings file.
//   npm run install-hook -- --all              every project (~/.claude/settings.json)
//   npm run install-hook -- <folder>           one project (.claude/settings.local.json)
//   npm run install-hook -- --all --remove     undo it (also works with a folder)
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { addHooks, removeHooks } from '../src/hook-settings.js';

const args = process.argv.slice(2);
const folder = args.find((argument) => !argument.startsWith('--'));
const all = args.includes('--all');
if (all === Boolean(folder)) {
  console.error('Usage: npm run install-hook -- --all | <project folder>   (add --remove to undo)');
  process.exit(1);
}
const file = all
  ? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'settings.json')
  : join(resolve(folder), '.claude', 'settings.local.json');

let settings = {};
let existed = true;
try {
  settings = JSON.parse(await readFile(file, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw new Error(`Could not read ${file}, so it was left alone`, { cause: error });
  existed = false;
}
const remove = args.includes('--remove');
const updated = remove ? removeHooks(settings) : addHooks(settings);
await mkdir(dirname(file), { recursive: true });
if (existed) await copyFile(file, `${file}.before-knock`);
await writeFile(file, `${JSON.stringify(updated, null, 2)}\n`);
console.log(`${remove ? 'Removed Knock from' : 'Connected Knock in'} ${file}`);
if (existed) console.log(`The previous version is in ${file}.before-knock`);
if (!remove) console.log('Sessions that are already open may need a restart.');
