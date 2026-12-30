// The only thing the pages can ask of the desktop app: open or collapse the requests.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('knockDesktop', {
  toggle: () => ipcRenderer.send('toggle'),
  collapse: () => ipcRenderer.send('collapse'),
});
