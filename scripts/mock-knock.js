// Sends pretend permission requests to a running Knock and prints the answers. Nothing is executed.
//   npm run mock-knock                  one request
//   npm run mock-knock -- "git push"    one request with that command
//   npm run mock-knock -- --several     a mix of tools and risk levels
import { loadHookToken, PORT } from '../src/config.js';

const SEVERAL = [
  ['Read', { file_path: 'C:\\mock\\shop\\src\\cart.js' }],
  ['Bash', { command: 'npm test', description: 'Run the test suite' }],
  ['Edit', { file_path: 'C:\\mock\\shop\\src\\cart.js', old_string: 'total = 0', new_string: 'total = subtotal' }],
  ['WebFetch', { url: 'https://example.com/docs', prompt: 'Find the install steps' }],
  ['Bash', { command: 'rm -rf dist', description: 'Clear old build output' }],
  ['Bash', { command: 'git push --force origin main', description: 'Update the remote branch' }],
];
const argument = process.argv[2];
const requests =
  argument === '--several'
    ? SEVERAL
    : [['Bash', { command: argument ?? 'echo "Knock knock!"', description: 'A pretend request' }]];

const token = await loadHookToken();

async function knock([tool_name, tool_input]) {
  const response = await fetch(`http://127.0.0.1:${PORT}/hook`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      hook_event_name: 'PermissionRequest',
      session_id: 'mock',
      cwd: 'C:\\mock\\shop',
      tool_name,
      tool_input,
    }),
  });
  if (!response.ok) throw new Error(`Knock answered HTTP ${response.status}`);
  const { hookSpecificOutput } = await response.json();
  const answer = hookSpecificOutput?.decision.behavior ?? 'no answer, Claude Code would ask in the terminal';
  console.log(`${tool_name} ${tool_input.command ?? tool_input.file_path ?? tool_input.url}: ${answer}`);
}

console.log(`Knocking with ${requests.length} pretend request(s). Nothing will run.`);
try {
  await Promise.all(requests.map(knock));
} catch (error) {
  console.error(error.cause?.code === 'ECONNREFUSED' ? 'Knock is not running. Start it with: npm run popup' : error.message);
  process.exitCode = 1;
}
