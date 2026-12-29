const crypto = require('crypto');
const fs = require('fs');
const { BrowserWindow } = require('electron');

const MS_CLIENT_ID = '00000000402b5328';
const MS_REDIRECT_URI = 'https://login.live.com/oauth20_desktop.srf';
const MS_SCOPE = 'service::user.auth.xboxlive.com::MBI_SSL';

function offlineUuidFromName(username) {
  const md5 = crypto.createHash('md5').update(`OfflinePlayer:${username}`).digest();
  md5[6] = (md5[6] & 0x0f) | 0x30;
  md5[8] = (md5[8] & 0x3f) | 0x80;
  return md5.toString('hex');
}

function formatUuid(raw) {
  const clean = raw.replace(/-/g, '').toLowerCase();
  if (clean.length !== 32) return clean;
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20)}`;
}

async function exchangeMsCodeForMinecraft(codeOrRefresh, isRefresh = false) {
  const params = new URLSearchParams({
    client_id: MS_CLIENT_ID,
    redirect_uri: MS_REDIRECT_URI,
    scope: MS_SCOPE,
    grant_type: isRefresh ? 'refresh_token' : 'authorization_code'
  });
  if (isRefresh) {
    params.set('refresh_token', codeOrRefresh);
  } else {
    params.set('code', codeOrRefresh);
  }

  const tokenRes = await fetch('https://login.live.com/oauth20_token.srf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString()
  });
  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || 'Microsoft oturum anahtarı alınamadı.');
  }

  const xblRes = await fetch('https://user.auth.xboxlive.com/user/authenticate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      Properties: {
        AuthMethod: 'RPS',
        SiteName: 'user.auth.xboxlive.com',
        RpsTicket: tokenData.access_token
      },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT'
    })
  });
  const xblData = await xblRes.json();
  if (!xblRes.ok || !xblData.Token) {
    throw new Error('Xbox Live doğrulaması başarısız oldu.');
  }
  const userHash = xblData.DisplayClaims?.xui?.[0]?.uhs;

  const xstsRes = await fetch('https://xsts.auth.xboxlive.com/xsts/authorize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      Properties: {
        SandboxId: 'RETAIL',
        UserTokens: [xblData.Token]
      },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT'
    })
  });
  const xstsData = await xstsRes.json();
  if (!xstsRes.ok || !xstsData.Token) {
    if (xstsData.XErr === 2148916233) {
      throw new Error('Bu Microsoft hesabına bağlı bir Xbox profili bulunamadı. Önce xbox.com üzerinden profil oluşturun.');
    }
    if (xstsData.XErr === 2148916238) {
      throw new Error('Bu hesap 18 yaş altı görünüyor; bir Microsoft Aile grubuna eklenmesi gerekiyor.');
    }
    throw new Error('XSTS doğrulaması başarısız oldu.');
  }

  const mcRes = await fetch('https://api.minecraftservices.com/authentication/login_with_xbox', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      identityToken: `XBL3.0 x=${userHash};${xstsData.Token}`
    })
  });
  const mcData = await mcRes.json();
  if (!mcRes.ok || !mcData.access_token) {
    throw new Error('Oyun servisi oturumu açılamadı.');
  }

  const profRes = await fetch('https://api.minecraftservices.com/minecraft/profile', {
    headers: { Authorization: `Bearer ${mcData.access_token}` }
  });
  const profData = await profRes.json();
  if (!profRes.ok || !profData.id) {
    throw new Error('Bu Microsoft hesabında aktif bir Java Edition profili bulunamadı.');
  }

  const activeSkin = (profData.skins || []).find((s) => s.state === 'ACTIVE') || profData.skins?.[0];

  return {
    type: 'microsoft',
    username: profData.name,
    uuid: formatUuid(profData.id),
    accessToken: mcData.access_token,
    refreshToken: tokenData.refresh_token || (isRefresh ? codeOrRefresh : ''),
    expiresAt: Date.now() + (mcData.expires_in || 86400) * 1000,
    skinUrl: activeSkin?.url || null,
    skinModel: activeSkin?.variant === 'SLIM' ? 'slim' : 'classic'
  };
}

function loginMicrosoft(parentWindow) {
  return new Promise((resolve, reject) => {
    const authUrl =
      `https://login.live.com/oauth20_authorize.srf` +
      `?client_id=${MS_CLIENT_ID}` +
      `&response_type=code` +
      `&scope=${encodeURIComponent(MS_SCOPE)}` +
      `&redirect_uri=${encodeURIComponent(MS_REDIRECT_URI)}` +
      `&prompt=select_account`;

    const win = new BrowserWindow({
      width: 500,
      height: 660,
      parent: parentWindow || undefined,
      modal: Boolean(parentWindow),
      title: 'Microsoft Hesabı ile Giriş — KıraçBIST Launcher',
      autoHideMenuBar: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true
      }
    });

    let settled = false;

    const handleUrl = async (urlStr) => {
      if (settled) return;
      if (!urlStr.startsWith(MS_REDIRECT_URI)) return;
      const parsed = new URL(urlStr);
      const code = parsed.searchParams.get('code');
      const err = parsed.searchParams.get('error');
      const errDesc = parsed.searchParams.get('error_description');
      settled = true;
      win.close();
      if (err) {
        reject(new Error(errDesc || `Microsoft giriş hatası: ${err}`));
        return;
      }
      if (!code) {
        reject(new Error('Microsoft giriş kodu alınamadı.'));
        return;
      }
      try {
        const account = await exchangeMsCodeForMinecraft(code, false);
        resolve(account);
      } catch (e) {
        reject(e);
      }
    };

    win.webContents.on('will-redirect', (_e, url) => handleUrl(url));
    win.webContents.on('will-navigate', (_e, url) => handleUrl(url));
    win.webContents.on('did-navigate', (_e, url) => handleUrl(url));

    win.on('closed', () => {
      if (!settled) {
        settled = true;
        reject(new Error('Microsoft giriş penceresi kapatıldı.'));
      }
    });

    win.loadURL(authUrl);
  });
}

async function refreshMicrosoftAccount(account) {
  if (!account.refreshToken) return account;
  if (account.expiresAt && Date.now() < account.expiresAt - 5 * 60 * 1000) {
    return account;
  }
  const refreshed = await exchangeMsCodeForMinecraft(account.refreshToken, true);
  return { ...account, ...refreshed };
}

async function uploadMicrosoftSkin(account, pngPath, variant = 'classic') {
  const fresh = await refreshMicrosoftAccount(account);
  const buffer = fs.readFileSync(pngPath);
  const form = new FormData();
  form.append('variant', variant === 'slim' ? 'slim' : 'classic');
  form.append('file', new Blob([buffer], { type: 'image/png' }), 'skin.png');

  const res = await fetch('https://api.minecraftservices.com/minecraft/profile/skins', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fresh.accessToken}` },
    body: form
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Microsoft skin yüklenemedi (${res.status}): ${txt}`);
  }
  const data = await res.json();
  const activeSkin = (data.skins || []).find((s) => s.state === 'ACTIVE') || data.skins?.[0];
  return {
    ...fresh,
    skinUrl: activeSkin?.url || fresh.skinUrl,
    skinModel: variant === 'slim' ? 'slim' : 'classic'
  };
}

async function loginElyBy(usernameOrEmail, password, totpToken = '') {
  const clientToken = crypto.randomUUID().replace(/-/g, '');
  const finalPassword = totpToken ? `${password}:${totpToken}` : password;

  const res = await fetch('https://authserver.ely.by/auth/authenticate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agent: { name: 'Minecraft', version: 1 },
      username: usernameOrEmail,
      password: finalPassword,
      clientToken,
      requestUser: true
    })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.errorMessage || data.error || 'Ely.by girişi başarısız.';
    if (msg.toLowerCase().includes('two factor') || msg.toLowerCase().includes('totp')) {
      const err = new Error('Bu Ely.by hesabında 2FA (iki adımlı doğrulama) aktif. Lütfen 6 haneli kodu girin.');
      err.requireTotp = true;
      throw err;
    }
    throw new Error(`Ely.by hatası: ${msg}`);
  }

  const profile = data.selectedProfile;
  if (!profile) {
    throw new Error('Ely.by profili alınamadı.');
  }

  return {
    type: 'elyby',
    username: profile.name,
    uuid: formatUuid(profile.id),
    accessToken: data.accessToken,
    clientToken: data.clientToken || clientToken,
    skinUrl: `https://skinsystem.ely.by/skins/${encodeURIComponent(profile.name)}.png`,
    skinModel: 'classic'
  };
}

async function refreshElyByAccount(account) {
  try {
    const valRes = await fetch('https://authserver.ely.by/auth/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accessToken: account.accessToken,
        clientToken: account.clientToken
      })
    });
    if (valRes.status === 204) return account;

    const refRes = await fetch('https://authserver.ely.by/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accessToken: account.accessToken,
        clientToken: account.clientToken
      })
    });
    if (!refRes.ok) return account;
    const data = await refRes.json();
    return {
      ...account,
      accessToken: data.accessToken || account.accessToken,
      clientToken: data.clientToken || account.clientToken
    };
  } catch {
    return account;
  }
}

function createOfflineAccount(username) {
  const clean = (username || '').trim();
  if (!/^[a-zA-Z0-9_]{3,16}$/.test(clean)) {
    throw new Error('Kullanıcı adı 3-16 karakter arası olmalı (sadece harf, rakam ve _).');
  }
  return {
    type: 'offline',
    username: clean,
    uuid: formatUuid(offlineUuidFromName(clean)),
    accessToken: crypto.randomBytes(16).toString('hex'),
    skinModel: 'classic'
  };
}

module.exports = {
  loginMicrosoft,
  refreshMicrosoftAccount,
  uploadMicrosoftSkin,
  loginElyBy,
  refreshElyByAccount,
  createOfflineAccount
};
