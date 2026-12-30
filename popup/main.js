import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, Menu, screen, Tray } from 'electron';
import { loadHookToken, newToken, PORT } from '../src/config.js';
import { createApp } from '../src/server.js';
import { POPUP_WIDTH, popupBounds, stripBounds } from './layout.js';
import { readTaskbar } from './taskbar.js';

const RAISE_MS = 500;
const ICON = fileURLToPath(new URL('./icon.png', import.meta.url));

if (app.requestSingleInstanceLock()) {
  app.whenReady().then(start).catch(fail);
} else {
  app.quit();
}

async function start() {
  const uiToken = newToken();
  const knock = createApp({ hookToken: await loadHookToken(), uiToken });
  await new Promise((resolve, reject) => {
    knock.server.once('error', reject);
    knock.server.listen(PORT, '127.0.0.1', resolve);
  });

  const answerInTerminal = () => knock.pending.settleAll(null);
  const popup = createWindow({ width: POPUP_WIDTH, title: 'Knock' });
  const strip = createWindow({ width: 216, title: 'Tapper', transparent: true, focusable: false });
  // Alt+F4 means "not here", never "allow" and never "quit".
  for (const window of [popup, strip]) {
    window.on('close', (event) => {
      event.preventDefault();
      answerInTerminal();
    });
  }
  const tray = new Tray(ICON);

  let closing = false; // once true, the windows may be gone, so nothing may touch them
  let taskbar = null;
  let contentHeight = 0;

  function place() {
    if (closing) return;
    const { bounds, workArea } = screen.getPrimaryDisplay(); // the one with the Widgets button
    const tapper = stripBounds({ screen: bounds, taskbar });
    popup.setBounds(popupBounds({ workArea, strip: tapper, contentHeight }));
    // Tapper stands on the taskbar if there is room, otherwise in the popup's header.
    popup.webContents
      .executeJavaScript(`document.documentElement.classList.toggle('tapper-outside', ${tapper !== null})`)
      .catch(() => {});
    if (tapper) strip.setBounds(tapper);
    if (tapper && popup.isVisible()) strip.showInactive();
    else strip.hide();
  }

  async function refreshTaskbar() {
    const found = await readTaskbar();
    if (closing) return;
    const toDip = (rect) => rect && screen.screenToDipRect(null, rect);
    taskbar = found && { bar: toDip(found.bar), widgets: toDip(found.widgets), buttons: found.buttons.map(toDip) };
    place();
  }

  function update() {
    const count = knock.pending.list().length;
    tray.setToolTip(count ? `Knock: ${count} waiting` : 'Knock: nothing waiting');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: count ? `${count} waiting` : 'Nothing waiting', enabled: false },
        { label: 'Answer in the terminal instead', enabled: count > 0, click: answerInTerminal },
        { type: 'separator' },
        { label: 'Quit Knock', click: () => app.quit() },
      ]),
    );
    if (count === 0) {
      popup.hide();
      strip.hide();
    } else if (!popup.isVisible()) {
      // showInactive, not show: taking focus would let a key you are typing press a button.
      popup.showInactive();
      place();
      refreshTaskbar(); // buttons move as apps open and close
    }
  }

  popup.webContents.on('preferred-size-changed', (_event, size) => {
    contentHeight = size.height;
    place();
  });
  await Promise.all([
    popup.loadURL(`http://127.0.0.1:${PORT}/?popup#${uiToken}`),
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
