const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kiracApi', {
  getState: () => ipcRenderer.invoke('app:getState'),
  getServerStatus: () => ipcRenderer.invoke('server:getStatus'),
  loginMicrosoft: () => ipcRenderer.invoke('auth:loginMicrosoft'),
  loginElyBy: (payload) => ipcRenderer.invoke('auth:loginElyBy', payload),
  addOffline: (payload) => ipcRenderer.invoke('auth:addOffline', payload),
  setActiveAccount: (id) => ipcRenderer.invoke('auth:setActive', id),
  removeAccount: (id) => ipcRenderer.invoke('auth:removeAccount', id),
  pickSkinFile: () => ipcRenderer.invoke('skin:pickFile'),
  saveAndApplySkin: (payload) => ipcRenderer.invoke('skin:saveAndApply', payload),
  applySavedSkin: (id) => ipcRenderer.invoke('skin:applySaved', id),
  deleteSkin: (id) => ipcRenderer.invoke('skin:delete', id),
  readSkinDataUrl: (filePath) => ipcRenderer.invoke('skin:readDataUrl', filePath),
  updateSettings: (partial) => ipcRenderer.invoke('settings:update', partial),
  pickDir: () => ipcRenderer.invoke('settings:pickDir'),
  pickJava: () => ipcRenderer.invoke('settings:pickJava'),
  openPath: (targetPath) => ipcRenderer.invoke('shell:openPath', targetPath),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  launchGame: () => ipcRenderer.invoke('game:launch'),
  stopGame: () => ipcRenderer.invoke('game:stop'),
  onProgress: (cb) => ipcRenderer.on('game:progress', (_e, data) => cb(data)),
  onLog: (cb) => ipcRenderer.on('game:log', (_e, line) => cb(line)),
  onStatus: (cb) => ipcRenderer.on('game:status', (_e, status) => cb(status)),
  onUpdateStatus: (cb) => ipcRenderer.on('update:status', (_e, data) => cb(data))
});
