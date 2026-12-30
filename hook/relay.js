// Claude Code runs this for every hook. It passes the event to Knock and prints the reply.
// It must never get in the way: if Knock isn't running, it says nothing and exits with 0.
//
//   node relay.js          one event, one reply
//   node relay.js --wait   stays behind an idle session until Knock has a message for it
import { request } from 'node:http';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadHookToken, PORT } from '../src/config.js';

const RETRY_MS = 5000;
const GIVE_UP_MS = 10 * 60 * 1000; // so nothing lingers after Knock is closed for good
const WAKE = 2; // the exit code that makes Claude Code hand stderr to an idle session

// Scripted runs (claude -p, the Agent SDK) have nobody to ask, and they only exit once their
// background hooks have ended, so a waiter would keep them running.
if (process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith('sdk')) process.exit();

const waiting = process.argv.includes('--wait');
const event = await text(process.stdin);
const token = await loadHookToken();

/** node:http, not fetch, which gives up after 5 minutes. */
function post(path) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: PORT, path, method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    req.once('error', reject);
    req.once('response', (res) => text(res).then((body) => resolve({ status: res.statusCode, body }), reject));
    req.end(event);
  });
}

if (!waiting) {
  const reply = await post('/hook').catch(() => null);
  if (reply?.status === 200 && reply.body !== '{}') process.stdout.write(reply.body);
} else {
  let lastContact = Date.now();
  while (Date.now() - lastContact < GIVE_UP_MS) {
    const reply = await post('/wait').catch(() => null);
    if (reply?.status === 200) {
      process.stderr.write(JSON.parse(reply.body).message);
      process.exitCode = WAKE;
      break;
    }
    if (reply?.status === 204) break; // the session moved on, or a newer waiter took over
    if (reply) lastContact = Date.now();
    await sleep(RETRY_MS); // Knock is restarting, or not running yet
  }
}
