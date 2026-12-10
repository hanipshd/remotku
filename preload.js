// Jembatan aman antara tampilan (renderer) dan proses utama
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('remotku', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  newPassword: () => ipcRenderer.invoke('settings:new-password'),
  newId: () => ipcRenderer.invoke('settings:new-id'),

  permStatus: () => ipcRenderer.invoke('perm:status'),
  askAccessibility: () => ipcRenderer.invoke('perm:ask-accessibility'),
  openScreenPrefs: () => ipcRenderer.invoke('perm:open-screen'),

  nonce: () => ipcRenderer.invoke('auth:nonce'),
  hmac: (password, nonce) => ipcRenderer.invoke('auth:hmac', password, nonce),
  verify: (nonce, mac) => ipcRenderer.invoke('auth:verify', nonce, mac),

  hostStart: () => ipcRenderer.invoke('host:start'),
  hostStop: () => ipcRenderer.invoke('host:stop'),
  input: (e) => ipcRenderer.send('input', e),

  fileBegin: (name, size) => ipcRenderer.invoke('file:begin', name, size),
  fileChunk: (id, data) => ipcRenderer.invoke('file:chunk', id, data),
  fileEnd: (id) => ipcRenderer.invoke('file:end', id),
  fileAbort: (id) => ipcRenderer.invoke('file:abort', id),
  fileShow: (p) => ipcRenderer.invoke('file:show', p),
});
