const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const store = require('./store');
const auth = require('./auth');
const launcher = require('./launcher');
const { stopLocalSkinServer } = require('./skinServer');
const { checkAndAutoUpdate } = require('./updater');
const { pingServer } = require('./serverStatus');

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 680,
    minWidth: 960,
    minHeight: 600,
    title: 'KıraçBIST Launcher',
    icon: path.join(__dirname, '../renderer/logo.png'),
    backgroundColor: '#1a1a1a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.webContents.once('did-finish-load', () => {
    checkAndAutoUpdate((payload) => sendToUI('update:status', payload));
  });

  mainWindow.on('close', () => {
    launcher.stopGame(true);
    stopLocalSkinServer();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function sendToUI(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  launcher.stopGame(true);
  stopLocalSkinServer();
});

app.on('window-all-closed', () => {
  launcher.stopGame(true);
  stopLocalSkinServer();
  app.quit();
});

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error('Geçerli bir PNG dosyası seçin.');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const validRatio = width === height || width === height * 2;
  if (width < 64 || width > 4096 || !validRatio) {
    throw new Error(`Geçersiz skin boyutu (${width}x${height}). 64x64, 128x128, 256x256, 512x512 veya 1024x1024 PNG seçin.`);
  }
  return { width, height, base64: buf.toString('base64') };
}

ipcMain.handle('app:getState', () => {
  const state = store.getState();
  return {
    ...state,
    platform: process.platform,
    version: app.getVersion()
  };
});

ipcMain.handle('server:getStatus', async () => {
  return pingServer();
});

ipcMain.handle('auth:loginMicrosoft', async () => {
  const acc = await auth.loginMicrosoft(mainWindow);
  store.upsertAccount(acc);
  return store.getState();
});

ipcMain.handle('auth:loginElyBy', async (_e, { username, password, totpToken }) => {
  const acc = await auth.loginElyBy(username, password, totpToken);
  store.upsertAccount(acc);
  return store.getState();
});

ipcMain.handle('auth:addOffline', async (_e, { username }) => {
  const acc = auth.createOfflineAccount(username);
  store.upsertAccount(acc);
  return store.getState();
});

ipcMain.handle('auth:setActive', (_e, id) => {
  store.setActiveAccount(id);
  return store.getState();
});

ipcMain.handle('auth:removeAccount', (_e, id) => {
  store.removeAccount(id);
  return store.getState();
});

ipcMain.handle('skin:pickFile', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Skin PNG Dosyası Seç (Standart veya HD)',
    filters: [{ name: 'PNG Skin Dosyası', extensions: ['png'] }],
    properties: ['openFile']
  });
  if (res.canceled || !res.filePaths.length) return null;
  const filePath = res.filePaths[0];
  const { width, height, base64 } = readPngDimensions(filePath);
  return {
    filePath,
    width,
    height,
    isHd: width > 64,
    dataUrl: `data:image/png;base64,${base64}`,
    name: path.basename(filePath, '.png')
  };
});

ipcMain.handle('skin:saveAndApply', async (_e, { sourceFilePath, name, model, applyNow }) => {
  const { width, height } = readPngDimensions(sourceFilePath);
  const isHd = width > 64;
  const entry = store.addSkinEntry({ name, model, sourceFilePath, width, height });
  let message = 'Skin kaydedildi.';

  if (applyNow) {
    const active = store.getActiveAccount();
    if (active) {
      if (active.type === 'microsoft' && !isHd) {
        const updated = await auth.uploadMicrosoftSkin(active, entry.filePath, entry.model);
        store.upsertAccount({ ...updated, skinPath: entry.filePath, skinModel: entry.model });
        message = 'Skin Microsoft hesabına yüklendi.';
      } else {
        store.setAccountLocalSkin(active.id, entry.filePath, entry.model);
        message = isHd
          ? `HD Skin (${width}x${height}) uygulandı.`
          : 'Skin profiline uygulandı.';
      }
    }
  }

  return { state: store.getState(), entry, message };
});

ipcMain.handle('skin:applySaved', async (_e, skinId) => {
  const state = store.getState();
  const skin = state.skins.find((s) => s.id === skinId);
  if (!skin) throw new Error('Skin bulunamadı.');
  const active = store.getActiveAccount();
  if (!active) throw new Error('Önce bir hesap seçin.');

  const isHd = (skin.width || 64) > 64;
  let message = 'Skin uygulandı.';
  if (active.type === 'microsoft' && !isHd) {
    const updated = await auth.uploadMicrosoftSkin(active, skin.filePath, skin.model);
    store.upsertAccount({ ...updated, skinPath: skin.filePath, skinModel: skin.model });
    message = 'Skin Microsoft hesabına yüklendi.';
  } else {
    store.setAccountLocalSkin(active.id, skin.filePath, skin.model);
    message = isHd ? `HD Skin (${skin.width}x${skin.height}) uygulandı.` : 'Skin profiline uygulandı.';
  }
  return { state: store.getState(), message };
});

ipcMain.handle('skin:delete', (_e, skinId) => {
  store.removeSkinEntry(skinId);
  return store.getState();
});

ipcMain.handle('skin:readDataUrl', (_e, filePath) => {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const b64 = fs.readFileSync(filePath).toString('base64');
  return `data:image/png;base64,${b64}`;
});

ipcMain.handle('settings:update', (_e, partial) => {
  store.updateSettings(partial);
  const state = store.getState();
  return {
    ...state,
    mods: launcher.listBundledMods(state.settings.disabledMods)
  };
});

ipcMain.handle('settings:pickDir', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Oyun Klasörü Seç',
    properties: ['openDirectory', 'createDirectory']
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('settings:pickJava', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Java 25 Çalıştırılabilir Dosyasını Seç',
    properties: ['openFile']
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('shell:openPath', (_e, targetPath) => {
  fs.mkdirSync(targetPath, { recursive: true });
  return shell.openPath(targetPath);
});

ipcMain.handle('shell:openExternal', (_e, url) => {
  if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
    return shell.openExternal(url);
  }
});

ipcMain.handle('game:launch', async () => {
  return launcher.launchGame(
    (text, percent) => sendToUI('game:progress', { text, percent }),
    (line) => sendToUI('game:log', line),
    (status) => sendToUI('game:status', status)
  );
});

ipcMain.handle('game:stop', () => {
  const stopped = launcher.stopGame();
  if (stopped) sendToUI('game:status', { state: 'idle' });
  return stopped;
});
