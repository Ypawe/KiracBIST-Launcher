const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { app, shell } = require('electron');

const GITHUB_OWNER = 'Ypawe';
const GITHUB_REPO = 'KiracBIST-Launcher';

function parseSemver(v) {
  return String(v || '0.0.0')
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
}

function isNewerVersion(remote, local) {
  const r = parseSemver(remote);
  const l = parseSemver(local);
  for (let i = 0; i < Math.max(r.length, l.length); i++) {
    const rv = r[i] || 0;
    const lv = l[i] || 0;
    if (rv > lv) return true;
    if (rv < lv) return false;
  }
  return false;
}

function pickReleaseAsset(assets) {
  if (!Array.isArray(assets)) return null;
  const find = (re) => assets.find((a) => re.test(a.name));

  if (process.platform === 'darwin') {
    if (process.arch === 'arm64') {
      return find(/mac-arm64\.dmg$/i) || find(/arm64\.dmg$/i);
    }
    return find(/mac-x64\.dmg$/i) || find(/x64\.dmg$/i);
  }

  if (process.platform === 'win32') {
    if (process.env.PORTABLE_EXECUTABLE_FILE) {
      return find(/win-x64-Portable\.exe$/i) || find(/Portable\.exe$/i);
    }
    return find(/win-x64-Setup\.exe$/i) || find(/Setup\.exe$/i) || find(/\.exe$/i);
  }

  if (process.platform === 'linux') {
    if (process.env.APPIMAGE) {
      return find(/\.AppImage$/i);
    }
    return find(/\.AppImage$/i) || find(/linux-x64\.tar\.gz$/i);
  }

  return null;
}

async function downloadAsset(url, destPath, onProgress) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'KiracBIST-Launcher-Updater/1.0' }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') || 0);
  const reader = res.body.getReader();
  const ws = fs.createWriteStream(destPath);
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    ws.write(Buffer.from(value));
    received += value.length;
    if (total > 0) {
      onProgress(Math.min(99, Math.round((received / total) * 100)));
    }
  }
  await new Promise((resolve, reject) => {
    ws.on('finish', resolve);
    ws.on('error', reject);
    ws.end();
  });
}

function getMacAppBundlePath() {
  // process.execPath => /Applications/KiracBIST Launcher.app/Contents/MacOS/KiracBIST Launcher
  const idx = process.execPath.indexOf('.app/Contents/');
  if (idx === -1) return null;
  return process.execPath.slice(0, idx + 4);
}

function applyUpdateAndRestart(downloadedPath, releaseUrl) {
  if (process.platform === 'darwin') {
    const appBundle = getMacAppBundlePath();
    if (!appBundle || !downloadedPath.endsWith('.dmg')) {
      shell.openPath(downloadedPath);
      return;
    }
    const mountDir = path.join(os.tmpdir(), `kiracbist-mnt-${Date.now()}`);
    const scriptPath = path.join(os.tmpdir(), `kiracbist-update-${Date.now()}.sh`);
    const script = `#!/bin/sh
PID=${process.pid}
while kill -0 "$PID" 2>/dev/null; do sleep 0.3; done
mkdir -p "${mountDir}"
hdiutil attach "${downloadedPath}" -nobrowse -quiet -mountpoint "${mountDir}" || exit 1
NEW_APP=$(find "${mountDir}" -maxdepth 1 -name "*.app" | head -n 1)
if [ -n "$NEW_APP" ]; then
  rm -rf "${appBundle}"
  cp -R "$NEW_APP" "${appBundle}"
  xattr -cr "${appBundle}" 2>/dev/null || true
fi
hdiutil detach "${mountDir}" -quiet 2>/dev/null || true
rm -rf "${mountDir}" "${downloadedPath}" "${scriptPath}"
open "${appBundle}"
`;
    fs.writeFileSync(scriptPath, script, { mode: 0o755 });
    spawn('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' }).unref();
    app.quit();
    return;
  }

  if (process.platform === 'win32') {
    const portableTarget = process.env.PORTABLE_EXECUTABLE_FILE;
    if (portableTarget) {
      const batPath = path.join(os.tmpdir(), `kiracbist-update-${Date.now()}.bat`);
      const bat = `@echo off
:wait
tasklist /FI "PID eq ${process.pid}" | find "${process.pid}" >nul
if not errorlevel 1 (
  timeout /t 1 /nobreak >nul
  goto wait
)
move /Y "${downloadedPath}" "${portableTarget}" >nul
start "" "${portableTarget}"
del "%~f0"
`;
      fs.writeFileSync(batPath, bat, 'utf8');
      spawn('cmd.exe', ['/c', batPath], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      app.quit();
      return;
    }

    // NSIS silent update + relaunch
    spawn(downloadedPath, ['/S'], { detached: true, stdio: 'ignore' }).unref();
    app.quit();
    return;
  }

  if (process.platform === 'linux') {
    const appImageTarget = process.env.APPIMAGE;
    if (appImageTarget && downloadedPath.endsWith('.AppImage')) {
      fs.chmodSync(downloadedPath, 0o755);
      const scriptPath = path.join(os.tmpdir(), `kiracbist-update-${Date.now()}.sh`);
      const script = `#!/bin/sh
PID=${process.pid}
while kill -0 "$PID" 2>/dev/null; do sleep 0.3; done
mv -f "${downloadedPath}" "${appImageTarget}"
chmod +x "${appImageTarget}"
rm -f "${scriptPath}"
"${appImageTarget}" &
`;
      fs.writeFileSync(scriptPath, script, { mode: 0o755 });
      spawn('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' }).unref();
      app.quit();
      return;
    }
    shell.openExternal(releaseUrl);
  }
}

async function checkAndAutoUpdate(emitUpdate) {
  if (!app.isPackaged) return;

  try {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`,
      { headers: { 'User-Agent': 'KiracBIST-Launcher-Updater/1.0', Accept: 'application/vnd.github+json' } }
    );
    if (!res.ok) return;
    const release = await res.json();
    const latestTag = release.tag_name;
    const currentVersion = app.getVersion();

    if (!latestTag || !isNewerVersion(latestTag, currentVersion)) return;

    const asset = pickReleaseAsset(release.assets);
    if (!asset || !asset.browser_download_url) return;

    emitUpdate({
      state: 'downloading',
      version: latestTag,
      text: `Yeni güncelleme indiriliyor (${latestTag})...`,
      percent: 0
    });

    const destPath = path.join(os.tmpdir(), asset.name);
    await downloadAsset(asset.browser_download_url, destPath, (percent) => {
      emitUpdate({
        state: 'downloading',
        version: latestTag,
        text: `Yeni güncelleme indiriliyor (${latestTag})...`,
        percent
      });
    });

    emitUpdate({
      state: 'installing',
      version: latestTag,
      text: `Güncelleme kuruluyor (${latestTag}), yeniden başlatılıyor...`,
      percent: 100
    });

    setTimeout(() => {
      applyUpdateAndRestart(destPath, release.html_url);
    }, 600);
  } catch (err) {
    emitUpdate({ state: 'error', error: err.message });
  }
}

module.exports = {
  GITHUB_OWNER,
  GITHUB_REPO,
  checkAndAutoUpdate
};
