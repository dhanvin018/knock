// Connects Claude Code to Knock, keeping everything else in the settings file.
//   npm run install-hook -- --all              every project (~/.claude/settings.json)
//   npm run install-hook -- <folder>           one project (.claude/settings.local.json)
//   npm run install-hook -- --all --remove     undo it (also works with a folder)
// The uninstaller runs this too.
import { join, resolve } from 'node:path';
import { setConnected, userSettingsFile } from '../src/connection.js';

const args = process.argv.slice(2);
const folder = args.find((argument) => !argument.startsWith('--'));
const all = args.includes('--all');
if (all === Boolean(folder)) {
  console.error('Usage: npm run install-hook -- --all | <project folder>   (add --remove to undo)');
  process.exit(1);
}
const file = all ? userSettingsFile() : join(resolve(folder), '.claude', 'settings.local.json');
const remove = args.includes('--remove');
const backedUp = await setConnected(!remove, file);
console.log(`${remove ? 'Knock is not connected in' : 'Knock is connected in'} ${file}`);
if (backedUp) console.log(`The previous version is in ${file}.before-knock`);
if (!remove) console.log('Sessions that are already open may need a restart.');
