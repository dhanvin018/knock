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
      const { app, BrowserWindow, screen } = process.getBuiltinModule('module').createRequire(process.cwd() + '/')('electron');
      const find = (view) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('?' + view));
      const popup = find('popup');
      const strip = find('strip');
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
  // Without this, Electron shows an error box and waits for someone to close it.
  await inMain("process.on('uncaughtException', (error) => process.stderr.write('UNCAUGHT ' + error.stack + '\\n'));");
  await until(async () => (await inPage('document.querySelector("#status").textContent')) === 'Nothing waiting', 'page connected');
  assert.equal(await visible(), false, 'hidden while nothing is waiting');

  // Click inside the page the moment a card appears, and again shortly after it is painted.
  await inPage(`{
    window.earlyClicks = 0;
    const clickNewest = () => {
      [...document.querySelectorAll('button[data-behavior=allow]')].at(-1)?.click();
      window.earlyClicks++;
    };
    window.earlyClicker = new MutationObserver((changes) => {
      if (!changes.some((change) => change.addedNodes.length)) return;
      clickNewest();
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(clickNewest, 200)));
    });
    earlyClicker.observe(document.querySelector('#requests'), { childList: true });
  }`);
  const earlyClicks = (count) => until(async () => (await inPage('window.earlyClicks')) === count, `${count} early clicks`);
  const guardOver = () => sleep(800);

  const allowed = ask({ command: 'npm install left-pad', description: 'Install a package' });
  await cardCount(1);
  await until(visible, 'popup shown');
  await earlyClicks(2);
  await guardOver();
  assert.equal(await visible(), true, 'clicks right after opening are ignored');
  assert.deepEqual(
    await inMain('return { focused: popup.isFocused(), onTop: popup.isAlwaysOnTop() };'),
    { focused: false, onTop: true },
  );
  const { bounds, workArea, tapper } = await inMain(`return {
    bounds: popup.getBounds(), workArea: screen.getPrimaryDisplay().workArea,
    tapper: strip.isVisible() ? { ...strip.getBounds(), focused: strip.isFocused() } : null };`);
  const bottomGap = workArea.y + workArea.height - (bounds.y + bounds.height);
  assert.ok(bottomGap >= 0 && bottomGap <= 12, `sits just above the taskbar: ${bottomGap}`);
  assert.ok(bounds.x - workArea.x < workArea.width / 4, `on the left: ${bounds.x}`);
  if (tapper) {
    assert.ok(tapper.y >= workArea.y + workArea.height, 'Tapper is on the taskbar, not over the desktop');
    assert.ok(Math.abs(tapper.x - bounds.x) <= 1, 'Tapper lines up with the popup');
    assert.equal(tapper.focused, false, 'Tapper never takes focus');
  }
  const tapperInHeader = await inPage('getComputedStyle(document.querySelector("#tapper")).display !== "none"');
  assert.equal(tapperInHeader, tapper === null, 'Tapper is in exactly one place');
  console.log(tapper ? 'Tapper is on the taskbar' : 'No room on the taskbar, Tapper is in the popup');
  const fit = await inPage('({ content: document.documentElement.scrollHeight, view: innerHeight })');
  assert.ok(fit.content <= fit.view, `short request fits without scrolling: ${JSON.stringify(fit)}`);
  if (screenshot) {
    const png = await inMain("return (await popup.webContents.capturePage()).toPNG().toString('base64');");
    await writeFile(screenshot, Buffer.from(png, 'base64'));
  }
  await click('allow');
  assert.equal(await allowed, 'allow', 'allow is delivered');
  await until(async () => !(await visible()), 'popup hidden after the last answer');

  const first = ask({ command: 'first' });
  await cardCount(1);
  await guardOver();
  const before = await inMain('return popup.getBounds();');
  const second = ask({ command: 'second' });
  await cardCount(2);
  await earlyClicks(6);
  await guardOver();
  assert.equal(await inPage('document.querySelectorAll("article").length'), 2, 'clicks as a request arrives are ignored');
  const after = await inMain('return popup.getBounds();');
  assert.ok(after.height > before.height, 'grows for a second request');
  assert.ok(Math.abs(after.y + after.height - before.y - before.height) <= 1, 'grows upward');
  await click('deny');
  assert.equal(await first, 'deny', 'first of two is denied');
  await cardCount(1);
  await guardOver();
  await click('allow');
  assert.equal(await second, 'allow', 'second of two is allowed');
  await until(async () => !(await visible()), 'popup hidden again');

  const denied = ask({ command: 'rm -rf /' });
  await until(visible, 'popup shown again');
  await cardCount(1);
  await guardOver();
  await click('deny');
  assert.equal(await denied, 'deny', 'deny is delivered');

  const dismissed = ask({ command: 'ls' });
  await until(visible, 'popup shown a third time');
  await inMain('popup.close();');
  assert.equal(await dismissed, null, 'closing the popup gives no decision');

  const quitting = ask({ command: 'ls' });
  await until(visible, 'popup shown a fourth time');
  await inMain('setTimeout(() => app.quit(), 200);');
  socket.close(); // Node waits for an attached debugger before it exits
  assert.equal(await quitting, null, 'quitting gives no decision');
  assert.equal(await exited, 0, 'quits cleanly');
  assert.ok(!stderr.includes('UNCAUGHT'), stderr);
  console.log('Popup smoke test passed');
} finally {
  clearTimeout(deadline);
  child.kill();
  await exited;
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
