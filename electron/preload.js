'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_DIALOG_KINDS = new Set(['folder', 'backup-open', 'backup-save']);

contextBridge.exposeInMainWorld('koshDesktop', Object.freeze({
  isElectron: true,
  async chooseDialog(kind) {
    if (typeof kind !== 'string' || !ALLOWED_DIALOG_KINDS.has(kind)) {
      throw new Error('Choose a backup folder, ZIP to open, or new ZIP destination.');
    }
    return ipcRenderer.invoke('kosh:dialog', kind);
  },
  async notifyQuit() {
    return ipcRenderer.invoke('kosh:quit-requested');
  },
  markLocalWrite() {
    ipcRenderer.send('kosh:local-write');
  },
  onNavigate(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('kosh:navigate', listener);
    return () => ipcRenderer.removeListener('kosh:navigate', listener);
  },
  onExternalChange(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('kosh:external-change', listener);
    return () => ipcRenderer.removeListener('kosh:external-change', listener);
  },
}));
