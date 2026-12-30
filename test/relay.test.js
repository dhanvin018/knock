import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const RELAY = fileURLToPath(new URL('../hook/relay.js', import.meta.url));

async function relay(reply, ...args) {
  return relayFrom('cli', reply, ...args);
}

async function relayFrom(entrypoint, reply, ...args) {
  const server = createServer(async (req, res) => {
    const event = await text(req);
    reply?.(res, req.url, event);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  if (!reply) await new Promise((resolve) => server.close(resolve));
  const child = spawn(process.execPath, [RELAY, ...args], { env: { ...process.env, KNOCK_PORT: String(port), CLAUDE_CODE_ENTRYPOINT: entrypoint } });
  child.stdin.end('{"hook_event_name":"Stop"}');
  const [stdout, stderr, [code]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'exit')]);
  server.close();
  return { stdout, stderr, code };
}

test('is silent and harmless when Knock is not running', async () => {
  assert.deepEqual(await relay(null), { stdout: '', stderr: '', code: 0 });
});

test('passes the event on and prints a real answer only', async () => {
  const seen = [];
  const answer = (body, status = 200) => (res, url, event) => {
    seen.push(url, event);
    res.writeHead(status).end(body);
  };
  assert.equal((await relay(answer('{"a":1}'))).stdout, '{"a":1}');
  assert.deepEqual(seen, ['/hook', '{"hook_event_name":"Stop"}']);
  assert.equal((await relay(answer('{}'))).stdout, '');
  assert.deepEqual(await relay(answer('{"error":"x"}', 500)), { stdout: '', stderr: '', code: 0 });
});

test('a message for an idle session wakes it; being let go does not', async () => {
  const woken = await relay((res) => res.end('{"message":"go on"}'), '--wait');
  assert.deepEqual(woken, { stdout: '', stderr: 'go on', code: 2 });
  const released = await relay((res) => res.writeHead(204).end(), '--wait');
  assert.deepEqual(released, { stdout: '', stderr: '', code: 0 });
});

test('stays out of scripted runs, which would wait for it before they exit', async () => {
  let asked = false;
  const answer = () => (asked = true);
  for (const args of [[], ['--wait']]) {
    assert.deepEqual(await relayFrom('sdk-cli', answer, ...args), { stdout: '', stderr: '', code: 0 });
  }
  assert.equal(asked, false);
});
