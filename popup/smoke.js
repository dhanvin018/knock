// Starts the real popup, sends it hook requests and clicks its buttons.
// Drives Electron's main process through the Node inspector, so the app needs no test hooks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import electron from 'electron';
import { loadHookToken } from '../src/config.js';

const PORT = 4591;
const screenshot = process.argv[2];
const profile = await mkdtemp(join(tmpdir(), 'knock-smoke-'));
const child = spawn(electron, ['--inspect=0', '.', `--user-data-dir=${profile}`], {
  env: { ...process.env, KNOCK_PORT: String(PORT) },
  stdio: ['ignore', 'inherit', 'pipe'],
});
const exited = new Promise((resolve) => child.once('exit', resolve));
const deadline = setTimeout(() => {
  console.error('Smoke test timed out');
  child.kill();
  process.exit(1);
}, 45_000);

let stderr = '';
child.stderr.on('data', (data) => (stderr += data));

async function until(check, what) {
  for (let i = 0; i < 100; i++) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Never happened: ${what}\n${stderr}`);
}

const hookToken = await loadHookToken();
const ask = async (tool_input) => {
  const response = await fetch(`http://127.0.0.1:${PORT}/hook`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${hookToken}` },
    body: JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', cwd: 'C:/demo', tool_input }),
  });
  return (await response.json()).hookSpecificOutput?.decision.behavior ?? null;
};

try {
  const inspectorUrl = await until(() => stderr.match(/ws:\/\/\S+/)?.[0], 'inspector started');
  const socket = new WebSocket(inspectorUrl);
  await new Promise((resolve, reject) => Object.assign(socket, { onopen: resolve, onerror: reject }));
  const replies = new Map();
  let nextId = 0;
  socket.onmessage = ({ data }) => {
    const { id, result } = JSON.parse(data);
    replies.get(id)?.(result);
  };
  const inMain = async (body) => {
    const expression = `(async () => {
      const { app, BrowserWindow } = process.getBuiltinModule('module').createRequire(process.cwd() + '/')('electron');
      const popup = BrowserWindow.getAllWindows()[0];
      ${body}
    })()`;
    const id = ++nextId;
    const result = await new Promise((resolve) => {
      replies.set(id, resolve);
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  };
  const inPage = (code) => inMain(`return popup.webContents.executeJavaScript(${JSON.stringify(code)});`);
  const click = (behavior) => inPage(`document.querySelector('button[data-behavior=${behavior}]').click()`);
  const visible = () => inMain('return popup?.isVisible();');
  const cardCount = (count) => until(async () => (await inPage('document.querySelectorAll("article").length')) === count, `${count} cards`);

  await until(() => inMain('return popup && !popup.webContents.isLoading();'), 'page loaded');
  await until(async () => (await inPage('document.querySelector("#status").textContent')) === 'Nothing waiting', 'page connected');
  assert.equal(await visible(), false, 'hidden while nothing is waiting');

  const allowed = ask({ command: 'npm install left-pad', description: 'Install a package' });
  await cardCount(1);
  await until(visible, 'popup shown');
  await click('allow'); // inside the click guard, so it must not count
  await sleep(700);
  assert.equal(await visible(), true, 'a click right after opening is ignored');
  assert.deepEqual(
    await inMain('return { focused: popup.isFocused(), onTop: popup.isAlwaysOnTop() };'),
    { focused: false, onTop: true },
  );
  const fit = await inPage('({ content: document.documentElement.scrollHeight, view: innerHeight })');
  assert.ok(fit.content <= fit.view, `short request fits without scrolling: ${JSON.stringify(fit)}`);
  if (screenshot) {
    const png = await inMain("return (await popup.webContents.capturePage()).toPNG().toString('base64');");
    await writeFile(screenshot, Buffer.from(png, 'base64'));
  }
  await click('allow');
  assert.equal(await allowed, 'allow');
  await until(async () => !(await visible()), 'popup hidden after the last answer');

  const denied = ask({ command: 'rm -rf /' });
  await until(visible, 'popup shown again');
  await cardCount(1);
  await sleep(700);
  await click('deny');
  assert.equal(await denied, 'deny');

  const dismissed = ask({ command: 'ls' });
  await until(visible, 'popup shown a third time');
  await inMain('popup.close();');
  assert.equal(await dismissed, null, 'closing the popup gives no decision');

  const quitting = ask({ command: 'ls' });
  await until(visible, 'popup shown a fourth time');
  await inMain('setTimeout(() => app.quit(), 200);');
  socket.close(); // Node waits for an attached debugger before it exits
  assert.equal(await quitting, null, 'quitting gives no decision');
  assert.equal(await exited, 0);
  console.log('Popup smoke test passed');
} finally {
  clearTimeout(deadline);
  child.kill();
  await exited;
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
