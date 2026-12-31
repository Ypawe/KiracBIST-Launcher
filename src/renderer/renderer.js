let appState = null;
let pickedSkin = null;
let skinFlipBack = false;
let gameRunning = false;
let serverPollTimer = null;

const MAP_URL = 'https://KiracBIST.exaroton.me';

const $ = (id) => document.getElementById(id);

/* Generate subtle 64x64 Minecraft-block-scale textures (2px texels at 128px tile size) */
function buildBlockTexture(baseRgb, variance, seamAlpha, seed) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(64, 64);
  const d = img.data;
  let s = seed >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  for (let y = 0; y < 64; y++) {
    const isBrickRow = y % 16 === 0;
    const brickOffset = (Math.floor(y / 16) % 2) * 16;
    for (let x = 0; x < 64; x++) {
      const isBrickCol = (x + brickOffset) % 32 === 0;
      const n = (rand() - 0.5) * variance * 2;
      const grain = ((x ^ y) & 3) === 0 ? -3 : 0;
      let delta = n + grain;
      if (isBrickRow || isBrickCol) delta -= seamAlpha;
      const idx = (y * 64 + x) * 4;
      d[idx] = Math.max(0, Math.min(255, Math.round(baseRgb[0] + delta)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(baseRgb[1] + delta)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(baseRgb[2] + delta)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return `url(${c.toDataURL('image/png')})`;
}

function initTextures() {
  const root = document.documentElement.style;
  root.setProperty('--tex-deepslate', buildBlockTexture([28, 25, 30], 5, 7, 1337));
  root.setProperty('--tex-crimson', buildBlockTexture([74, 22, 40], 9, 10, 2003));
}

function showToast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.style.borderColor = isError ? '#b83232' : '#5ec240';
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

function accountTypeLabel(type) {
  if (type === 'microsoft') return 'Microsoft';
  if (type === 'elyby') return 'Ely.by';
  return 'Yerel';
}

function drawDefaultHead(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#c6906b';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const s = canvas.width / 8;
  ctx.fillStyle = '#3b2416';
  ctx.fillRect(0, 0, 8 * s, 2 * s);
  ctx.fillRect(0, 2 * s, 1 * s, 1 * s);
  ctx.fillRect(7 * s, 2 * s, 1 * s, 1 * s);
  ctx.fillStyle = '#fff';
  ctx.fillRect(1 * s, 4 * s, 2 * s, 1 * s);
  ctx.fillRect(5 * s, 4 * s, 2 * s, 1 * s);
  ctx.fillStyle = '#3b5998';
  ctx.fillRect(2 * s, 4 * s, 1 * s, 1 * s);
  ctx.fillRect(5 * s, 4 * s, 1 * s, 1 * s);
  ctx.fillStyle = '#9b6446';
  ctx.fillRect(3 * s, 5 * s, 2 * s, 1 * s);
  ctx.fillStyle = '#5c3322';
  ctx.fillRect(2 * s, 6 * s, 4 * s, 1 * s);
}

/* HD-aware skin head renderer (64x64, 128x128, 256x256, 512x512, 1024x1024+) */
function renderHeadFromSrc(canvas, src) {
  if (!src) {
    drawDefaultHead(canvas);
    return;
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const u = img.width / 64;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = u > 2;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 8 * u, 8 * u, 8 * u, 8 * u, 0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 40 * u, 8 * u, 8 * u, 8 * u, 0, 0, canvas.width, canvas.height);
  };
  img.onerror = () => drawDefaultHead(canvas);
  img.src = src;
}

/* HD-aware full-body skin renderer */
function renderFullBodySkin(canvas, src, slim = false, back = false, onDims = null) {
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!src) {
    ctx.fillStyle = '#7d747e';
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Skin Önizlemesi', canvas.width / 2, canvas.height / 2);
    return;
  }

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (onDims) onDims(img.width, img.height);
    const u = img.width / 64;
    const isModern = img.height >= img.width;
    ctx.imageSmoothingEnabled = u > 2;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const scale = 7;
    const cx = canvas.width / 2;
    const topY = 26;
    const armW = slim ? 3 : 4;

    const part = (sx, sy, sw, sh, dx, dy, dw, dh) => {
      ctx.drawImage(img, sx * u, sy * u, sw * u, sh * u, dx, dy, dw, dh);
    };

    if (!back) {
      part(8, 8, 8, 8, cx - 4 * scale, topY, 8 * scale, 8 * scale);
      part(40, 8, 8, 8, cx - 4 * scale, topY, 8 * scale, 8 * scale);

      part(20, 20, 8, 12, cx - 4 * scale, topY + 8 * scale, 8 * scale, 12 * scale);
      if (isModern) part(20, 36, 8, 12, cx - 4 * scale, topY + 8 * scale, 8 * scale, 12 * scale);

      part(44, 20, armW, 12, cx - (4 + armW) * scale, topY + 8 * scale, armW * scale, 12 * scale);
      if (isModern) part(44, 36, armW, 12, cx - (4 + armW) * scale, topY + 8 * scale, armW * scale, 12 * scale);

      if (isModern) {
        part(36, 52, armW, 12, cx + 4 * scale, topY + 8 * scale, armW * scale, 12 * scale);
        part(52, 52, armW, 12, cx + 4 * scale, topY + 8 * scale, armW * scale, 12 * scale);
      } else {
        part(44, 20, armW, 12, cx + 4 * scale, topY + 8 * scale, armW * scale, 12 * scale);
      }

      part(4, 20, 4, 12, cx - 4 * scale, topY + 20 * scale, 4 * scale, 12 * scale);
      if (isModern) {
        part(4, 36, 4, 12, cx - 4 * scale, topY + 20 * scale, 4 * scale, 12 * scale);
        part(20, 52, 4, 12, cx, topY + 20 * scale, 4 * scale, 12 * scale);
        part(4, 52, 4, 12, cx, topY + 20 * scale, 4 * scale, 12 * scale);
      } else {
        part(4, 20, 4, 12, cx, topY + 20 * scale, 4 * scale, 12 * scale);
      }
    } else {
      part(24, 8, 8, 8, cx - 4 * scale, topY, 8 * scale, 8 * scale);
      part(56, 8, 8, 8, cx - 4 * scale, topY, 8 * scale, 8 * scale);

      part(32, 20, 8, 12, cx - 4 * scale, topY + 8 * scale, 8 * scale, 12 * scale);
      if (isModern) part(32, 36, 8, 12, cx - 4 * scale, topY + 8 * scale, 8 * scale, 12 * scale);

      const backArmX = slim ? 51 : 52;
      part(backArmX, 20, armW, 12, cx + 4 * scale, topY + 8 * scale, armW * scale, 12 * scale);
      if (isModern) {
        part(slim ? 43 : 44, 52, armW, 12, cx - (4 + armW) * scale, topY + 8 * scale, armW * scale, 12 * scale);
        part(28, 52, 4, 12, cx - 4 * scale, topY + 20 * scale, 4 * scale, 12 * scale);
      } else {
        part(backArmX, 20, armW, 12, cx - (4 + armW) * scale, topY + 8 * scale, armW * scale, 12 * scale);
        part(12, 20, 4, 12, cx - 4 * scale, topY + 20 * scale, 4 * scale, 12 * scale);
      }
      part(12, 20, 4, 12, cx, topY + 20 * scale, 4 * scale, 12 * scale);
    }
  };
  img.src = src;
}

function getActiveAccount() {
  if (!appState) return null;
  return appState.accounts.find((a) => a.id === appState.activeAccountId) || appState.accounts[0] || null;
}

async function resolveAccountSkinSrc(acc) {
  if (!acc) return null;
  if (acc.skinPath) {
    const dataUrl = await window.kiracApi.readSkinDataUrl(acc.skinPath);
    if (dataUrl) return dataUrl;
  }
  if (acc.skinUrl) return acc.skinUrl;
  return null;
}

async function renderUI() {
  if (!appState) return;
  const active = getActiveAccount();

  if (active) {
    $('sidebarUsername').textContent = active.username;
    $('sidebarAccountType').textContent = accountTypeLabel(active.type);
    const src = await resolveAccountSkinSrc(active);
    renderHeadFromSrc($('sidebarAvatar'), src);
  } else {
    $('sidebarUsername').textContent = 'Hesap Ekle';
    $('sidebarAccountType').textContent = 'Microsoft / Ely.by / Yerel';
    drawDefaultHead($('sidebarAvatar'));
  }

  const updateResBadge = (w, h) => {
    $('skinResBadge').textContent = w > 64 ? `HD ${w}×${h}` : `${w}×${h}`;
  };

  if (pickedSkin) {
    renderFullBodySkin(
      $('skinPreviewCanvas'),
      pickedSkin.dataUrl,
      $('skinModelSelect').value === 'slim',
      skinFlipBack,
      updateResBadge
    );
  } else if (active) {
    const src = await resolveAccountSkinSrc(active);
    renderFullBodySkin($('skinPreviewCanvas'), src, active.skinModel === 'slim', skinFlipBack, updateResBadge);
  } else {
    renderFullBodySkin($('skinPreviewCanvas'), null);
    $('skinResBadge').textContent = '64×64';
  }

  const grid = $('savedSkinsGrid');
  grid.innerHTML = '';
  if (!appState.skins.length) {
    grid.innerHTML = '<div class="muted">Kayıtlı skin yok.</div>';
  } else {
    for (const skin of appState.skins) {
      const card = document.createElement('div');
      card.className = 'skin-card';

      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 64;
      const dUrl = await window.kiracApi.readSkinDataUrl(skin.filePath);
      renderHeadFromSrc(c, dUrl);

      const title = document.createElement('div');
      title.className = 'skin-card-title';
      title.textContent = skin.name;

      const resTag = document.createElement('div');
      resTag.className = 'skin-card-res';
      const w = skin.width || 64;
      const h = skin.height || 64;
      resTag.textContent = w > 64 ? `HD ${w}×${h}` : `${w}×${h}`;

      const acts = document.createElement('div');
      acts.className = 'skin-card-actions';

      const applyBtn = document.createElement('button');
      applyBtn.className = 'btn-primary btn-sm';
      applyBtn.textContent = 'Uygula';
      applyBtn.onclick = async () => {
        try {
          const res = await window.kiracApi.applySavedSkin(skin.id);
          appState = { ...appState, ...res.state };
          pickedSkin = null;
          showToast(res.message);
          renderUI();
        } catch (err) {
          showToast(err.message, true);
        }
      };

      const delBtn = document.createElement('button');
      delBtn.className = 'btn-danger';
      delBtn.textContent = 'Sil';
      delBtn.onclick = async () => {
        const res = await window.kiracApi.deleteSkin(skin.id);
        appState = { ...appState, ...res };
        renderUI();
      };

      acts.append(applyBtn, delBtn);
      card.append(c, title, resTag, acts);
      grid.appendChild(card);
    }
  }

  renderSavedAccountsModal();
}

function renderSavedAccountsModal() {
  const wrap = $('savedAccountsSection');
  wrap.innerHTML = '';
  if (!appState?.accounts?.length) {
    wrap.innerHTML = '<div class="muted">Kayıtlı hesap yok.</div>';
    return;
  }
  for (const acc of appState.accounts) {
    const row = document.createElement('div');
    row.className = `saved-account-row ${acc.id === appState.activeAccountId ? 'active' : ''}`;
    row.innerHTML = `
      <div>
        <div style="font-weight:700;font-size:13px">${acc.username}</div>
        <div class="muted" style="font-size:11px">${accountTypeLabel(acc.type)}</div>
      </div>
      <button class="btn-danger" data-del="${acc.id}">Kaldır</button>
    `;
    row.addEventListener('click', async (e) => {
      if (e.target.dataset.del) {
        e.stopPropagation();
        const st = await window.kiracApi.removeAccount(acc.id);
        appState = { ...appState, ...st };
        renderUI();
        return;
      }
      const st = await window.kiracApi.setActiveAccount(acc.id);
      appState = { ...appState, ...st };
      renderUI();
      showToast(`Aktif hesap: ${acc.username}`);
    });
    wrap.appendChild(row);
  }
}

// Navigation
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.view;
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    $(`view-${target}`).classList.add('active');
  });
});

// Account Modal
$('accountSwitcherBtn').addEventListener('click', () => {
  $('authErrorBox').classList.add('hidden');
  $('accountModal').classList.remove('hidden');
});
$('closeAccountModal').addEventListener('click', () => $('accountModal').classList.add('hidden'));
$('accountModal').addEventListener('click', (e) => {
  if (e.target.id === 'accountModal') $('accountModal').classList.add('hidden');
});

document.querySelectorAll('.auth-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.auth-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    document.querySelectorAll('.auth-panel').forEach((p) => p.classList.remove('active'));
    $(`auth-${tab.dataset.auth}`).classList.add('active');
    $('authErrorBox').classList.add('hidden');
  });
});

function showAuthError(msg) {
  const box = $('authErrorBox');
  box.textContent = msg;
  box.classList.remove('hidden');
}

$('msLoginBtn').addEventListener('click', async () => {
  $('authErrorBox').classList.add('hidden');
  $('msLoginBtn').disabled = true;
  $('msLoginBtn').textContent = 'Bekleniyor...';
  try {
    const st = await window.kiracApi.loginMicrosoft();
    appState = { ...appState, ...st };
    $('accountModal').classList.add('hidden');
    showToast('Microsoft hesabı bağlandı.');
    renderUI();
  } catch (err) {
    showAuthError(err.message);
  } finally {
    $('msLoginBtn').disabled = false;
    $('msLoginBtn').textContent = 'Microsoft ile Giriş Yap';
  }
});

$('elyLoginBtn').addEventListener('click', async () => {
  $('authErrorBox').classList.add('hidden');
  const username = $('elyUserInput').value.trim();
  const password = $('elyPassInput').value;
  const totpToken = $('elyTotpInput').value.trim();
  if (!username || !password) {
    showAuthError('Kullanıcı adı ve şifre gerekli.');
    return;
  }
  $('elyLoginBtn').disabled = true;
  try {
    const st = await window.kiracApi.loginElyBy({ username, password, totpToken });
    appState = { ...appState, ...st };
    $('elyPassInput').value = '';
    $('elyTotpInput').value = '';
    $('elyTotpWrap').classList.add('hidden');
    $('accountModal').classList.add('hidden');
    showToast('Ely.by hesabı bağlandı.');
    renderUI();
  } catch (err) {
    if (String(err.message).includes('2FA')) {
      $('elyTotpWrap').classList.remove('hidden');
    }
    showAuthError(err.message);
  } finally {
    $('elyLoginBtn').disabled = false;
  }
});

$('offlineAddBtn').addEventListener('click', async () => {
  $('authErrorBox').classList.add('hidden');
  const username = $('offlineUserInput').value.trim();
  try {
    const st = await window.kiracApi.addOffline({ username });
    appState = { ...appState, ...st };
    $('offlineUserInput').value = '';
    $('accountModal').classList.add('hidden');
    showToast(`Hesap eklendi: ${username}`);
    renderUI();
  } catch (err) {
    showAuthError(err.message);
  }
});

// Skin controls
$('pickSkinFileBtn').addEventListener('click', async () => {
  try {
    const res = await window.kiracApi.pickSkinFile();
    if (!res) return;
    pickedSkin = res;
    $('pickedSkinLabel').textContent = `${res.name}.png (${res.width}×${res.height})`;
    if (!$('skinNameInput').value.trim()) $('skinNameInput').value = res.name;
    $('saveApplySkinBtn').disabled = false;
    renderUI();
  } catch (err) {
    showToast(err.message, true);
  }
});

$('skinModelSelect').addEventListener('change', () => renderUI());
$('flipSkinBtn').addEventListener('click', () => {
  skinFlipBack = !skinFlipBack;
  renderUI();
});

$('saveApplySkinBtn').addEventListener('click', async () => {
  if (!pickedSkin) return;
  $('saveApplySkinBtn').disabled = true;
  try {
    const res = await window.kiracApi.saveAndApplySkin({
      sourceFilePath: pickedSkin.filePath,
      name: $('skinNameInput').value.trim() || pickedSkin.name,
      model: $('skinModelSelect').value,
      applyNow: true
    });
    appState = { ...appState, ...res.state };
    pickedSkin = null;
    $('pickedSkinLabel').textContent = 'Dosya seçilmedi';
    $('skinNameInput').value = '';
    showToast(res.message);
    renderUI();
  } catch (err) {
    showToast(err.message, true);
    $('saveApplySkinBtn').disabled = false;
  }
});

$('openElySkinsBtn').addEventListener('click', () => {
  window.kiracApi.openExternal('https://ely.by/skins');
});

$('openMapBtn').addEventListener('click', () => {
  window.kiracApi.openExternal(MAP_URL);
});

async function refreshServerStatus(showChecking = false) {
  const dot = $('serverStatusDot');
  const txt = $('serverStatusText');
  if (!dot || !txt) return;
  if (showChecking) {
    dot.className = 'status-sq checking';
    txt.textContent = 'SUNUCU KONTROL EDİLİYOR...';
  }
  try {
    const res = await window.kiracApi.getServerStatus();
    if (res && res.online) {
      dot.className = 'status-sq online';
      txt.textContent = `ÇEVRİMİÇİ · ${res.playersOnline} / ${res.playersMax} OYUNCU`;
    } else if (res && res.state === 'sleeping') {
      dot.className = 'status-sq sleeping';
      txt.textContent = 'UYKU MODUNDA · GİRİNCE AÇILIR';
    } else if (res && res.state === 'starting') {
      dot.className = 'status-sq checking';
      txt.textContent = 'SUNUCU BAŞLATILIYOR...';
    } else {
      dot.className = 'status-sq offline';
      txt.textContent = 'SUNUCU KAPALI';
    }
  } catch {
    dot.className = 'status-sq offline';
    txt.textContent = 'SUNUCU KAPALI';
  }
}

$('serverStatusBox').addEventListener('click', () => {
  refreshServerStatus(true);
});

$('copyIpBtn').addEventListener('click', async () => {
  const ip = 'KiracBIST.exaroton.me:22018';
  try {
    await navigator.clipboard.writeText(ip);
    showToast(`Sunucu IP kopyalandı: ${ip}`);
  } catch {
    showToast(`Sunucu IP: ${ip}`);
  }
});

function startServerPolling() {
  clearInterval(serverPollTimer);
  refreshServerStatus(true);
  serverPollTimer = setInterval(() => {
    if (!gameRunning) refreshServerStatus(false);
  }, 20000);
}

// Play Button
$('playBtn').addEventListener('click', async () => {
  if (gameRunning) {
    await window.kiracApi.stopGame();
    return;
  }
  const active = getActiveAccount();
  if (!active) {
    $('accountModal').classList.remove('hidden');
    showToast('Önce bir hesap ekle.', true);
    return;
  }
  $('playBtn').disabled = true;
  $('playBtnText').textContent = 'BAĞLANIYOR...';
  $('progressWrap').classList.remove('hidden');

  try {
    await window.kiracApi.launchGame();
  } catch (err) {
    showToast(err.message, true);
    $('playBtn').disabled = false;
    $('playBtnText').textContent = 'OYNA';
    $('progressWrap').classList.add('hidden');
  }
});

window.kiracApi.onProgress(({ text, percent }) => {
  $('progressWrap').classList.remove('hidden');
  $('progressText').textContent = text;
  $('progressPct').textContent = `${percent}%`;
  $('progressFill').style.width = `${percent}%`;
});

window.kiracApi.onStatus((status) => {
  const bgVid = $('heroBgVideo');
  if (status.state === 'preparing' || status.state === 'starting') {
    gameRunning = false;
    $('playBtn').disabled = true;
    $('playBtn').classList.remove('running');
    $('playBtnText').textContent = 'OYUN AÇILIYOR...';
    $('progressWrap').classList.remove('hidden');
  } else if (status.state === 'running') {
    gameRunning = true;
    $('playBtn').disabled = false;
    $('playBtn').classList.add('running');
    $('playBtnText').textContent = 'KAPAT';
    $('progressWrap').classList.add('hidden');
    if (bgVid) bgVid.pause();
  } else if (status.state === 'idle') {
    gameRunning = false;
    $('playBtn').disabled = false;
    $('playBtn').classList.remove('running');
    $('playBtnText').textContent = 'OYNA';
    $('progressWrap').classList.add('hidden');
    if (bgVid) bgVid.play().catch(() => {});
    if (status.crashed && status.error) {
      showToast(status.error, true);
    }
    refreshServerStatus(false);
  }
});

window.kiracApi.onUpdateStatus((data) => {
  if (data.state === 'downloading' || data.state === 'installing') {
    $('playBtn').disabled = true;
    $('playBtnText').textContent = 'GÜNCELLENİYOR...';
    $('progressWrap').classList.remove('hidden');
    $('progressText').textContent = data.text || 'Güncelleniyor...';
    $('progressPct').textContent = `${data.percent ?? 0}%`;
    $('progressFill').style.width = `${data.percent ?? 0}%`;
  } else if (data.state === 'error') {
    $('playBtn').disabled = false;
    $('playBtnText').textContent = 'OYNA';
    $('progressWrap').classList.add('hidden');
  }
});

(async () => {
  initTextures();
  appState = await window.kiracApi.getState();
  if (appState?.version && $('brandVersion')) {
    $('brandVersion').textContent = `KıraçBIST Launcher v${appState.version}`;
  }
  await renderUI();
  startServerPolling();
})();
