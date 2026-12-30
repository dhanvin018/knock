import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, Tray } from 'electron';
import { loadHookToken, newToken, PORT } from '../src/config.js';
import { createApp } from '../src/server.js';
import { openSession } from '../src/session/open.js';
import { peekBounds, POPUP_WIDTH, popupBounds, stripBounds } from './layout.js';
import { nextMode } from './stage.js';
import { readTaskbar } from './taskbar.js';

const RAISE_MS = 500;
const PEEK_MS = 3000;
const COLLAPSE_MS = 350; // matches the animation in style.css
const DOUBLE_CLICK_MS = 500;
const ICON = fileURLToPath(new URL('./icon.png', import.meta.url));
const PRELOAD = fileURLToPath(new URL('./preload.cjs', import.meta.url));

if (app.requestSingleInstanceLock()) {
  app.whenReady().then(start).catch(fail);
} else {
  app.quit();
}

async function start() {
  const uiToken = newToken();
  const knock = createApp({ hookToken: await loadHookToken(), uiToken, openSession });
  await new Promise((resolve, reject) => {
    knock.server.once('error', reject);
    knock.server.listen(PORT, '127.0.0.1', resolve);
  });

  const answerInTerminal = () => knock.pending.settleAll(null);
  const popup = createWindow({ width: POPUP_WIDTH, title: 'Knock' });
  // Tapper's two windows never show, or even contain, what Claude is asking.
  const peek = createWindow({ width: 168, title: 'Tapper', transparent: true, focusable: false });
  const strip = createWindow({ width: 216, title: 'Tapper', transparent: true, focusable: false });
  const tray = new Tray(ICON);

  let closing = false; // once true, the windows may be gone, so nothing may touch them
  let mode = 'hidden';
  let known = new Set();
  let taskbar = null;
  let contentHeight = 0;
  let fitsOnTaskbar = false;
  let lastToggle = 0;
  const timers = [];

  const runIn = (window, code) => window.webContents.executeJavaScript(code).catch(() => {});

  /** Positions every window and shows the ones this mode needs. */
  function place() {
    if (closing) return;
    const { bounds, workArea } = screen.getPrimaryDisplay(); // the one with the Widgets button
    const tapper = stripBounds({ screen: bounds, taskbar });
    fitsOnTaskbar = tapper !== null;
    popup.setBounds(popupBounds({ workArea, strip: tapper, contentHeight }));
    peek.setBounds(peekBounds({ workArea, strip: tapper }));
    if (tapper) strip.setBounds(tapper);

    // Without room on the taskbar, Tapper waits just above it instead. The room can also
    // disappear after he shrank, so bring him back to full size.
    if (mode === 'resting' && !tapper) runIn(peek, "document.documentElement.classList.remove('collapsing')");
    const shown = {
      hidden: [],
      peek: [peek],
      resting: [tapper ? strip : peek],
      open: tapper ? [popup, strip] : [popup],
    }[mode];
    for (const window of [popup, peek, strip]) {
      // showInactive, not show: taking focus would let a key you are typing press a button.
      if (!shown.includes(window)) window.hide();
      else if (!window.isVisible()) window.showInactive();
    }
  }

  function send(event) {
    if (closing) return;
    const previous = mode;
    mode = nextMode(mode, event);
    if (event === 'arrived' && mode === 'peek') startPeek();
    // The buttons may open right under the cursor that just clicked Tapper.
    if (mode === 'open' && previous !== 'open') runIn(popup, "dispatchEvent(new Event('knock-opened'))");
    place();
  }

  function startPeek() {
    timers.splice(0).forEach(clearTimeout);
    timers.push(
      setTimeout(() => {
        // Shrinking leaves him invisible, so only do it when the taskbar takes over.
        if (mode === 'peek' && fitsOnTaskbar) runIn(peek, "document.documentElement.classList.add('collapsing')");
      }, PEEK_MS),
      setTimeout(() => send('peek-over'), PEEK_MS + COLLAPSE_MS),
    );
  }

  // Reading the taskbar starts a process, so a burst of requests shares one reading.
  let reading = null;
  function refreshTaskbar() {
    reading ??= measureTaskbar().finally(() => (reading = null));
    return reading;
  }

  async function measureTaskbar() {
    const found = process.env.KNOCK_TASKBAR === 'off' ? null : await readTaskbar();
    if (closing) return;
    const toDip = (rect) => rect && screen.screenToDipRect(null, rect);
    taskbar = found && { bar: toDip(found.bar), widgets: toDip(found.widgets), buttons: found.buttons.map(toDip) };
    place();
  }

  function toggle() {
    // A double-click on Tapper means one click, not open and close again.
    if (Date.now() - lastToggle < DOUBLE_CLICK_MS) return;
    lastToggle = Date.now();
    send('toggle');
  }

  function update() {
    const ids = knock.pending.list().map((request) => request.id);
    const arrived = ids.some((id) => !known.has(id));
    known = new Set(ids);
    const count = ids.length;
    tray.setToolTip(count ? `Knock: ${count} waiting` : 'Knock: nothing waiting');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: count ? `${count} waiting` : 'Nothing waiting', enabled: false },
        { label: 'Show or hide requests', enabled: count > 0, click: toggle },
        { label: 'Answer in the terminal instead', enabled: count > 0, click: answerInTerminal },
        { type: 'separator' },
        { label: 'Quit Knock', click: () => app.quit() },
      ]),
    );
    if (count === 0) {
      send('empty');
    } else if (arrived) {
      send('arrived');
      refreshTaskbar(); // buttons move as apps open and close
    }
  }

  const collapse = () => mode === 'open' && send('toggle');
  ipcMain.on('toggle', toggle);
  ipcMain.on('collapse', collapse);
  for (const window of [popup, peek, strip]) {
    // Alt+F4 collapses the requests. It never allows, drops or quits anything.
    window.on('close', (event) => {
      event.preventDefault();
      collapse();
    });
  }
  popup.webContents.on('preferred-size-changed', (_event, size) => {
    contentHeight = size.height;
    place();
  });
  await Promise.all([
    popup.loadURL(`http://127.0.0.1:${PORT}/?popup#${uiToken}`),
    peek.loadURL(`http://127.0.0.1:${PORT}/?peek#${uiToken}`),
    strip.loadURL(`http://127.0.0.1:${PORT}/?strip#${uiToken}`),
  ]);
  await refreshTaskbar();
  screen.on('display-metrics-changed', refreshTaskbar);
  // The taskbar is always-on-top too, and covers Tapper when clicked.
  const raise = setInterval(() => strip.isVisible() && strip.moveTop(), RAISE_MS);
  knock.pending.on('change', update);
  update();

  app.on('before-quit', async (event) => {
    if (closing) return;
    closing = true;
    event.preventDefault();
    clearInterval(raise);
    timers.forEach(clearTimeout);
    knock.pending.off('change', update);
    await knock.close(); // waiting requests go back to the terminal
    app.exit(0);
  });
}

function createWindow(options) {
  const window = new BrowserWindow({
    height: 48,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    icon: ICON,
    webPreferences: {
      preload: PRELOAD,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      enablePreferredSizeMode: true,
      backgroundThrottling: false, // keep rendering while hidden, so it opens up to date
    },
    ...options,
  });
  window.setAlwaysOnTop(true, 'screen-saver');
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return window;
}

function fail(error) {
  dialog.showErrorBox(
    'Knock could not start',
    error.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Is "npm start" still running?` : String(error.stack ?? error),
  );
  app.exit(1);
}
