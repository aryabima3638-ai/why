const fs = require('fs');
const path = require('path');

// Klien MTProto (GramJS) yang login sebagai BOT memakai api_id + api_hash.
// Gunanya: mengunduh file Telegram > 20MB (sampai 2GB), yang tidak bisa lewat Bot API biasa.
// Cara kerja: klien ini ikut menerima pesan masuk & menyimpan pesan yang berisi dokumen;
// saat user mengirim ZIP besar, builder mengunduhnya dari pesan tersebut.
function createMtproto(cfg) {
  const m = cfg.mtproto || {};
  const enabled = Number(m.apiId) > 0 && !!m.apiHash && !String(m.apiHash).startsWith('ISI_');
  let client = null, ready = false;
  const cache = new Map(); // "userId:messageId" -> { msg, size, at }
  const peers = new Map(); // userId -> { p: InputPeer, at }  (untuk kirim file besar)

  const prune = () => {
    const now = Date.now();
    for (const [k, v] of cache) if (now - v.at > 30 * 60e3) cache.delete(k);
    while (cache.size > 300) cache.delete(cache.keys().next().value);
  };

  async function start() {
    if (!enabled) return;
    let TelegramClient, StringSession, NewMessage;
    try {
      ({ TelegramClient } = require('telegram'));
      ({ StringSession } = require('telegram/sessions'));
      ({ NewMessage } = require('telegram/events'));
    } catch (e) {
      console.error('[MTProto] paket "telegram" belum terpasang. Jalankan: npm install →', e.message);
      return;
    }
    let saved = '';
    try { saved = fs.readFileSync(m.sessionFile, 'utf8').trim(); } catch {}
    client = new TelegramClient(new StringSession(saved), Number(m.apiId), String(m.apiHash), { connectionRetries: 10 });
    try { client.setLogLevel('error'); } catch {}
    await client.start({ botAuthToken: cfg.botToken });
    try {
      fs.mkdirSync(path.dirname(m.sessionFile), { recursive: true });
      fs.writeFileSync(m.sessionFile, client.session.save());
    } catch {}
    client.addEventHandler(async (ev) => {
      try {
        const msg = ev.message;
        if (!msg || !msg.senderId || !msg.isPrivate) return;
        const uid = msg.senderId.toString();
        const known = peers.get(uid);
        if (!known || Date.now() - known.at > 6 * 3600e3) {
          const p = await msg.getInputSender().catch(() => null);
          if (p) peers.set(uid, { p, at: Date.now() });
        }
        if (msg.document) {
          cache.set(`${uid}:${msg.id}`, { msg, size: Number(msg.document.size), at: Date.now() });
          prune();
        }
      } catch {}
    }, new NewMessage({ incoming: true }));
    ready = true;
    console.log('[MTProto] aktif: ZIP besar lewat Telegram didukung (sampai 2GB)');
  }

  async function waitMessage(key, ms = 10000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (cache.has(key)) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    return cache.has(key);
  }

  async function download(key, dest, { onProgress, signal } = {}) {
    const e = cache.get(key);
    if (!client || !ready) throw new Error('MTProto belum aktif.');
    if (!e) throw new Error('Pesan ZIP tidak ditemukan di sesi MTProto. Kirim ulang ZIP-nya atau pakai link.');
    const check = () => { if (signal?.aborted) throw new Error('Dibatalkan'); };
    check();
    await Promise.race([
      client.downloadMedia(e.msg, {
        outputFile: dest,
        progressCallback: (got, total) => { check(); if (onProgress) onProgress(Number(got), Number(total) || e.size); },
      }),
      new Promise((_, rej) => signal && signal.addEventListener('abort', () => rej(new Error('Dibatalkan')), { once: true })),
    ]);
    const size = fs.statSync(dest).size;
    if (e.size && size !== e.size) throw new Error(`Unduhan MTProto tidak lengkap (${size} dari ${e.size} byte).`);
    return size;
  }

  // Kirim file besar (sampai 2GB) ke user lewat MTProto
  async function sendFile(userId, file, name, { caption, onProgress } = {}) {
    if (!client || !ready) throw new Error('MTProto belum aktif.');
    const e = peers.get(String(userId));
    if (!e) throw new Error('Sesi MTProto belum mengenal user ini (suruh user kirim /start lagi).');
    const { CustomFile } = require('telegram/client/uploads');
    const size = fs.statSync(file).size;
    await client.sendFile(e.p, {
      file: new CustomFile(name, size, file),
      caption, parseMode: 'html', forceDocument: true, workers: 4,
      progressCallback: (frac) => { if (onProgress) onProgress(Math.round(Number(frac) * size), size); },
    });
  }

  return { enabled, start, waitMessage, download, sendFile, get ready() { return ready; } };
}

module.exports = { createMtproto };
