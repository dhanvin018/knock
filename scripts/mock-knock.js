// Sends a pretend permission request to a running Knock and prints the answer. Nothing is executed.
import { loadHookToken, PORT } from '../src/config.js';

const command = process.argv[2] ?? 'echo "Knock knock!"';
console.log(`Knocking with: ${command}`);
try {
  const response = await fetch(`http://127.0.0.1:${PORT}/hook`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await loadHookToken()}` },
    body: JSON.stringify({
      hook_event_name: 'PermissionRequest',
      session_id: 'mock',
      cwd: process.cwd(),
      tool_name: 'Bash',
      tool_input: { command, description: 'A pretend request. Nothing will run.' },
    }),
  });
  if (!response.ok) throw new Error(`Knock answered HTTP ${response.status}`);
  const { hookSpecificOutput } = await response.json();
  console.log(`Answer: ${hookSpecificOutput?.decision.behavior ?? 'none, Claude Code would ask in the terminal'}`);
} catch (error) {
  console.error(error.cause?.code === 'ECONNREFUSED' ? 'Knock is not running. Start it with: npm run popup' : error.message);
  process.exitCode = 1;
}
