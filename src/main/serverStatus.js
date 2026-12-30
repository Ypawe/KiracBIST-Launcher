const net = require('net');

const SERVER_HOST = 'KiracBIST.exaroton.me';
const SERVER_PORT = 22018;
const TIMEOUT_MS = 4500;

function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let temp = v & 0x7f;
    v >>>= 7;
    if (v !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function readVarInt(buf, offset) {
  let numRead = 0;
  let result = 0;
  let byte;
  do {
    if (offset + numRead >= buf.length) return null;
    byte = buf[offset + numRead];
    result |= (byte & 0x7f) << (7 * numRead);
    numRead++;
    if (numRead > 5) throw new Error('VarInt too large');
  } while ((byte & 0x80) !== 0);
  return { value: result, size: numRead };
}

function packPacket(packetId, dataBuf) {
  const idBuf = writeVarInt(packetId);
  const body = dataBuf ? Buffer.concat([idBuf, dataBuf]) : idBuf;
  return Buffer.concat([writeVarInt(body.length), body]);
}

function extractDescriptionText(desc) {
  if (!desc) return '';
  if (typeof desc === 'string') return desc;
  let out = typeof desc.text === 'string' ? desc.text : '';
  if (Array.isArray(desc.extra)) {
    for (const part of desc.extra) out += extractDescriptionText(part);
  }
  return out;
}

function pingServer(host = SERVER_HOST, port = SERVER_PORT) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let settled = false;
    let recv = Buffer.alloc(0);

    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      resolve(result);
    };

    const socket = net.createConnection({ host, port });
    socket.setTimeout(TIMEOUT_MS);

    socket.on('timeout', () => finish({ online: false, playersOnline: 0, playersMax: 0, latencyMs: 0 }));
    socket.on('error', () => finish({ online: false, playersOnline: 0, playersMax: 0, latencyMs: 0 }));

    socket.on('connect', () => {
      try {
        const hostBuf = Buffer.from(host, 'utf8');
        const portBuf = Buffer.alloc(2);
        portBuf.writeUInt16BE(port, 0);
        const handshakeData = Buffer.concat([
          writeVarInt(767),
          writeVarInt(hostBuf.length),
          hostBuf,
          portBuf,
          writeVarInt(1)
        ]);
        socket.write(packPacket(0x00, handshakeData));
        socket.write(packPacket(0x00, Buffer.alloc(0)));
      } catch {
        finish({ online: false, playersOnline: 0, playersMax: 0, latencyMs: 0 });
      }
    });

    socket.on('data', (chunk) => {
      recv = Buffer.concat([recv, chunk]);
      try {
        const pktLen = readVarInt(recv, 0);
        if (!pktLen) return;
        const totalLen = pktLen.size + pktLen.value;
        if (recv.length < totalLen) return;

        let offset = pktLen.size;
        const pktId = readVarInt(recv, offset);
        if (!pktId || pktId.value !== 0x00) {
          finish({ online: false, playersOnline: 0, playersMax: 0, latencyMs: 0 });
          return;
        }
        offset += pktId.size;

        const strLen = readVarInt(recv, offset);
        if (!strLen) return;
        offset += strLen.size;

        const jsonStr = recv.toString('utf8', offset, offset + strLen.value);
        const data = JSON.parse(jsonStr);
        const latencyMs = Date.now() - startedAt;

        const playersOnline = Number(data?.players?.online ?? 0);
        const playersMax = Number(data?.players?.max ?? 0);
        const protocol = Number(data?.version?.protocol ?? -1);
        const versionName = String(data?.version?.name || '').replace(/§./g, '').toLowerCase();
        const motd = extractDescriptionText(data?.description).replace(/§./g, '').toLowerCase();

        // Exaroton proxy answers SLP with protocol: -1 when Sleeping / Starting / Offline
        if (protocol <= 0 || playersMax <= 0) {
          let state = 'offline';
          if (versionName.includes('sleep') || motd.includes('sleep')) {
            state = 'sleeping';
          } else if (
            versionName.includes('start') ||
            versionName.includes('load') ||
            versionName.includes('prepar')
          ) {
            state = 'starting';
          }
          finish({ online: false, state, playersOnline: 0, playersMax: 0, latencyMs });
          return;
        }

        const isOfflineBanner =
          versionName.includes('offline') ||
          versionName.includes('kapalı') ||
          motd.includes('server is offline') ||
          motd.includes('sunucu çevrimdışı') ||
          motd.includes('this server is offline');

        finish({
          online: !isOfflineBanner,
          state: isOfflineBanner ? 'offline' : 'online',
          playersOnline: isOfflineBanner ? 0 : playersOnline,
          playersMax: isOfflineBanner ? 0 : playersMax,
          latencyMs
        });
      } catch {
        finish({ online: false, playersOnline: 0, playersMax: 0, latencyMs: 0 });
      }
    });
  });
}

module.exports = { pingServer, SERVER_HOST, SERVER_PORT };
