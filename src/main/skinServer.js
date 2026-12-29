const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

let server = null;
let serverPort = null;
let keyPair = null;
let activeSkinMap = new Map();

function ensureKeyPair() {
  if (keyPair) return keyPair;
  const keyFile = path.join(app.getPath('userData'), 'yggdrasil-keys.json');
  if (fs.existsSync(keyFile)) {
    try {
      keyPair = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
      return keyPair;
    } catch {}
  }
  const generated = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  keyPair = generated;
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, JSON.stringify(keyPair), 'utf8');
  return keyPair;
}

function signBase64(dataStr) {
  const { privateKey } = ensureKeyPair();
  const signer = crypto.createSign('RSA-SHA1');
  signer.update(dataStr);
  return signer.sign(privateKey, 'base64');
}

function buildProfileResponse(entry, port) {
  const cleanUuid = entry.uuid.replace(/-/g, '').toLowerCase();
  const skinHash = entry.skinHash;
  const texturesPayload = {
    timestamp: Date.now(),
    profileId: cleanUuid,
    profileName: entry.username,
    textures: {}
  };
  if (skinHash) {
    texturesPayload.textures.SKIN = {
      url: `http://127.0.0.1:${port}/textures/${skinHash}.png`,
      ...(entry.skinModel === 'slim' ? { metadata: { model: 'slim' } } : {})
    };
  }
  const value = Buffer.from(JSON.stringify(texturesPayload)).toString('base64');
  return {
    id: cleanUuid,
    name: entry.username,
    properties: [
      {
        name: 'textures',
        value,
        signature: signBase64(value)
      }
    ]
  };
}

function registerLocalAccountSkin({ uuid, username, skinPath, skinModel }) {
  const cleanUuid = uuid.replace(/-/g, '').toLowerCase();
  let skinHash = null;
  let skinBuffer = null;
  if (skinPath && fs.existsSync(skinPath)) {
    skinBuffer = fs.readFileSync(skinPath);
    skinHash = crypto.createHash('sha256').update(skinBuffer).digest('hex');
  }
  activeSkinMap.set(cleanUuid, {
    uuid: cleanUuid,
    username,
    skinPath,
    skinModel: skinModel === 'slim' ? 'slim' : 'classic',
    skinHash,
    skinBuffer
  });
}

function startLocalSkinServer() {
  return new Promise((resolve, reject) => {
    if (server && serverPort) {
      resolve(serverPort);
      return;
    }
    const { publicKey } = ensureKeyPair();

    server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${serverPort || 80}`);
      const pathname = url.pathname;

      if (pathname === '/' || pathname === '') {
        const meta = {
          meta: {
            serverName: 'KiracBIST Local Skin Service',
            implementationName: 'kiracbist-yggdrasil',
            implementationVersion: '1.0.0'
          },
          skinDomains: ['127.0.0.1', 'localhost'],
          signaturePublickey: publicKey
        };
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(meta));
        return;
      }

      const texMatch = pathname.match(/^\/textures\/([a-f0-9]+)\.png$/);
      if (texMatch) {
        const hash = texMatch[1];
        for (const entry of activeSkinMap.values()) {
          if (entry.skinHash === hash && entry.skinBuffer) {
            res.writeHead(200, { 'Content-Type': 'image/png' });
            res.end(entry.skinBuffer);
            return;
          }
        }
        res.writeHead(404);
        res.end();
        return;
      }

      const profMatch = pathname.match(/^\/sessionserver\/session\/minecraft\/profile\/([a-f0-9-]+)$/i);
      if (profMatch) {
        const id = profMatch[1].replace(/-/g, '').toLowerCase();
        const entry = activeSkinMap.get(id);
        if (!entry) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(buildProfileResponse(entry, serverPort)));
        return;
      }

      if (pathname === '/sessionserver/session/minecraft/join' && req.method === 'POST') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === '/sessionserver/session/minecraft/hasJoined') {
        const username = url.searchParams.get('username');
        for (const entry of activeSkinMap.values()) {
          if (entry.username.toLowerCase() === (username || '').toLowerCase()) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(buildProfileResponse(entry, serverPort)));
            return;
          }
        }
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === '/api/profiles/minecraft' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          try {
            const names = JSON.parse(body);
            const found = [];
            for (const n of names) {
              for (const entry of activeSkinMap.values()) {
                if (entry.username.toLowerCase() === String(n).toLowerCase()) {
                  found.push({ id: entry.uuid, name: entry.username });
                }
              }
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(found));
          } catch {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('[]');
          }
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      serverPort = server.address().port;
      resolve(serverPort);
    });
  });
}

function stopLocalSkinServer() {
  if (server) {
    try { server.close(); } catch {}
    server = null;
    serverPort = null;
  }
}

module.exports = {
  startLocalSkinServer,
  stopLocalSkinServer,
  registerLocalAccountSkin
};
