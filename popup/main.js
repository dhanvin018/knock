import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, Tray } from 'electron';
import { loadHookToken, newToken, PORT } from '../src/config.js';
import { createApp } from '../src/server.js';
import { listSessions, openSession } from '../src/session/open.js';
import { PEEK, peekBounds, POPUP_WIDTH, popupBounds, stripBounds } from './layout.js';
import { mayPeek, nextMode, windowsFor } from './stage.js';
import { watchTaskbar } from './taskbar.js';

const RAISE_MS = 500;
const PEEK_MS = 3000;
const COLLAPSE_MS = 350; // matches the animation in style.css
const DOUBLE_CLICK_MS = 500;
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LOGIN_ITEM = { path: process.execPath, args: [`"${ROOT.replace(/[\\/]$/, '')}"`] };
const ICON = fileURLToPath(new URL('./icon.png', import.meta.url));
const PRELOAD = fileURLToPath(new URL('./preload.cjs', import.meta.url));

if (app.requestSingleInstanceLock()) {
  app.whenReady().then(start).catch(fail);
} else {
  app.quit();
}

async function start() {
  const uiToken = newToken();
  const knock = createApp({ hookToken: await loadHookToken(), uiToken, openSession, listSessions });
  await new Promise((resolve, reject) => {
    knock.server.once('error', reject);
    knock.server.listen(PORT, '127.0.0.1', resolve);
  });

  const answerInTerminal = () => knock.pending.settleAll(null);
  const popup = createWindow({ width: POPUP_WIDTH, title: 'Knock' });
  // Tapper's two windows never show, or even contain, what Claude is asking.
  const peek = createWindow({ ...PEEK, title: 'Tapper', transparent: true, focusable: false });
  const strip = createWindow({ width: 216, title: 'Tapper', transparent: true, focusable: false });
  const tray = new Tray(ICON);

  let closing = false; // once true, the windows may be gone, so nothing may touch them
  let mode = 'resting';
  let known = new Set();
  let taskbar = null;
  let fullScreen = false;
  let contentHeight = 0;
  let fitsOnTaskbar = false;
  let lastToggle = 0;
  let lastPeekAt = -Infinity;
  let traySummary = '';
  const timers = [];
  const windows = { popup, peek, strip };

  const runIn = (window, code) => window.webContents.executeJavaScript(code).catch(() => {});
  const setCollapsing = (on) => runIn(peek, `document.documentElement.classList.toggle('collapsing', ${on})`);

  /** Positions every window and shows the ones this mode needs. */
  function place() {
    if (closing) return;
    const { bounds, workArea } = screen.getPrimaryDisplay(); // the one with the Widgets button
    const tapper = stripBounds({ screen: bounds, taskbar });
    fitsOnTaskbar = tapper !== null;
    popup.setBounds(popupBounds({ workArea, strip: tapper, contentHeight }));
    peek.setBounds(peekBounds({ workArea, strip: tapper }));
    if (tapper) strip.setBounds(tapper);

    const shown = windowsFor({ mode, fitsOnTaskbar, waiting: known.size, fullScreen });
    // The room on the taskbar can disappear after he shrank, so bring him back to full size.
    if (mode === 'resting' && shown.includes('peek')) setCollapsing(false);
    for (const [name, window] of Object.entries(windows)) {
      if (!shown.includes(name)) window.hide();
      else if (window.isVisible()) continue;
      // Only the panel takes focus, and only a click opens it. If Tapper did, a key you are
      // typing could end up in the wrong place.
      else if (window === popup) window.show();
      else window.showInactive();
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
    if (!fullScreen) lastPeekAt = Date.now(); // behind a full-screen app nobody saw him
    timers.splice(0).forEach(clearTimeout);
    timers.push(
      // Shrinking leaves him invisible, so only do it when the taskbar takes over.
      setTimeout(() => mode === 'peek' && fitsOnTaskbar && setCollapsing(true), PEEK_MS),
      setTimeout(() => send('peek-over'), PEEK_MS + COLLAPSE_MS),
    );
  }

  function toggle() {
    // A double-click on Tapper means one click, not open and close again.
    if (Date.now() - lastToggle < DOUBLE_CLICK_MS) return;
    lastToggle = Date.now();
    send('toggle');
  }

  function updateTray() {
    const count = known.size;
    const running = knock.sessions.list().length;
    const summary = `${count}/${running}`;
    if (summary === traySummary) return; // replacing the menu would close it while you read it
    traySummary = summary;
    tray.setToolTip(`Knock: ${count} waiting, ${running} running`);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `${count} waiting, ${running} running`, enabled: false },
        { label: 'Show or hide sessions', click: toggle },
        { label: 'Answer everything in the terminal', enabled: count > 0, click: answerInTerminal },
        { type: 'separator' },
        {
          label: 'Start with Windows',
          type: 'checkbox',
          checked: app.getLoginItemSettings(LOGIN_ITEM).openAtLogin,
          click: ({ checked }) => app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: checked }),
        },
        { label: 'Quit Knock', click: () => app.quit() },
      ]),
    );
  }

  function update() {
    const ids = knock.pending.list().map((request) => request.id);
    const arrived = ids.some((id) => !known.has(id));
    known = new Set(ids);
    updateTray();
    if (arrived && mayPeek({ now: Date.now(), lastPeekAt, fitsOnTaskbar })) send('arrived');
    else if (ids.length === 0) send('answered');
    else place();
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
  const toDip = (rect) => rect && screen.screenToDipRect(null, rect);
  const stopWatching = watchTaskbar((desktop) => {
    fullScreen = desktop.fullScreen;
    taskbar = desktop.taskbar && {
      bar: toDip(desktop.taskbar.bar),
      widgets: toDip(desktop.taskbar.widgets),
      buttons: desktop.taskbar.buttons.map(toDip),
    };
    place();
  });
  screen.on('display-metrics-changed', place);
  // The taskbar is always-on-top too, and covers Tapper when clicked.
  const raise = setInterval(() => strip.isVisible() && strip.moveTop(), RAISE_MS);
  knock.pending.on('change', update);
  knock.sessions.on('change', updateTray);
  update();

  app.on('before-quit', async (event) => {
    if (closing) return;
    closing = true;
    event.preventDefault();
    clearInterval(raise);
    stopWatching();
    timers.forEach(clearTimeout);
    knock.pending.off('change', update);
    knock.sessions.off('change', updateTray);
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
