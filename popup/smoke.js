// Starts the real popup, sends it hook requests and clicks its buttons.
// It moves your mouse for a moment, so leave it alone while this runs. Windows only.
// Drives Electron's main process through the Node inspector, so the app needs no test hooks.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import electron from 'electron';
import { loadHookToken } from '../src/config.js';
import { COOLDOWN_MS } from './stage.js';

const PORT = 4591;
// --no-taskbar tests Tapper waiting above the taskbar, as he does when it is full.
const noTaskbar = process.argv.includes('--no-taskbar');
const screenshot = process.argv.slice(2).find((argument) => !argument.startsWith('--'));
const profile = await mkdtemp(join(tmpdir(), 'knock-smoke-'));
const system = [process.env.SystemRoot + '\\System32', process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0'].join(';');
const withoutPath = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'path'));
const child = spawn(electron, ['--inspect=0', '.', `--user-data-dir=${profile}`], {
  // Without claude on the PATH, your own sessions stay out of the test.
  env: { ...withoutPath, PATH: system, KNOCK_PORT: String(PORT), ...(noTaskbar && { KNOCK_TASKBAR: 'off' }) },
  stdio: ['ignore', 'inherit', 'pipe'],
});
const exited = new Promise((resolve) => child.once('exit', resolve));
const deadline = setTimeout(() => {
  console.error('Smoke test timed out');
  child.kill();
  process.exit(1);
}, 90_000);

let stderr = '';
let lastClick = 'none';
child.stderr.on('data', (data) => (stderr += data));

async function until(check, what) {
  for (let i = 0; i < 100; i++) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Never happened: ${what}\nLast real click: ${lastClick}\n${stderr}`);
}

const hookToken = await loadHookToken();
const post = async (path, event) => {
  const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${hookToken}` },
    body: JSON.stringify({ cwd: 'C:/demo', ...event }),
  });
  return response.json();
};
const sendHook = async (tool_input) =>
  (await post('/hook', { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input })).hookSpecificOutput?.decision.behavior ?? null;

const ask = (tool_input) => {
  const reply = sendHook(tool_input);
  reply.catch(() => {}); // if a check fails first, report that and not the dropped request
  return reply;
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
      const peek = find('peek');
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
  const screenState = () => inMain('return { popup: popup.isVisible(), peek: peek.isVisible(), strip: strip.isVisible() };');
  const tapperText = () => inMain(`return (await Promise.all([peek, strip].map((w) =>
    w.webContents.executeJavaScript('document.documentElement.outerHTML + document.title')))).join();`);
  // The real mouse, because Windows treats clicks on unfocusable windows differently from
  // clicks made inside the page.
  const realClick = async (window, selector, across = 0.5) => {
    const point = await inMain(`
      const target = ${window};
      const box = await target.webContents.executeJavaScript(\`(() => {
        const { x, y, width, height } = document.querySelector("${selector}").getBoundingClientRect();
        return { x: x + width * ${across}, y: y + height / 2 };
      })()\`);
      const { x, y } = target.getBounds();
      return screen.dipToScreenPoint({ x: Math.round(x + box.x), y: Math.round(y + box.y) });`);
    const script = fileURLToPath(new URL('./smoke-click.ps1', import.meta.url));
    const { stdout } = await promisify(execFile)('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, String(point.x), String(point.y),
    ]);
    lastClick = `${stdout.trim()}; popup is process ${child.pid}`;
  };
  // 0.03 is the empty space beside him: clicks there must not fall through to other apps.
  const clickTapper = (across) => realClick('(strip.isVisible() ? strip : peek)', 'header', across);
  const open = async (across) => {
    await inMain(`for (const w of [peek, strip]) await w.webContents.executeJavaScript(
      'window.seen ??= (() => { const seen = []; for (const type of ["mousedown", "mouseup"]) addEventListener(type, () => seen.push(type), true); return seen; })(); seen.length = 0');`);
    await clickTapper(across);
    const received = await inMain(`return (await Promise.all([peek, strip].map((w) => w.webContents.executeJavaScript('\`\${seen.join()} (page is \${document.visibilityState})\`')))).join(' / ');`);
    await until(visible, `details opened; peek / strip received: ${received}; now ${JSON.stringify(await screenState())}`);
  };
  const hide = async () => {
    assert.equal(await visible(), true, 'the panel stays open after an answer');
    await inMain('popup.close();');
    await until(async () => !(await visible()), 'panel hidden');
  };
  const cardCount = (count) => until(async () => (await inPage('document.querySelectorAll("article").length')) === count, `${count} cards`);

  await until(() => inMain('return popup && !popup.webContents.isLoading();'), 'page loaded');
  // Without this, Electron shows an error box and waits for someone to close it.
  await inMain("process.on('uncaughtException', (error) => process.stderr.write('UNCAUGHT ' + error.stack + '\\n'));");
  await until(async () => (await inPage('document.querySelector("#status").textContent')) === '0 sessions', 'page connected');
  assert.equal(await visible(), false, 'hidden while nothing is waiting');

  // Click inside the page the moment a card appears, and again shortly after it is painted.
  await inPage(`{
    window.earlyClicks = 0;
    const clickNewest = () => {
      [...document.querySelectorAll('button[data-behavior=allow]')].at(0)?.click();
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
  await until(async () => (await screenState()).peek, 'Tapper popped up');
  const poppedUpAt = Date.now();
  assert.equal(await visible(), false, 'details stay hidden when a request arrives');
  await until(async () => (await inMain("return peek.webContents.executeJavaScript('document.title')")).includes('1'), 'Tapper knows');
  assert.doesNotMatch(await tapperText(), /left-pad|Install a package|C:\/demo/, 'Tapper gives nothing away');
  if (screenshot) {
    const png = await inMain("return (await peek.webContents.capturePage()).toPNG().toString('base64');");
    await writeFile(screenshot.replace('.png', '-peek.png'), Buffer.from(png, 'base64'));
  }
  const size = await inMain('return peek.getBounds();');
  assert.ok(size.width <= 102 && size.height <= 80, `Tapper stays small: ${JSON.stringify(size)}`);
  await sleep(4000);
  const rested = await screenState();
  assert.equal(rested.popup, false, 'details stay hidden while Tapper waits');
  assert.equal(rested.strip !== rested.peek, true, 'Tapper waits in exactly one place');
  if (noTaskbar) assert.equal(rested.peek, true, 'above the taskbar');
  const seen = await inMain(`return (strip.isVisible() ? strip : peek).webContents.executeJavaScript(
    '(() => { const shown = [...document.querySelectorAll("header svg")].filter((svg) => svg.getBoundingClientRect().width);' +
    'return { id: shown.map((svg) => svg.id).join(), opacity: getComputedStyle(shown[0]).opacity, width: shown[0].getBoundingClientRect().width }; })()');`);
  assert.ok(seen.opacity === '1' && seen.width > 40, `something can be seen while it waits: ${JSON.stringify(seen)}`);
  assert.equal(seen.id, rested.strip ? 'tapper' : 'shout', 'Tapper on the taskbar, the words above it');
  await open();
  await earlyClicks(2);
  await guardOver();
  assert.equal(await visible(), true, 'clicks right after a request arrives are ignored');
  assert.deepEqual(
    await inMain('return { focused: popup.isFocused(), onTop: popup.isAlwaysOnTop() };'),
    { focused: true, onTop: true }, // so you can type, but no button is focused
  );
  assert.equal(await inPage('document.activeElement === document.body'), true, 'no key can press a button');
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
  console.log(tapper ? 'Tapper is on the taskbar' : 'No room on the taskbar, Tapper waits above it');
  const fit = await inPage('({ content: document.documentElement.scrollHeight, view: innerHeight })');
  assert.ok(fit.content <= fit.view, `short request fits without scrolling: ${JSON.stringify(fit)}`);
  if (screenshot) {
    const png = await inMain("return (await popup.webContents.capturePage()).toPNG().toString('base64');");
    await writeFile(screenshot, Buffer.from(png, 'base64'));
  }
  await realClick('popup', 'button[data-behavior=allow]');
  assert.equal(await allowed, 'allow', 'allow is delivered');
  await hide();

  const first = ask({ command: 'first' });
  await cardCount(1);
  await inPage(`addEventListener('knock-opened', () => setTimeout(() => {
    document.querySelector('button[data-behavior=allow]').click();
    window.clickedOnOpen = true;
  }, 100), { once: true })`);
  // On the taskbar, a second request within 30 seconds only makes him slap his tail.
  assert.deepEqual(await screenState(), { popup: false, peek: !tapper, strip: Boolean(tapper) });
  await open(0.03);
  await until(() => inPage('window.clickedOnOpen'), 'clicked as the details opened');
  await guardOver();
  assert.equal(await inPage('document.querySelectorAll("article").length'), 1, 'a click right after opening is ignored');
  const before = await inMain('return popup.getBounds();');
  const second = ask({ command: 'second' });
  await cardCount(2);
  await earlyClicks(6);
  await guardOver();
  assert.equal(await inPage('document.querySelectorAll("article").length'), 2, 'clicks as a request arrives are ignored');
  const after = await inMain('return popup.getBounds();');
  // Hidden pages run timers late, so a planted click could still land after its check is over.
  await inPage('earlyClicker.disconnect()');
  assert.ok(after.height > before.height, 'grows for a second request');
  assert.ok(Math.abs(after.y + after.height - before.y - before.height) <= 1, 'grows upward');
  await click('allow'); // the newest is on top
  assert.equal(await second, 'allow', 'second of two is allowed');
  await cardCount(1);
  await guardOver();
  await click('deny');
  assert.equal(await first, 'deny', 'first of two is denied');
  await hide();

  const denied = ask({ command: 'rm -rf /' });
  await cardCount(1);
  await open();
  await guardOver();
  await click('deny');
  assert.equal(await denied, 'deny', 'deny is delivered');
  await hide();

  const long = ask({ command: `echo ${'a'.repeat(150)} && rm -rf /` });
  await cardCount(1);
  await open();
  await guardOver();
  await realClick('popup', 'button[data-behavior=allow]');
  await until(() => inPage('!document.querySelector("dl").hidden'), 'Review shows the whole command');
  assert.match(await inPage('document.querySelector("dl").innerText'), /rm -rf \//);
  await click('allow'); // a double-click on Review must not allow
  await guardOver();
  assert.equal(await inPage('document.querySelectorAll("article").length'), 1, 'reviewing is not allowing');
  await click('allow');
  assert.equal(await long, 'allow', 'can be allowed once reviewed');
  await hide();

  // A session: its command, a question, steering, and a prompt once it is idle.
  const session = { session_id: 'demo-session' };
  const tool = { ...session, tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm run secret-build' } };
  await post('/hook', { ...session, hook_event_name: 'UserPromptSubmit' });
  await post('/hook', { ...tool, hook_event_name: 'PreToolUse' });
  const panel = (selector) => inPage(`document.querySelector('section ${selector}')?.textContent`);
  await until(async () => (await panel('.activity')) === 'npm run secret-build', 'the running command is shown');
  assert.equal(await panel('.state'), 'Working');
  assert.doesNotMatch(await tapperText(), /secret-build/, 'but Tapper does not show it');
  const question = post('/hook', {
    ...session, hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 't2',
    tool_input: { questions: [{ question: 'Which colour?', options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cool' }] }] },
  });
  await cardCount(1);
  await open();
  await guardOver();
  if (screenshot) {
    const png = await inMain("return (await popup.webContents.capturePage()).toPNG().toString('base64');");
    await writeFile(screenshot.replace('.png', '-session.png'), Buffer.from(png, 'base64'));
  }
  const type = async (selector, text) => {
    await realClick('popup', selector);
    await until(() => inPage(`document.activeElement === document.querySelector("${selector}")`), `${selector} takes focus`);
    // Goes in as key presses, so this also proves that Enter sends.
    await inMain(`for (const keyCode of ${JSON.stringify([...text])}) popup.webContents.sendInputEvent({ type: 'char', keyCode });
      for (const type of ['keyDown', 'char', 'keyUp']) popup.webContents.sendInputEvent({ type, keyCode: 'Enter' });`);
  };
  await type('article input[type=text]', 'Purple');
  assert.deepEqual((await question).hookSpecificOutput.updatedInput.answers, { 'Which colour?': 'Purple' });
  await cardCount(0);
  await type('section textarea', 'use tabs');
  await until(async () => (await panel('.messages'))?.includes('use tabs'), 'the message is listed until Claude gets it');
  assert.equal(await inPage('document.querySelector("section textarea").value'), '', 'the box is cleared');
  const steered = await post('/hook', { ...tool, hook_event_name: 'PostToolUse' });
  assert.match(steered.hookSpecificOutput.additionalContext, /use tabs$/);
  await post('/hook', { ...session, hook_event_name: 'Stop', last_assistant_message: 'All done. Anything else?' });
  const wake = post('/wait', session);
  await until(async () => (await panel('.last')) === 'All done. Anything else?', "Claude's last message is shown");
  await type('section textarea', 'ship it');
  assert.match((await wake).message, /ship it$/);
  await post('/hook', { ...session, hook_event_name: 'SessionEnd' });
  await until(() => inPage('!document.querySelector("section")'), 'ended sessions disappear');
  await hide();

  if (tapper) await sleep(Math.max(0, poppedUpAt + COOLDOWN_MS + 500 - Date.now()));
  const waiting = ask({ command: 'ls' });
  await cardCount(1);
  await until(async () => (await screenState()).peek, 'Tapper pops up again after the cooldown');
  await guardOver();
  await open();
  if ((await screenState()).strip) {
    await clickTapper();
    await until(async () => !(await visible()), 'clicking Tapper again collapses the details');
    await guardOver();
    await open();
  }
  await inMain('popup.close();');
  await until(async () => !(await visible()), 'closing collapses the details');
  await sleep(4000);
  const kept = await screenState();
  assert.ok(kept.strip || kept.peek, `Tapper stays while a request is waiting: ${JSON.stringify(kept)}, clicks since opening: ${await inMain("return peek.webContents.executeJavaScript('seen.join()');")}`);
  assert.equal(await inPage('document.querySelectorAll("article").length'), 1, 'closing answers nothing');

  const many = Array.from({ length: 12 }, (_, i) => ask({ command: `npm run step-${i}`, description: `Step ${i}` }));
  await cardCount(13);
  await open();
  await guardOver();
  const list = await inPage(`(() => {
    scrollTo(0, 1e6);
    return { content: document.documentElement.scrollHeight, view: innerHeight, scrolled: scrollY,
      headerTop: document.querySelector('header').getBoundingClientRect().top,
      cardHeight: document.querySelector('article').offsetHeight };
  })()`);
  const screenHeight = await inMain('return screen.getPrimaryDisplay().workArea.height;');
  assert.ok(list.view <= screenHeight * 0.6 + 4, `a long list stays compact: ${JSON.stringify(list)}`);
  const label = await inMain(`return strip.isVisible() && strip.webContents.executeJavaScript(
    '({ text: document.body.innerText.trim(), waiting: document.documentElement.classList.contains("waiting") })');`);
  if (tapper) assert.deepEqual(label, { text: '', waiting: true }, 'Tapper is only a picture, marked while you are needed');
  assert.ok(list.scrolled > 0 && list.content > list.view, 'and scrolls');
  assert.equal(list.headerTop, 0, 'under a fixed header');
  assert.ok(list.cardHeight <= 95, `with compact cards: ${list.cardHeight}`);

  // A language Windows has no dictionary for, which Electron would download from Google.
  const dictionary = await inMain(`
    const { defaultSession } = process.getBuiltinModule('module').createRequire(process.cwd() + '/')('electron').session;
    return new Promise((resolve) => {
      for (const result of ['success', 'failure']) {
        defaultSession.once('spellcheck-dictionary-download-' + result, () => resolve(result));
      }
      setTimeout(() => resolve('no attempt'), 10000);
      defaultSession.setSpellCheckerLanguages(['cy']);
    });`);
  assert.notEqual(dictionary, 'success', 'Knock contacts no other computer');

  await inMain('setTimeout(() => app.quit(), 200);');
  socket.close(); // Node waits for an attached debugger before it exits
  assert.deepEqual(new Set(await Promise.all(many)), new Set([null]));
  assert.equal(await waiting, null, 'quitting gives no decision');
  assert.equal(await exited, 0, 'quits cleanly');
  assert.ok(!stderr.includes('UNCAUGHT'), stderr);
  console.log('Popup smoke test passed');
} finally {
  clearTimeout(deadline);
  child.kill();
  await exited;
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
