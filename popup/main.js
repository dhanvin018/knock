import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, Menu, screen, Tray } from 'electron';
import { loadHookToken, newToken, PORT } from '../src/config.js';
import { createApp } from '../src/server.js';

const WIDTH = 460;
const MIN_HEIGHT = 120;
const MAX_SCREEN_SHARE = 0.75;
const TOP_GAP = 12;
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
  const popup = createPopup(answerInTerminal);
  const tray = new Tray(ICON);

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
    } else if (!popup.isVisible()) {
      place(popup, popup.getBounds().height);
      // showInactive, not show: taking focus would let a key you are typing press a button.
      popup.showInactive();
    }
  }

  await popup.loadURL(`http://127.0.0.1:${PORT}/?popup#${uiToken}`);
  knock.pending.on('change', update);
  update();

  let closing = false;
  app.on('before-quit', async (event) => {
    if (closing) return;
    closing = true;
    event.preventDefault();
    knock.pending.off('change', update);
    await knock.close(); // waiting requests go back to the terminal
    app.exit(0);
  });
}

function createPopup(onDismiss) {
  const popup = new BrowserWindow({
    width: WIDTH,
    height: MIN_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    title: 'Knock',
    icon: ICON,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      enablePreferredSizeMode: true,
      backgroundThrottling: false, // keep rendering while hidden, so it opens up to date
    },
  });
  popup.setAlwaysOnTop(true, 'screen-saver');

  popup.webContents.on('preferred-size-changed', (_event, size) => place(popup, size.height));
  popup.webContents.on('will-navigate', (event) => event.preventDefault());
  popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Alt+F4 means "not here", never "allow" and never "quit".
  popup.on('close', (event) => {
    event.preventDefault();
    onDismiss();
  });
  return popup;
}

/** Top centre of the screen the mouse is on; stays put while already open. */
function place(popup, contentHeight) {
  const anchor = popup.isVisible() ? popup.getBounds() : { ...screen.getCursorScreenPoint(), width: 1, height: 1 };
  const { workArea } = screen.getDisplayMatching(anchor);
  const height = Math.round(Math.min(Math.max(contentHeight, MIN_HEIGHT), workArea.height * MAX_SCREEN_SHARE));
  const current = popup.getBounds();
  popup.setBounds(
    popup.isVisible()
      ? { ...current, height }
      : { x: Math.round(workArea.x + (workArea.width - WIDTH) / 2), y: workArea.y + TOP_GAP, width: WIDTH, height },
  );
}

function fail(error) {
  dialog.showErrorBox(
    'Knock could not start',
    error.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Is "npm start" still running?` : String(error.stack ?? error),
  );
  app.exit(1);
}
