const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

function getSmartDefaultRamGb() {
  const totalGb = os.totalmem() / (1024 ** 3);
  if (totalGb <= 6) return 2;
  if (totalGb <= 10) return 3;
  if (totalGb <= 18) return 4;
  return 6;
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'kiracbist-config.json');
}

function getSkinsDir() {
  const dir = path.join(app.getPath('userData'), 'skins');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getDefaultData() {
  return {
    accounts: [],
    activeAccountId: null,
    skins: [],
    settings: {
      ramGb: getSmartDefaultRamGb(),
      javaPath: '',
      gameDir: path.join(app.getPath('userData'), 'minecraft'),
      width: 1280,
      height: 720,
      serverAddress: '',
      keepLauncherOpen: true,
      disabledMods: []
    }
  };
}

let cache = null;

function loadStore() {
  if (cache) return cache;
  const defaults = getDefaultData();
  const cfgPath = getConfigPath();
  try {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      cache = {
        ...defaults,
        ...parsed,
        settings: { ...defaults.settings, ...(parsed.settings || {}) }
      };
    } else {
      cache = defaults;
    }
  } catch {
    cache = defaults;
  }
  return cache;
}

function saveStore() {
  if (!cache) return;
  const cfgPath = getConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify(cache, null, 2), 'utf8');
}

function getState() {
  const data = loadStore();
  return {
    accounts: data.accounts.map((a) => ({
      id: a.id,
      type: a.type,
      username: a.username,
      uuid: a.uuid,
      skinPath: a.skinPath || null,
      skinModel: a.skinModel || 'classic',
      skinUrl: a.skinUrl || null
    })),
    activeAccountId: data.activeAccountId,
    skins: data.skins,
    settings: data.settings
  };
}

function getRawAccounts() {
  return loadStore().accounts;
}

function getActiveAccount() {
  const data = loadStore();
  if (!data.activeAccountId && data.accounts.length > 0) {
    data.activeAccountId = data.accounts[0].id;
    saveStore();
  }
  return data.accounts.find((a) => a.id === data.activeAccountId) || null;
}

function upsertAccount(account) {
  const data = loadStore();
  const idx = data.accounts.findIndex(
    (a) => (a.id && a.id === account.id) || (a.type === account.type && a.uuid === account.uuid)
  );
  if (!account.id) {
    account.id = crypto.randomUUID();
  }
  if (idx >= 0) {
    data.accounts[idx] = { ...data.accounts[idx], ...account };
  } else {
    data.accounts.push(account);
  }
  data.activeAccountId = account.id;
  saveStore();
  return account;
}

function setActiveAccount(id) {
  const data = loadStore();
  if (data.accounts.some((a) => a.id === id)) {
    data.activeAccountId = id;
    saveStore();
  }
}

function removeAccount(id) {
  const data = loadStore();
  data.accounts = data.accounts.filter((a) => a.id !== id);
  if (data.activeAccountId === id) {
    data.activeAccountId = data.accounts[0]?.id || null;
  }
  saveStore();
}

function updateSettings(partial) {
  const data = loadStore();
  data.settings = { ...data.settings, ...partial };
  saveStore();
  return data.settings;
}

function addSkinEntry({ name, model, sourceFilePath, width = 64, height = 64 }) {
  const data = loadStore();
  const id = crypto.randomUUID();
  const destPath = path.join(getSkinsDir(), `${id}.png`);
  fs.copyFileSync(sourceFilePath, destPath);
  const entry = {
    id,
    name: name || path.basename(sourceFilePath, path.extname(sourceFilePath)),
    model: model === 'slim' ? 'slim' : 'classic',
    width,
    height,
    filePath: destPath,
    createdAt: Date.now()
  };
  data.skins.unshift(entry);
  saveStore();
  return entry;
}

function removeSkinEntry(id) {
  const data = loadStore();
  const existing = data.skins.find((s) => s.id === id);
  if (existing && existing.filePath && fs.existsSync(existing.filePath)) {
    try { fs.unlinkSync(existing.filePath); } catch {}
  }
  data.skins = data.skins.filter((s) => s.id !== id);
  for (const acc of data.accounts) {
    if (existing && acc.skinPath === existing.filePath) {
      acc.skinPath = null;
    }
  }
  saveStore();
}

function setAccountLocalSkin(accountId, skinPath, skinModel) {
  const data = loadStore();
  const acc = data.accounts.find((a) => a.id === accountId);
  if (!acc) return null;
  acc.skinPath = skinPath;
  acc.skinModel = skinModel === 'slim' ? 'slim' : 'classic';
  saveStore();
  return acc;
}

module.exports = {
  loadStore,
  saveStore,
  getState,
  getRawAccounts,
  getActiveAccount,
  upsertAccount,
  setActiveAccount,
  removeAccount,
  updateSettings,
  addSkinEntry,
  removeSkinEntry,
  setAccountLocalSkin,
  getSkinsDir
};
