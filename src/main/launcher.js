const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync, execFileSync, execFile } = require('child_process');
const { app } = require('electron');
const { startLocalSkinServer, registerLocalAccountSkin } = require('./skinServer');
const { refreshMicrosoftAccount, refreshElyByAccount } = require('./auth');
const store = require('./store');

const MC_VERSION = '26.4.1';
const FABRIC_LOADER = '0.20.1';
const REQUIRED_JAVA_MAJOR = 25;
const SERVER_ADDRESS = 'KiracBIST.exaroton.me:22018';

const BUNDLED_MOD_FILES = [
  'voicechat-fabric-2.6.28+26.4.1.jar',
  'fabric-api-0.170.1+26.4.1.jar',
  'sodium-fabric-0.9.4+mc26.4.jar',
  'lithium-fabric-0.27.1+mc26.4.jar',
  'iris-fabric-1.12.5+mc26.4.1.jar',
  'CustomSkinLoader_Universal-15.2.jar',
  'kiracbist-autoclose-1.0.0.jar'
];

let activeGameProcess = null;
let stopRequestedByUser = false;

function appendLauncherLog(line) {
  try {
    const logPath = path.join(app.getPath('userData'), 'launcher.log');
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {}
}

function getResourcesBase() {
  return app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../resources');
}

function getBundledModsDir() {
  return path.join(getResourcesBase(), 'mods');
}

function getAuthlibInjectorPath() {
  return path.join(getResourcesBase(), 'tools', 'authlib-injector-1.2.8.jar');
}

function getMojangOsName() {
  if (process.platform === 'darwin') return 'osx';
  if (process.platform === 'win32') return 'windows';
  return 'linux';
}

function getMojangArch() {
  if (process.arch === 'arm64') return 'arm64';
  if (process.arch === 'ia32') return 'x86';
  return 'x64';
}

function rulesAllow(rules) {
  if (!rules || rules.length === 0) return true;
  const osName = getMojangOsName();
  const arch = getMojangArch();
  let allowed = false;
  for (const rule of rules) {
    let matches = true;
    if (rule.os) {
      if (rule.os.name && rule.os.name !== osName) matches = false;
      if (rule.os.arch && rule.os.arch !== arch) matches = false;
    }
    if (rule.features) {
      matches = false;
    }
    if (matches) {
      allowed = rule.action === 'allow';
    }
  }
  return allowed;
}

function sha1File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (d) => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function downloadFile(url, destPath, expectedSha1 = null) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (fs.existsSync(destPath)) {
    if (!expectedSha1) return;
    const current = await sha1File(destPath).catch(() => '');
    if (current.toLowerCase() === expectedSha1.toLowerCase()) return;
  }

  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'KiracBIST-Launcher/1.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
      const buf = Buffer.from(await res.arrayBuffer());
      const tmpPath = `${destPath}.tmp`;
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function runPool(items, concurrency, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const i = index++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

function detectJavaMajorVersion(javaBin) {
  try {
    const res = spawnSync(javaBin, ['-version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    const text = `${res.stdout || ''}\n${res.stderr || ''}`;
    const m = text.match(/version\s+"(\d+)(?:\.(\d+))?/);
    if (m) return parseInt(m[1], 10);
  } catch {}
  return 0;
}

function findJavaInDir(dir) {
  if (!fs.existsSync(dir)) return null;
  const binName = process.platform === 'win32' ? 'java.exe' : 'java';
  const direct = path.join(dir, 'bin', binName);
  if (fs.existsSync(direct)) return direct;
  const macHome = path.join(dir, 'Contents', 'Home', 'bin', binName);
  if (fs.existsSync(macHome)) return macHome;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const found = findJavaInDir(path.join(dir, entry.name));
    if (found) return found;
  }
  return null;
}

async function ensureJava25(gameDir, customJavaPath, emitProgress) {
  if (customJavaPath && fs.existsSync(customJavaPath)) {
    const ver = detectJavaMajorVersion(customJavaPath);
    if (ver >= REQUIRED_JAVA_MAJOR) return customJavaPath;
  }

  const runtimeDir = path.join(gameDir, 'runtime', `java-${REQUIRED_JAVA_MAJOR}`);
  const bundledJava = findJavaInDir(runtimeDir);
  if (bundledJava && detectJavaMajorVersion(bundledJava) >= REQUIRED_JAVA_MAJOR) {
    return bundledJava;
  }

  const sysBin = process.platform === 'win32' ? 'java.exe' : 'java';
  if (detectJavaMajorVersion(sysBin) >= REQUIRED_JAVA_MAJOR) {
    return sysBin;
  }

  emitProgress('Java 25 indiriliyor (ilk çalıştırmada bir kez)...', 5);
  const osMap = { darwin: 'mac', win32: 'windows', linux: 'linux' };
  const archMap = { arm64: 'aarch64', x64: 'x64', ia32: 'x32' };
  const osName = osMap[process.platform] || 'linux';
  const archName = archMap[process.arch] || 'x64';
  const url = `https://api.adoptium.net/v3/binary/latest/${REQUIRED_JAVA_MAJOR}/ga/${osName}/${archName}/jre/hotspot/normal/eclipse`;

  fs.mkdirSync(runtimeDir, { recursive: true });
  const ext = process.platform === 'win32' ? 'zip' : 'tar.gz';
  const archivePath = path.join(runtimeDir, `temurin-25.${ext}`);

  const res = await fetch(url, { headers: { 'User-Agent': 'KiracBIST-Launcher/1.0' } });
  if (!res.ok) {
    throw new Error(`Java 25 indirilemedi (HTTP ${res.status}). Ayarlardan Java 25 yolunu seçebilirsiniz.`);
  }
  const total = Number(res.headers.get('content-length') || 0);
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    received += value.length;
    if (total > 0) {
      const pct = Math.min(24, 5 + Math.round((received / total) * 19));
      emitProgress(`Java 25 indiriliyor... (${Math.round(received / 1048576)} MB / ${Math.round(total / 1048576)} MB)`, pct);
    }
  }
  fs.writeFileSync(archivePath, Buffer.concat(chunks));

  emitProgress('Java 25 çıkartılıyor...', 25);
  if (process.platform === 'win32') {
    try {
      execFileSync('tar', ['-xf', archivePath, '-C', runtimeDir], { stdio: 'ignore' });
    } catch {
      execFileSync(
        'powershell',
        ['-NoProfile', '-Command', `Expand-Archive -Path '${archivePath}' -DestinationPath '${runtimeDir}' -Force`],
        { stdio: 'ignore' }
      );
    }
  } else {
    execFileSync('tar', ['-xzf', archivePath, '-C', runtimeDir], { stdio: 'ignore' });
  }
  try { fs.unlinkSync(archivePath); } catch {}

  const extracted = findJavaInDir(runtimeDir);
  if (!extracted) {
    throw new Error('Java 25 çıkartıldı ancak çalıştırılabilir dosya bulunamadı.');
  }
  if (process.platform !== 'win32') {
    try { fs.chmodSync(extracted, 0o755); } catch {}
    if (process.platform === 'darwin') {
      try { spawnSync('xattr', ['-dr', 'com.apple.quarantine', runtimeDir], { stdio: 'ignore' }); } catch {}
    }
  }
  return extracted;
}

function mavenNameToPath(name) {
  const parts = name.split(':');
  const group = parts[0].replace(/\./g, '/');
  const artifact = parts[1];
  const version = parts[2];
  const classifier = parts[3] ? `-${parts[3]}` : '';
  return `${group}/${artifact}/${version}/${artifact}-${version}${classifier}.jar`;
}

function mavenKey(name) {
  const parts = name.split(':');
  return `${parts[0]}:${parts[1]}${parts[3] ? ':' + parts[3] : ''}`;
}

function syncBundledMods(gameDir) {
  const srcDir = getBundledModsDir();
  const destDir = path.join(gameDir, 'mods');
  fs.mkdirSync(destDir, { recursive: true });

  for (const filename of BUNDLED_MOD_FILES) {
    const src = path.join(srcDir, filename);
    const dest = path.join(destDir, filename);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
    }
  }
}

function syncCustomSkinLoader(gameDir, account) {
  const cslDir = path.join(gameDir, 'CustomSkinLoader');
  const localSkinsDir = path.join(cslDir, 'LocalSkin', 'skins');
  fs.mkdirSync(localSkinsDir, { recursive: true });

  const cslConfigPath = path.join(cslDir, 'CustomSkinLoader.json');
  const cslConfig = {
    enable: true,
    enableDynamicSkull: true,
    enableTransparentSkin: true,
    forceLoadAllTextures: true,
    enableCape: true,
    loadlist: [
      {
        name: 'LocalSkin',
        type: 'Legacy',
        checkPNG: false,
        skin: 'LocalSkin/skins/{USERNAME}.png',
        model: account.skinModel === 'slim' ? 'slim' : 'auto'
      },
      {
        name: 'ElyBy',
        type: 'ElyByAPI'
      },
      {
        name: 'Mojang',
        type: 'MojangAPI',
        apiRoot: 'https://api.mojang.com/',
        sessionRoot: 'https://sessionserver.mojang.com/'
      }
    ]
  };
  fs.writeFileSync(cslConfigPath, JSON.stringify(cslConfig, null, 2), 'utf8');

  const targetSkin = path.join(localSkinsDir, `${account.username}.png`);
  if (account.skinPath && fs.existsSync(account.skinPath)) {
    fs.copyFileSync(account.skinPath, targetSkin);
  } else if (fs.existsSync(targetSkin)) {
    try { fs.unlinkSync(targetSkin); } catch {}
  }
}

async function launchGame(emitProgress, emitLog, emitStatus) {
  if (activeGameProcess) {
    throw new Error('Oyun zaten çalışıyor!');
  }

  let account = store.getActiveAccount();
  if (!account) {
    throw new Error('Önce sol üstten bir hesap (Microsoft, Ely.by veya Yerel) ekleyin.');
  }

  const settings = store.getState().settings;
  const gameDir = settings.gameDir;
  fs.mkdirSync(gameDir, { recursive: true });

  emitStatus({ state: 'preparing' });
  emitProgress('Hesap oturumu doğrulanıyor...', 2);

  if (account.type === 'microsoft') {
    account = await refreshMicrosoftAccount(account);
    store.upsertAccount(account);
  } else if (account.type === 'elyby') {
    account = await refreshElyByAccount(account);
    store.upsertAccount(account);
  }

  const javaBin = await ensureJava25(gameDir, settings.javaPath, emitProgress);
  emitLog(`[KıraçBIST] Java: ${javaBin}`);

  emitProgress('26.4.1 & Fabric 0.20.1 sürüm bilgileri alınıyor...', 28);
  const versionDir = path.join(gameDir, 'versions', MC_VERSION);
  const fabricId = `fabric-loader-${FABRIC_LOADER}-${MC_VERSION}`;
  const fabricDir = path.join(gameDir, 'versions', fabricId);
  fs.mkdirSync(versionDir, { recursive: true });
  fs.mkdirSync(fabricDir, { recursive: true });

  const vanillaJsonPath = path.join(versionDir, `${MC_VERSION}.json`);
  if (!fs.existsSync(vanillaJsonPath)) {
    const manifest = await (await fetch('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')).json();
    const vEntry = manifest.versions.find((v) => v.id === MC_VERSION);
    if (!vEntry) throw new Error(`Sürüm bulunamadı: ${MC_VERSION}`);
    await downloadFile(vEntry.url, vanillaJsonPath, vEntry.sha1);
  }
  const vanillaJson = JSON.parse(fs.readFileSync(vanillaJsonPath, 'utf8'));

  const fabricJsonPath = path.join(fabricDir, `${fabricId}.json`);
  if (!fs.existsSync(fabricJsonPath)) {
    await downloadFile(
      `https://meta.fabricmc.net/v2/versions/loader/${MC_VERSION}/${FABRIC_LOADER}/profile/json`,
      fabricJsonPath
    );
  }
  const fabricJson = JSON.parse(fs.readFileSync(fabricJsonPath, 'utf8'));

  emitProgress('Oyun istemcisi ve kütüphaneler indiriliyor...', 32);
  const clientJarPath = path.join(versionDir, `${MC_VERSION}.jar`);
  await downloadFile(vanillaJson.downloads.client.url, clientJarPath, vanillaJson.downloads.client.sha1);

  const libsDir = path.join(gameDir, 'libraries');
  const libMap = new Map();
  const libDownloads = [];

  for (const lib of vanillaJson.libraries || []) {
    if (!rulesAllow(lib.rules)) continue;
    const artifact = lib.downloads?.artifact;
    if (!artifact) continue;
    const filePath = path.join(libsDir, artifact.path);
    libMap.set(mavenKey(lib.name), filePath);
    libDownloads.push({ url: artifact.url, dest: filePath, sha1: artifact.sha1 });
  }

  for (const lib of fabricJson.libraries || []) {
    const relPath = mavenNameToPath(lib.name);
    const baseUrl = (lib.url || 'https://maven.fabricmc.net/').replace(/\/?$/, '/');
    const filePath = path.join(libsDir, relPath);
    libMap.set(mavenKey(lib.name), filePath);
    libDownloads.push({ url: `${baseUrl}${relPath}`, dest: filePath, sha1: lib.sha1 || null });
  }

  let doneLibs = 0;
  await runPool(libDownloads, 12, async (item) => {
    await downloadFile(item.url, item.dest, item.sha1);
    doneLibs++;
    if (doneLibs % 5 === 0 || doneLibs === libDownloads.length) {
      const pct = 32 + Math.round((doneLibs / libDownloads.length) * 28);
      emitProgress(`Kütüphaneler hazırlanıyor (${doneLibs}/${libDownloads.length})...`, pct);
    }
  });

  emitProgress('Oyun kaynak dosyaları (assets) kontrol ediliyor...', 62);
  const assetsDir = path.join(gameDir, 'assets');
  const indexesDir = path.join(assetsDir, 'indexes');
  const objectsDir = path.join(assetsDir, 'objects');
  fs.mkdirSync(indexesDir, { recursive: true });
  fs.mkdirSync(objectsDir, { recursive: true });

  const assetIndex = vanillaJson.assetIndex;
  const assetIndexPath = path.join(indexesDir, `${assetIndex.id}.json`);
  await downloadFile(assetIndex.url, assetIndexPath, assetIndex.sha1);
  const assetIndexJson = JSON.parse(fs.readFileSync(assetIndexPath, 'utf8'));

  const assetObjects = Object.values(assetIndexJson.objects || {});
  let doneAssets = 0;
  await runPool(assetObjects, 16, async (obj) => {
    const prefix = obj.hash.slice(0, 2);
    const dest = path.join(objectsDir, prefix, obj.hash);
    if (!fs.existsSync(dest)) {
      await downloadFile(`https://resources.download.minecraft.net/${prefix}/${obj.hash}`, dest, obj.hash);
    }
    doneAssets++;
    if (doneAssets % 120 === 0 || doneAssets === assetObjects.length) {
      const pct = 62 + Math.round((doneAssets / assetObjects.length) * 30);
      emitProgress(`Ses ve doku dosyaları (${doneAssets}/${assetObjects.length})...`, pct);
    }
  });

  emitProgress('Sunucu dosyaları ve HD skin hazırlanıyor...', 94);
  syncBundledMods(gameDir);
  syncCustomSkinLoader(gameDir, account);

  const nativesDir = path.join(versionDir, 'natives');
  fs.mkdirSync(nativesDir, { recursive: true });

  const classpath = [...libMap.values(), clientJarPath].join(path.delimiter);
  const totalSystemGb = Math.max(2, Math.floor(os.totalmem() / (1024 ** 3)));
  const maxSafeRamGb = Math.max(2, Math.floor(totalSystemGb * 0.65));
  const ramGb = Math.max(2, Math.min(maxSafeRamGb, Number(settings.ramGb) || 3));
  const jvmArgs = [
    `-Xms512M`,
    `-Xmx${ramGb}G`,
    `-XX:+UnlockExperimentalVMOptions`,
    `-XX:+UseG1GC`,
    `-Djava.library.path=${nativesDir}`,
    `-Dminecraft.launcher.brand=KiracBIST-Launcher`,
    `-Dminecraft.launcher.version=${app.getVersion()}`
  ];

  if (process.platform === 'darwin') {
    jvmArgs.push('-XstartOnFirstThread');
  }

  const authlibJar = getAuthlibInjectorPath();
  if (fs.existsSync(authlibJar)) {
    if (account.type === 'elyby') {
      jvmArgs.unshift(`-javaagent:${authlibJar}=ely.by`);
      emitLog('[KıraçBIST] Ely.by kimlik ve skin servisi bağlandı.');
    } else if (account.type === 'offline' && account.skinPath && fs.existsSync(account.skinPath)) {
      const port = await startLocalSkinServer();
      registerLocalAccountSkin({
        uuid: account.uuid,
        username: account.username,
        skinPath: account.skinPath,
        skinModel: account.skinModel || 'classic'
      });
      jvmArgs.unshift(`-javaagent:${authlibJar}=http://127.0.0.1:${port}`);
      emitLog(`[KıraçBIST] Yerel cihaz skini yüklendi (127.0.0.1:${port}).`);
    }
  }

  if (Array.isArray(fabricJson.arguments?.jvm)) {
    for (const arg of fabricJson.arguments.jvm) {
      if (typeof arg === 'string') {
        jvmArgs.push(arg);
      }
    }
  }

  jvmArgs.push('-cp', classpath, fabricJson.mainClass || 'net.fabricmc.loader.impl.launch.knot.KnotClient');

  const gameArgs = [
    '--username', account.username,
    '--version', fabricId,
    '--gameDir', gameDir,
    '--assetsDir', assetsDir,
    '--assetIndex', assetIndex.id,
    '--uuid', account.uuid.replace(/-/g, ''),
    '--accessToken', account.accessToken || '0',
    '--userType', account.type === 'microsoft' ? 'msa' : 'legacy',
    '--versionType', 'KıraçBIST | SMP',
    '--width', String(settings.width || 1280),
    '--height', String(settings.height || 720),
    '--quickPlayMultiplayer', SERVER_ADDRESS
  ];

  emitProgress('Minecraft ve Fabric başlatılıyor (15-20 sn sürebilir)...', 95);
  emitLog(`[KıraçBIST] Başlatılıyor: ${account.username} (${account.type}) — Fabric ${FABRIC_LOADER} / ${MC_VERSION}`);
  appendLauncherLog(`Spawning Java: ${javaBin} (${account.username}, ${account.type})`);

  stopRequestedByUser = false;
  let windowOpened = false;
  let lastErrorLine = '';

  const proc = spawn(javaBin, [...jvmArgs, ...gameArgs], {
    cwd: gameDir,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  activeGameProcess = proc;
  emitStatus({ state: 'starting', pid: proc.pid });

  const markWindowOpened = () => {
    if (windowOpened || activeGameProcess !== proc) return;
    windowOpened = true;
    emitProgress('Oyun açıldı!', 100);
    emitStatus({ state: 'running', pid: proc.pid });
    if (process.platform === 'darwin') {
      try {
        spawn('osascript', ['-e', `tell application "System Events" to set frontmost of every process whose unix id is ${proc.pid} to true`], { stdio: 'ignore' });
      } catch {}
    }
  };

  // Fallback in case log line format changes in a future Minecraft patch
  const bootFallbackTimer = setTimeout(markWindowOpened, 35000);

  proc.stdout.on('data', (d) => {
    const text = d.toString('utf8');
    emitLog(text.trimEnd());
    if (!windowOpened) {
      if (text.includes('Loaded configuration file for Sodium') || text.includes('Loaded configuration file for Lithium')) {
        emitProgress('Sodium & Iris grafik motoru yükleniyor...', 97);
      }
      if (text.includes('Setting user:')) {
        emitProgress('Oyun penceresi açılıyor...', 99);
      }
      if (text.includes('Backend library: LWJGL') || text.includes('Created: ')) {
        clearTimeout(bootFallbackTimer);
        markWindowOpened();
      }
    }
    if (text.includes('[KiracBIST-AutoClose] DISCONNECTED')) {
      stopRequestedByUser = true;
      stopGame(true);
    }
  });
  proc.stderr.on('data', (d) => {
    const text = d.toString('utf8').trimEnd();
    emitLog(text);
    if (/Exception|Error|FATAL|Could not/i.test(text)) {
      lastErrorLine = text.split('\n')[0].slice(0, 160);
      appendLauncherLog(`STDERR: ${lastErrorLine}`);
    }
  });

  proc.on('close', (code, signal) => {
    clearTimeout(bootFallbackTimer);
    activeGameProcess = null;
    const msg = `[KıraçBIST] Oyun kapandı (çıkış kodu: ${code}, sinyal: ${signal || 'yok'}).`;
    emitLog(msg);
    appendLauncherLog(msg);
    const crashed = !stopRequestedByUser && ((!windowOpened && code !== 0) || (code !== null && code !== 0));
    emitStatus({
      state: 'idle',
      exitCode: code,
      crashed,
      error: crashed ? (lastErrorLine || `Oyun beklenmedik şekilde kapandı (kod: ${code ?? signal}).`) : null
    });
  });

  proc.on('error', (err) => {
    clearTimeout(bootFallbackTimer);
    activeGameProcess = null;
    emitLog(`[KıraçBIST] Başlatma hatası: ${err.message}`);
    appendLauncherLog(`SPAWN ERROR: ${err.message}`);
    emitStatus({ state: 'idle', crashed: true, error: `Başlatma hatası: ${err.message}` });
  });

  return { ok: true, pid: proc.pid };
}

function stopGame(forceImmediate = false) {
  const proc = activeGameProcess;
  if (!proc) return false;
  stopRequestedByUser = true;
  activeGameProcess = null;

  try {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], () => {});
      proc.kill();
    } else if (forceImmediate) {
      proc.kill('SIGKILL');
    } else {
      proc.kill('SIGTERM');
      setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
      }, 1500);
    }
  } catch {}
  return true;
}

module.exports = {
  MC_VERSION,
  FABRIC_LOADER,
  SERVER_ADDRESS,
  launchGame,
  stopGame
};
