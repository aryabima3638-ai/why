// ============================================================
//  FLUTTER SC BUILDER  -  index.js (menu utama)
// ============================================================
const fs = require('fs');
const path = require('path');
const { Telegraf } = require('telegraf');
const cfg = require('./setting');
const { Store } = require('./lib/db');
const { createPool } = require('./lib/servers');
const { createBuilder, MAINT_TEXT } = require('./lib/builder');
const { createMtproto } = require('./lib/mtproto');
const { createNetlify } = require('./lib/netlify');
const { createMediafire } = require('./lib/mediafire');
const { esc, fmtBytes, fmtDur, sleep } = require('./lib/util');

// ---------- cek konfigurasi ----------
const bad = [];
if (!cfg.botToken || cfg.botToken.startsWith('ISI_')) bad.push('botToken');
if (!cfg.owners.length || cfg.owners.includes(123456789)) bad.push('owners (telegram.js)');
if (!cfg.github.token || cfg.github.token.startsWith('ISI_')) bad.push('github.token');
if (cfg.github.owner.startsWith('ISI_') || cfg.github.repo.startsWith('ISI_')) bad.push('github.owner / github.repo');
if (bad.length) { console.error('❌ Isi dulu setting.js / telegram.js:', bad.join(', ')); process.exit(1); }
if (typeof fetch !== 'function') { console.error('❌ Butuh Node.js 18 ke atas. Ganti versi Node di panel.'); process.exit(1); }

const bot = new Telegraf(cfg.botToken, { telegram: { apiRoot: cfg.telegramApiRoot }, handlerTimeout: 600000 });
const db = new Store(cfg.dbFile, cfg);
const pool = createPool({ db, cfg, notify: (t) => notifyOwners(t) });
const mt = createMtproto(cfg);
const netlify = createNetlify(cfg);
const mf = createMediafire(cfg);
const builder = createBuilder({ tg: bot.telegram, db, cfg, pool, mt, netlify, mf });
const pending = new Map(); // userId -> { target, mode, at }

const isRoot = (id) => db.isRoot(id);
const roleOf = (id) => db.role(id);
const ROLE = { member: '👤 MEMBER', reseller: '💼 RESELLER', owner: '👑 OWNER' };
const b = (t, d) => ({ text: t, callback_data: d });
const WARN_ABOVE_MEMBER = '⚠️ <b>WARNING!</b>\nHanya role di atas member (RESELLER / OWNER) yang bisa memakai command ini!';
const WARN_OWNER = '⚠️ <b>WARNING!</b>\nHanya role OWNER yang bisa memakai command ini!';
const creditEmpty = () => `❌ <b>CREDIT ANDA SUDAH HABIS!!!</b>\nSILAHKAN BELI CREDIT/TUNGGU 1 HARI LAGI UNTUK MENDAPATKAN CREDIT ANDA KEMBALI\n\n👤 OWNER : ${esc(cfg.ownerUsername)}`;
const SITE_COST = cfg.siteCost || 2;
const creditShort = (uid, need) => (db.stub(uid).credits <= 0 ? creditEmpty()
  : `❌ <b>CREDIT TIDAK CUKUP!</b>\nFitur ini butuh <b>${need} credit</b>, saldo kamu <b>${esc(db.creditText(uid))}</b>.\nSILAHKAN BELI CREDIT ke ${esc(cfg.ownerUsername)} atau tukar kode di menu 🎟 Redeem Code.`);
const maintOn = () => !!db.d.settings.maintenance;
const newId = () => 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const userLink = (u) => (u.username ? `@${esc(u.username)}` : esc(u.name));

// ---------- kirim kartu (foto + caption) ----------
async function sendCard(chatId, text, rows) {
  const extra = { caption: text.slice(0, 1024), parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } };
  try {
    const cache = (db.d.settings.photoCache ||= {});
    const m = await bot.telegram.sendPhoto(chatId, cache[cfg.photoUrl] || cfg.photoUrl, extra);
    if (!cache[cfg.photoUrl] && m.photo?.length) { cache[cfg.photoUrl] = m.photo[m.photo.length - 1].file_id; db.save(); }
    return m;
  } catch (e) {
    return bot.telegram.sendMessage(chatId, text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } });
  }
}
// ganti isi kartu yang sedang tampil (caption jika foto, teks jika tidak)
async function screen(ctx, text, rows) {
  const m = ctx.callbackQuery?.message;
  const extra = { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } };
  try {
    if (m?.photo) await ctx.editMessageCaption(text.slice(0, 1024), extra);
    else if (m) await ctx.editMessageText(text, extra);
    else await sendCard(ctx.chat.id, text, rows);
  } catch (e) {
    if (!/not modified/i.test(e.message)) { await ctx.deleteMessage().catch(() => {}); await sendCard(ctx.chat.id, text, rows); }
  }
}
async function notifyChannel(text) {
  if (!cfg.channel.id) return;
  try {
    const cache = (db.d.settings.photoCache ||= {});
    await bot.telegram.sendPhoto(cfg.channel.id, cache[cfg.photoUrl] || cfg.photoUrl, { caption: text.slice(0, 1024), parse_mode: 'HTML' });
  } catch {
    await bot.telegram.sendMessage(cfg.channel.id, text, { parse_mode: 'HTML' }).catch((e) => console.error('[channel]', e.message));
  }
}

// ---------- channel ----------
async function isJoined(userId) {
  if (!cfg.channel.id) return true;
  const m = await bot.telegram.getChatMember(cfg.channel.id, userId);
  if (m.status === 'restricted') return m.is_member !== false;
  return ['creator', 'administrator', 'member'].includes(m.status);
}
const joinRows = () => [
  [{ text: '📢 Join Channel', url: cfg.channel.url }],
  [b('✅ Verifikasi', 'verify')],
];
const joinText = () => `🤖 <b>FLUTTER SC BUILDER</b>\n━━━━━━━━━━━━━━\nSelamat datang! Ubah project Flutter (ZIP) jadi <b>APK / Web</b> otomatis.\n\n⚠️ Untuk memakai bot, <b>wajib join channel</b> dulu, lalu tekan <b>Verifikasi</b>.`;

// ---------- menu ----------
function menuText(uid) {
  const u = db.stub(uid);
  return `🤖 <b>FLUTTER SC BUILDER</b>\n━━━━━━━━━━━━━━\n👤 Nama: <b>${esc(u.name)}</b>\n🆔 ID: <code>${u.id}</code>\n🎖 Role: <b>${ROLE[roleOf(uid)]}</b>\n💳 Credit: <b>${esc(db.creditText(uid))}</b>\n━━━━━━━━━━━━━━\n${maintOn() ? `🔧 <b>MAINTENANCE AKTIF</b>\n` : ''}Pilih menu di bawah 👇`;
}
function menuRows(uid) {
  const r = [
    [b('🌐 Build Web', 'b:web'), b('🐦 Build Flutter', 'b:flutter')],
    [b('💳 Credit Saya', 'credit'), b('👤 Profil', 'profile')],
    [b(`🌍 Web (URL) • ${SITE_COST} credit`, 'site'), b('🎟 Redeem Code', 'redeem')],
    [b('📜 Riwayat Build', 'history'), b('📊 Status Bot', 'status')],
    [{ text: '📢 Channel', url: cfg.channel.url }, b('ℹ️ Bantuan', 'help')],
  ];
  const role = roleOf(uid);
  if (role !== 'member') r.push([b('💼 Panel Reseller', 'reseller')]);
  if (role === 'owner') r.push([b('👑 Panel Owner', 'owner')]);
  return r;
}
const back = [[b('⬅️ Menu Utama', 'menu')]];
const sendMenu = (chatId, uid) => sendCard(chatId, menuText(uid), menuRows(uid));

// ---------- middleware ----------
bot.use(async (ctx, next) => {
  if (ctx.chat?.type !== 'private') return;
  if (ctx.from && !ctx.from.is_bot) db.ensure(ctx.from);
  return next();
});

// ---------- /start ----------
bot.start(async (ctx) => {
  const u = db.ensure(ctx.from);
  if (!u.startNotified) {
    u.startNotified = true; db.save();
    notifyChannel(`🆕 <b>USER MEMULAI BOT</b>\n━━━━━━━━━━━━━━\n👤 ${esc(u.name)} (${userLink(u)})\n🆔 <code>${u.id}</code>\n🕒 ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`);
  }
  let joined = u.verified;
  if (joined) { try { joined = await isJoined(ctx.from.id); } catch { joined = true; } }
  if (!joined) { u.verified = false; db.save(); return sendCard(ctx.chat.id, joinText(), joinRows()); }
  return sendMenu(ctx.chat.id, ctx.from.id);
});
bot.command('menu', async (ctx) => {
  const u = db.ensure(ctx.from);
  if (!u.verified) return sendCard(ctx.chat.id, joinText(), joinRows());
  return sendMenu(ctx.chat.id, ctx.from.id);
});
bot.command('id', (ctx) => ctx.reply(`🆔 ID kamu: ${ctx.from.id}`));

bot.action('verify', async (ctx) => {
  let ok;
  try { ok = await isJoined(ctx.from.id); }
  catch (e) {
    console.error('[verify]', e.message);
    await ctx.answerCbQuery('Bot gagal mengecek channel.', { show_alert: true }).catch(() => {});
    return ctx.reply('⚠️ Bot gagal mengecek keanggotaan channel. Pastikan <b>bot sudah jadi admin di channel</b> dan channel.id di setting.js benar. Hubungi owner ' + esc(cfg.ownerUsername), { parse_mode: 'HTML' });
  }
  if (!ok) return ctx.answerCbQuery('❌ Kamu belum join channel!', { show_alert: true }).catch(() => {});
  const u = db.ensure(ctx.from);
  const first = !u.verified;
  u.verified = true; db.save();
  await ctx.answerCbQuery('✅ Verifikasi berhasil!').catch(() => {});
  if (first) notifyChannel(`✅ <b>USER BARU TERVERIFIKASI</b>\n━━━━━━━━━━━━━━\n👤 ${esc(u.name)} (${userLink(u)})\n🆔 <code>${u.id}</code>\n🎖 Role: ${ROLE[roleOf(u.id)]}\n💳 Credit awal: ${cfg.freeCredits}\n🕒 ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`);
  await ctx.deleteMessage().catch(() => {});
  return sendMenu(ctx.chat.id, ctx.from.id);
});

// gerbang: wajib verified
const guard = (fn) => async (ctx) => {
  const u = db.ensure(ctx.from);
  if (!u.verified) { await ctx.answerCbQuery().catch(() => {}); return screen(ctx, joinText(), joinRows()); }
  try { return await fn(ctx, u); }
  finally { ctx.answerCbQuery().catch(() => {}); } // no-op jika handler sudah menjawab (mis. alert)
};
const ownerOnly = (fn) => guard(async (ctx, u) => {
  if (roleOf(u.id) !== 'owner') return ctx.answerCbQuery('Khusus OWNER!', { show_alert: true }).catch(() => {});
  return fn(ctx, u);
});

bot.action('menu', guard((ctx) => { pending.delete(ctx.from.id); return screen(ctx, menuText(ctx.from.id), menuRows(ctx.from.id)); }));

// ---------- build ----------
bot.action('b:flutter', guard((ctx) => screen(ctx, '🐦 <b>BUILD FLUTTER (APK)</b>\n━━━━━━━━━━━━━━\nPilih jenis build:\n\n🚀 <b>Release</b> — APK siap pakai, ukuran kecil\n🐞 <b>Debug</b> — untuk testing', [[b('🚀 Release', 'bm:apk:release'), b('🐞 Debug', 'bm:apk:debug')], [b('⬅️ Kembali', 'menu')]])));
bot.action('b:web', guard((ctx) => askZip(ctx, 'web', 'release')));
bot.action(/^bm:(apk):(release|debug)$/, guard((ctx) => askZip(ctx, ctx.match[1], ctx.match[2])));

async function askZip(ctx, target, mode) {
  if (maintOn() && !isRoot(ctx.from.id)) return screen(ctx, `🔧 <b>${MAINT_TEXT}</b>`, back);
  if (!db.hasCredit(ctx.from.id)) return screen(ctx, creditEmpty(), back);
  pending.set(ctx.from.id, { target, mode, at: Date.now() });
  const lim = cfg.localBotApi || mt.ready ? 'sampai 2GB' : 'maks 20MB';
  return screen(ctx, `📤 <b>KIRIM PROJECT</b>\n━━━━━━━━━━━━━━\nMode: <b>${target === 'web' ? '🌐 Web' : mode === 'debug' ? '🐞 APK Debug' : '🚀 APK Release'}</b>\n\n1️⃣ Kirim file <b>.zip</b> project Flutter (${lim} lewat Telegram)\n2️⃣ Untuk ZIP lebih besar (sampai <b>2GB</b>) kirim <b>link direct download</b> (http/https)\n\nBot menunggu 10 menit.`, [[b('❌ Batal', 'menu')]]);
}

async function accept(ctx, source) {
  const uid = ctx.from.id;
  const p = pending.get(uid);
  if (!p || Date.now() - p.at > 600000) { pending.delete(uid); return ctx.reply('Pilih menu <b>Build</b> dulu lewat /menu, baru kirim ZIP-nya.', { parse_mode: 'HTML' }); }
  if (['name', 'redeem'].includes(p.step)) return ctx.reply('Kirim dulu <b>teks</b> yang diminta (nama situs / kode), baru kirim ZIP-nya.', { parse_mode: 'HTML' });
  const need = p.site ? SITE_COST : 1;
  if (maintOn() && !isRoot(uid)) { pending.delete(uid); return ctx.reply(`🔧 ${MAINT_TEXT}`); }
  try { if (!(await isJoined(uid))) { db.d.users[uid].verified = false; db.save(); return sendCard(ctx.chat.id, joinText(), joinRows()); } } catch {}
  if (builder.userActive(uid)) return ctx.reply('⚠️ Kamu masih punya build yang berjalan. Tunggu selesai atau batalkan dulu.');
  if (!pool.usableCount()) return ctx.reply('⚠️ Semua server build sedang tidak aktif. Hubungi owner ' + cfg.ownerUsername);
  if (builder.count() >= pool.capacity()) return ctx.reply('⏳ Antrian build sedang penuh. Coba lagi 1–2 menit lagi.');
  if (!db.hasCredit(uid, need)) { pending.delete(uid); return ctx.reply(creditShort(uid, need), { parse_mode: 'HTML' }); }

  const msg = await ctx.reply('⏳ Menyiapkan build...');
  const job = { id: newId(), userId: uid, chatId: ctx.chat.id, msgId: msg.message_id, target: p.target, mode: p.mode, source, siteName: p.site ? p.name : undefined };
  if (!db.charge(job.id, uid, need)) return ctx.reply(creditShort(uid, need), { parse_mode: 'HTML' });
  pending.delete(uid);
  try { builder.start(job); }
  catch (e) { db.refund(job.id); console.error(e); return ctx.reply('❌ Gagal memulai build: ' + e.message + '\n💳 Credit dikembalikan.'); }
}

bot.on('document', async (ctx) => {
  const d = ctx.message.document;
  if (!pending.has(ctx.from.id)) return ctx.reply('Pilih menu <b>Build</b> dulu lewat /menu.', { parse_mode: 'HTML' });
  if (['name', 'redeem'].includes(pending.get(ctx.from.id).step)) return ctx.reply('Kirim dulu <b>teks</b> yang diminta (nama situs / kode), baru kirim ZIP-nya.', { parse_mode: 'HTML' });
  if (!/\.zip$/i.test(d.file_name || '') && !/zip/.test(d.mime_type || '')) return ctx.reply('❌ File harus berformat <b>.zip</b>', { parse_mode: 'HTML' });
  if (d.file_size > cfg.limits.maxZipBytes) return ctx.reply(`❌ ZIP ${fmtBytes(d.file_size)} melebihi batas ${fmtBytes(cfg.limits.maxZipBytes)}.`);
  if (d.file_size > 20 * 1024 * 1024 && !cfg.localBotApi) {
    if (!mt.ready) {
      return ctx.reply(`⚠️ ZIP ${fmtBytes(d.file_size)} terlalu besar untuk diunduh lewat Telegram Bot API (batas 20MB).

Kirim <b>link direct download</b> (sampai 2GB), atau minta owner mengisi <b>api_id/api_hash</b> di setting.js.`, { parse_mode: 'HTML' });
    }
    const key = `${ctx.from.id}:${ctx.message.message_id}`;
    if (!(await mt.waitMessage(key, 12000))) return ctx.reply('⚠️ Bot belum menerima file lewat jalur MTProto. Kirim ulang ZIP-nya, atau pakai link direct download.');
    return accept(ctx, { type: 'mt', key, size: d.file_size });
  }
  return accept(ctx, { type: 'tg', fileId: d.file_id, size: d.file_size });
});

bot.on('text', async (ctx, next) => {
  const t = ctx.message.text.trim();
  const p = pending.get(ctx.from.id);
  if (!p) return next();
  if (p.step === 'srv_add') { pending.delete(ctx.from.id); return doAddServer(ctx, t.split(/\s+/)); }
  if (p.step === 'redeem') { pending.delete(ctx.from.id); return doRedeem(ctx, t); }
  if (p.step === 'name') { // nama situs custom
    const name = t.toLowerCase().replace(/\s+/g, '-');
    if (!/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(name)) return ctx.reply('❌ Nama tidak valid. Pakai huruf kecil, angka, dan strip (-), 3–30 karakter, tidak diawali/diakhiri strip.\nContoh: toko-saya');
    const prev = db.d.sites[name];
    if (prev && prev.userId !== ctx.from.id && roleOf(ctx.from.id) !== 'owner') return ctx.reply('❌ Nama situs itu sudah dipakai user lain. Coba nama lain.');
    p.name = name; p.step = 'zip'; p.at = Date.now();
    const exists = prev ? '\n⚠️ Nama ini sudah ada — situs lama akan <b>diperbarui</b>.' : '';
    const guess = `https://${name}.netlify.app`;
    return ctx.reply(`✅ Nama situs: <b>${esc(name)}</b>\n🔗 <code>${esc(guess)}</code>${exists}\n\nSekarang kirim <b>ZIP project Flutter</b> (atau link direct download).`, { parse_mode: 'HTML' });
  }
  if (!/^https?:\/\/\S+$/i.test(t)) return ctx.reply('Kirim file ZIP atau link direct download (diawali http:// atau https://).');
  return accept(ctx, { type: 'url', url: t });
});

bot.action(/^cancel:(.+)$/, async (ctx) => {
  const job = builder.get(ctx.match[1]);
  if (!job) return ctx.answerCbQuery('Build sudah selesai.').catch(() => {});
  if (job.userId !== ctx.from.id && roleOf(ctx.from.id) !== 'owner') return ctx.answerCbQuery('Bukan build kamu!', { show_alert: true }).catch(() => {});
  builder.abort(job.id, 'user');
  return ctx.answerCbQuery('Membatalkan build...').catch(() => {});
});

// ---------- OWNER: ubah ke web (URL) dengan nama custom ----------
const siteRows = [[b('🆕 Buat / Perbarui Situs', 'site:new'), b('📋 Daftar Situs', 'site:list')], [b('⬅️ Menu Utama', 'menu')]];
bot.action('site', guard((ctx) => screen(ctx, `🌍 <b>UBAH KE WEB (URL)</b>\n━━━━━━━━━━━━━━\nProject Flutter (ZIP) → dibuild jadi <b>Flutter Web</b> → dipublish ke <b>Netlify</b> dengan nama yang kamu tentukan.\n\n1️⃣ Tentukan nama situs\n2️⃣ Kirim ZIP / link\n3️⃣ Dapat URL: <code>nama.netlify.app</code>\n\n💳 Biaya: <b>${SITE_COST} credit</b> per publish (reseller/owner gratis).\nNama yang sama = situs milikmu diperbarui.${netlify.enabled ? '' : '\n\n⚠️ <b>netlify.token belum diisi</b> di setting.js.'}`, siteRows)));
bot.action('site:new', guard((ctx) => {
  if (!netlify.enabled) return screen(ctx, '⚠️ <b>netlify.token belum diisi</b> di setting.js. Isi token Netlify lalu restart bot.', [[b('⬅️ Kembali', 'site')]]);
  if (maintOn() && !isRoot(ctx.from.id)) return screen(ctx, `🔧 <b>${MAINT_TEXT}</b>`, back);
  if (!db.hasCredit(ctx.from.id, SITE_COST)) return screen(ctx, creditShort(ctx.from.id, SITE_COST), back);
  pending.set(ctx.from.id, { target: 'web', mode: 'release', site: true, step: 'name', at: Date.now() });
  return screen(ctx, '✏️ <b>NAMA SITUS</b>\n━━━━━━━━━━━━━━\nKetik nama situs (huruf kecil, angka, strip; 3–30 karakter).\nContoh: <code>toko-saya</code>', [[b('❌ Batal', 'site')]]);
}));
bot.action('site:list', guard((ctx) => {
  const mine = roleOf(ctx.from.id) === 'owner' ? Object.entries(db.d.sites) : Object.entries(db.d.sites).filter(([, s]) => s.userId === ctx.from.id);
  const rows = mine.slice(-15).reverse().map(([n, s]) => `🌍 <b>${esc(n)}</b>\n<code>${esc(s.url)}</code>`);
  return screen(ctx, `📋 <b>DAFTAR SITUS</b>\n━━━━━━━━━━━━━━\n${rows.join('\n') || 'Belum ada situs.'}`.slice(0, 1000), [[b('⬅️ Kembali', 'site')]]);
}));

// ---------- REDEEM CODE ----------
const redeemFails = new Map(); // uid -> [timestamp gagal]
async function doRedeem(ctx, raw) {
  const uid = ctx.from.id;
  const u = db.ensure(ctx.from);
  if (!u.verified) return sendCard(ctx.chat.id, joinText(), joinRows());
  const fails = (redeemFails.get(uid) || []).filter((t) => Date.now() - t < 600000);
  if (fails.length >= 5) return ctx.reply('⏳ Terlalu banyak kode salah. Coba lagi 10 menit lagi.');
  if (db.unlimited(uid)) return ctx.reply('ℹ️ Role kamu sudah <b>UNLIMITED</b>, kode tidak perlu dipakai.', { parse_mode: 'HTML' });
  const code = String(raw || '').trim().toUpperCase();
  const r = /^[A-Z0-9-]{4,24}$/.test(code) ? db.redeem(code, uid) : { err: 'Format kode tidak valid.' };
  if (r.err) { fails.push(Date.now()); redeemFails.set(uid, fails); return ctx.reply('❌ ' + r.err); }
  redeemFails.delete(uid);
  return ctx.reply(`🎉 <b>REDEEM BERHASIL!</b>\n+${r.credits} credit\n💳 Saldo sekarang: <b>${r.total}</b>`, { parse_mode: 'HTML' });
}
bot.action('redeem', guard((ctx) => {
  pending.set(ctx.from.id, { step: 'redeem', at: Date.now() });
  return screen(ctx, '🎟 <b>REDEEM CODE</b>\n━━━━━━━━━━━━━━\nKetik kode dari owner/reseller di chat ini.\nContoh: <code>CR-AB12-CD34</code>\n\nAtau pakai: <code>/redeem KODE</code>', [[b('❌ Batal', 'menu')]]);
}));
bot.command('redeem', (ctx) => {
  pending.delete(ctx.from.id);
  const code = ctx.message.text.trim().split(/\s+/)[1];
  if (!code) return ctx.reply('Pakai: /redeem KODE');
  return doRedeem(ctx, code);
});

const genCode = () => {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = (n) => Array.from(require('crypto').randomBytes(n), (x) => A[x % A.length]).join('');
  return `CR-${pick(4)}-${pick(4)}`;
};
bot.command('gencode', (ctx) => {
  if (roleOf(ctx.from.id) !== 'owner') return ctx.reply(WARN_OWNER, { parse_mode: 'HTML' });
  const [, cS, mS, custom] = ctx.message.text.trim().split(/\s+/);
  const credits = Number(cS), maxUses = mS === undefined ? 1 : Number(mS);
  if (!Number.isInteger(credits) || credits < 1 || credits > 100000 || !Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100000) {
    return ctx.reply('Pakai: /gencode <credit> [maks_pemakaian=1] [KODE_CUSTOM]\nContoh: /gencode 10 5\nContoh custom: /gencode 20 100 PROMO2026');
  }
  let code = custom ? custom.toUpperCase() : genCode();
  if (!/^[A-Z0-9-]{4,24}$/.test(code)) return ctx.reply('❌ Kode custom hanya huruf/angka/strip, 4–24 karakter.');
  for (let i = 0; i < 5 && !custom && db.d.codes[code]; i++) code = genCode();
  if (!db.createCode(code, credits, maxUses, ctx.from.id)) return ctx.reply('❌ Kode itu sudah ada.');
  return ctx.reply(`🎟 <b>KODE DIBUAT</b>\n<code>${code}</code>\n💳 ${credits} credit • bisa dipakai ${maxUses}x (1x per user)\n\nUser menukar lewat menu 🎟 Redeem Code atau <code>/redeem ${code}</code>`, { parse_mode: 'HTML' });
});
bot.command('delcode', (ctx) => {
  if (roleOf(ctx.from.id) !== 'owner') return ctx.reply(WARN_OWNER, { parse_mode: 'HTML' });
  const code = (ctx.message.text.trim().split(/\s+/)[1] || '').toUpperCase();
  if (!code) return ctx.reply('Pakai: /delcode KODE');
  return ctx.reply(db.deleteCode(code) ? `✅ Kode ${code} dihapus.` : '❌ Kode tidak ditemukan.');
});
const codeList = () => {
  const rows = Object.entries(db.d.codes).slice(-20).reverse().map(([k, c]) => `<code>${k}</code> • ${c.credits}cr • ${c.used}/${c.maxUses}`);
  return `🎟 <b>DAFTAR KODE</b>\n━━━━━━━━━━━━━━\n${rows.join('\n') || 'Belum ada kode.'}\n\n/gencode credit [maks] [KODE]\n/delcode KODE`;
};
bot.command('codes', (ctx) => (roleOf(ctx.from.id) !== 'owner' ? ctx.reply(WARN_OWNER, { parse_mode: 'HTML' }) : ctx.reply(codeList(), { parse_mode: 'HTML' })));
bot.action('own:codes', ownerOnly((ctx) => screen(ctx, codeList().slice(0, 1000), [[b('⬅️ Panel Owner', 'owner')]])));

// ---------- OWNER: SERVER BUILD (tambah repo GitHub sebagai server) ----------
const ownerIds = () => [...new Set([...cfg.owners, ...Object.values(db.d.users).filter((u) => u.role === 'owner').map((u) => u.id)])];
function notifyOwners(text) { for (const id of ownerIds()) tryDm(id, text); }
const srvLine = (s) => `${pool.stateLabel(s)} <b>${esc(s.name)}</b>${s.primary ? ' <i>(utama)</i>' : ''} • beban ${pool.load(s)}/${s.capacity}`;
const srvBack = [[b('⬅️ Server Build', 'srv')]];

async function doAddServer(ctx, parts) {
  if (roleOf(ctx.from.id) !== 'owner') return ctx.reply(WARN_OWNER, { parse_mode: 'HTML' });
  const [token, repoS, branch] = parts;
  ctx.deleteMessage().catch(() => {}); // hapus pesan berisi token dari chat
  if (!token || !repoS || !/^[\w.-]+\/[\w.-]+$/.test(repoS) || !/^(gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}$/.test(token)) {
    return ctx.reply('❌ Format salah.\nPakai: <code>/addserver TOKEN owner/repo [branch]</code>\nToken = GitHub PAT (scope repo + workflow).', { parse_mode: 'HTML' });
  }
  const [owner, repo] = repoS.split('/');
  const wait = await ctx.reply('⏳ Menguji server & memasang workflow...');
  try {
    const r = await pool.add({ token, owner, repo, branch });
    return ctx.telegram.editMessageText(ctx.chat.id, wait.message_id, undefined, `✅ <b>Server ditambahkan</b>\n🖥 <code>${esc(r.server.name)}</code>\n🧩 build.yml: ${esc(r.workflow)}\n🔒 Repo: ${r.private ? 'private' : 'public'}\n\nKapasitas total sekarang: <b>${pool.capacity()}</b> build bersamaan.\n<i>Pesan berisi token sudah dihapus dari chat.</i>`, { parse_mode: 'HTML' });
  } catch (e) {
    return ctx.telegram.editMessageText(ctx.chat.id, wait.message_id, undefined, `❌ <b>Gagal menambah server</b>\n${esc(String(e.message).replace(token, '***')).slice(0, 400)}\n\nPastikan repo ada, minimal 1 commit, dan token punya scope <code>repo</code> + <code>workflow</code>.`, { parse_mode: 'HTML' });
  }
}
bot.action('srv', ownerOnly((ctx) => {
  pending.delete(ctx.from.id);
  const list = pool.all();
  return screen(ctx, `🖥 <b>SERVER BUILD</b>\n━━━━━━━━━━━━━━\n${list.map(srvLine).join('\n')}\n\nKapasitas: <b>${pool.capacity()}</b> build bersamaan.\nBuild dibagi ke server paling ringan; jika satu server error, build dipindah otomatis.`.slice(0, 1000),
    [[b('➕ Tambah Server', 'srv:new')], ...list.slice(0, 8).map((s) => [b('⚙️ ' + s.name.slice(0, 40), 'srv:m:' + s.id)]), [b('⬅️ Panel Owner', 'owner')]]);
}));
bot.action('srv:new', ownerOnly((ctx) => {
  pending.set(ctx.from.id, { step: 'srv_add', at: Date.now() });
  return screen(ctx, '➕ <b>TAMBAH SERVER</b>\n━━━━━━━━━━━━━━\nKirim satu pesan:\n<code>TOKEN owner/repo [branch]</code>\n\nContoh:\n<code>ghp_xxxxxxxx akun2/build-2 main</code>\n\n• Token: GitHub PAT scope <b>repo</b> + <b>workflow</b>\n• Repo: boleh private, minimal 1 commit\n• Pesan token otomatis dihapus bot', [[b('❌ Batal', 'srv')]]);
}));
bot.action(/^srv:m:(\w+)$/, ownerOnly((ctx) => {
  const s = pool.get(ctx.match[1]);
  if (!s) return screen(ctx, '❌ Server tidak ditemukan.', srvBack);
  const on = pool.stateLabel(s) !== '⚪ nonaktif';
  return screen(ctx, `⚙️ <b>${esc(s.name)}</b>\n${srvLine(s)}\n🆔 <code>${s.id}</code>`, [[b('🔄 Tes', 'srv:test:' + s.id), b(on ? '⏸ Nonaktifkan' : '▶️ Aktifkan', 'srv:tog:' + s.id)], ...(s.primary ? [] : [[b('🗑 Hapus', 'srv:del:' + s.id)]]), ...srvBack]);
}));
bot.action(/^srv:test:(\w+)$/, ownerOnly(async (ctx) => {
  const s = pool.get(ctx.match[1]);
  if (!s) return screen(ctx, '❌ Server tidak ditemukan.', srvBack);
  await ctx.answerCbQuery('⏳ Mengetes...').catch(() => {});
  try { const r = await pool.check(s); pool.markOk(s); return screen(ctx, `✅ <b>${esc(s.name)}</b> OK\nbuild.yml: ${esc(r.workflow)} • repo ${r.private ? 'private' : 'public'}`, [[b('⬅️ Kembali', 'srv:m:' + s.id)]]); }
  catch (e) { return screen(ctx, `❌ <b>${esc(s.name)}</b>\n${esc(e.message).slice(0, 300)}`, [[b('⬅️ Kembali', 'srv:m:' + s.id)]]); }
}));
bot.action(/^srv:tog:(\w+)$/, ownerOnly((ctx) => {
  const s = pool.get(ctx.match[1]);
  if (!s) return screen(ctx, '❌ Server tidak ditemukan.', srvBack);
  pool.setEnabled(s.id, pool.stateLabel(s) === '⚪ nonaktif');
  return screen(ctx, `${srvLine(s)}\nStatus diperbarui.`, [[b('⬅️ Kembali', 'srv:m:' + s.id)]]);
}));
bot.action(/^srv:del:(\w+)$/, ownerOnly((ctx) => screen(ctx, `🗑 Hapus server <b>${esc(pool.get(ctx.match[1])?.name || '?')}</b> dari bot?\n<i>(repo di GitHub tidak dihapus)</i>`, [[b('✅ Ya, hapus', 'srv:delok:' + ctx.match[1]), b('❌ Batal', 'srv:m:' + ctx.match[1])]])));
bot.action(/^srv:delok:(\w+)$/, ownerOnly((ctx) => screen(ctx, pool.remove(ctx.match[1]) ? '✅ Server dihapus.' : '❌ Tidak bisa dihapus (server utama / tidak ada).', srvBack)));

const ownerOnlyCmd = (fn) => (ctx) => (roleOf(ctx.from.id) !== 'owner' ? ctx.reply(WARN_OWNER, { parse_mode: 'HTML' }) : fn(ctx));
bot.command('addserver', (ctx) => doAddServer(ctx, ctx.message.text.trim().split(/\s+/).slice(1)));
bot.command('servers', ownerOnlyCmd((ctx) => ctx.reply(`🖥 <b>SERVER BUILD</b>\n${pool.all().map((s) => srvLine(s) + ` • <code>${s.id}</code>`).join('\n')}`, { parse_mode: 'HTML' })));
bot.command('delserver', ownerOnlyCmd((ctx) => { const id = ctx.message.text.trim().split(/\s+/)[1]; return ctx.reply(pool.remove(id) ? '✅ Server dihapus.' : '❌ Tidak ditemukan / server utama tidak bisa dihapus.'); }));
bot.command('testserver', ownerOnlyCmd(async (ctx) => {
  const s = pool.get(ctx.message.text.trim().split(/\s+/)[1] || 'main');
  if (!s) return ctx.reply('❌ Server tidak ditemukan. Lihat /servers');
  try { const r = await pool.check(s); pool.markOk(s); return ctx.reply(`✅ ${s.name} OK • build.yml ${r.workflow}`); } catch (e) { return ctx.reply('❌ ' + e.message); }
}));

// ---------- info ----------
bot.action('credit', guard((ctx) => {
  const role = roleOf(ctx.from.id);
  const note = role === 'member' ? `\n\nMember dapat <b>${cfg.freeCredits} credit gratis</b>. Setiap build memakai 1 credit. Jika habis, tunggu ${cfg.creditResetHours} jam atau beli ke ${esc(cfg.ownerUsername)}.` : '\n\nRole kamu: build <b>UNLIMITED</b> 🎉';
  return screen(ctx, `💳 <b>CREDIT SAYA</b>\n━━━━━━━━━━━━━━\nSaldo: <b>${esc(db.creditText(ctx.from.id))}</b>${note}`, back);
}));
bot.action('profile', guard((ctx, u) => screen(ctx, `👤 <b>PROFIL</b>\n━━━━━━━━━━━━━━\nNama: <b>${esc(u.name)}</b>\nUsername: ${u.username ? '@' + esc(u.username) : '-'}\nID: <code>${u.id}</code>\nRole: <b>${ROLE[roleOf(u.id)]}</b>\nCredit: <b>${esc(db.creditText(u.id))}</b>\nTotal build sukses: <b>${u.builds || 0}</b>\nBergabung: ${new Date(u.joinedAt).toLocaleDateString('id-ID')}`, back)));
bot.action('history', guard((ctx) => {
  const h = db.d.history.filter((x) => x.userId === ctx.from.id).slice(-8).reverse();
  const lines = h.map((x) => `${x.state === 'success' ? '✅' : x.state === 'failed' ? '❌' : '🚫'} ${x.target === 'web' ? 'Web' : 'APK ' + x.mode} • ${fmtDur(x.dur)} • ${new Date(x.at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`);
  return screen(ctx, `📜 <b>RIWAYAT BUILD</b>\n━━━━━━━━━━━━━━\n${lines.join('\n') || 'Belum ada build.'}`, back);
}));
bot.action('status', guard((ctx) => screen(ctx, `📊 <b>STATUS BOT</b>\n━━━━━━━━━━━━━━\nStatus: ${maintOn() ? '🔧 MAINTENANCE' : '🟢 ONLINE'}\nBuild berjalan: <b>${builder.count()} / ${pool.capacity()}</b>
Server aktif: <b>${pool.usableCount()} / ${pool.all().length}</b>\nUptime: ${fmtDur(process.uptime() * 1000)}\nMesin build: GitHub Actions (ubuntu-latest)\nLink hasil: ${mf.enabled ? 'MediaFire ✅' : 'Telegram'}\nFlutter: ${esc(cfg.flutterVersion)}`, back)));
bot.action('help', guard((ctx) => screen(ctx, `ℹ️ <b>BANTUAN</b>\n━━━━━━━━━━━━━━\n1. Menu <b>Build Flutter</b> → Release/Debug (APK)\n2. Menu <b>Build Web</b> → hasil ZIP web\n3. Kirim ZIP project (atau link direct sampai 2GB)\n4. Tunggu progres, hasil dikirim otomatis\n\nJika gagal, bot kirim <b>penyebab + log lengkap</b>.\nCommand: /menu /id /cancel\nOwner: ${esc(cfg.ownerUsername)}`, back)));
bot.command('cancel', (ctx) => { pending.delete(ctx.from.id); return ctx.reply('✅ Dibatalkan.'); });

// ---------- panel reseller & owner ----------
bot.action('reseller', guard((ctx) => {
  if (roleOf(ctx.from.id) === 'member') return ctx.answerCbQuery('Khusus RESELLER/OWNER!', { show_alert: true }).catch(() => {});
  return screen(ctx, `💼 <b>PANEL RESELLER</b>\n━━━━━━━━━━━━━━\nBuild UNLIMITED + jual credit.\n\n<code>/addcredit ID_USER [jumlah]</code>\nTambah credit user (default ${cfg.defaultAddCredit}, maks ${cfg.resellerMaxPerCommand}/command).\n\nUser harus pernah /start bot agar menerima notifikasi.`, back);
}));

const ownerRows = () => [
  [b(maintOn() ? '🟢 Matikan Maintenance' : '🔧 Nyalakan Maintenance', 'own:maint')],
  [b('📊 Statistik', 'own:stats'), b('👥 Daftar User', 'own:users')],
  [b('🎟 Kelola Code', 'own:codes'), b('🖥 Server Build', 'srv')],
  [b('🧹 Bersihkan GitHub', 'own:sweep')],
  [b('📣 Cara Broadcast', 'own:bc')],
  [b('⬅️ Menu Utama', 'menu')],
];
const ownerText = () => `👑 <b>PANEL OWNER</b>\n━━━━━━━━━━━━━━\nMaintenance: ${maintOn() ? '🔧 <b>AKTIF</b>' : '🟢 mati'}\nBuild berjalan: ${builder.count()}\n\n<b>Command:</b>\n/addcredit ID [jumlah]\n/address ID — jadikan RESELLER\n/addowner ID — jadikan OWNER\n/delreseller ID\n/gencode credit [maks] [KODE]\n/delcode KODE • /codes\n/addserver TOKEN owner/repo [branch]\n/servers • /delserver ID • /testserver ID\n/maintenance on|off\n/broadcast teks`;
bot.action('owner', ownerOnly((ctx) => screen(ctx, ownerText(), ownerRows())));

async function setMaintenance(ctx, on) {
  if (!isRoot(ctx.from.id)) return false; // hanya ID di telegram.js
  db.d.settings.maintenance = on;
  db.d.settings.maintenanceBy = ctx.from.id;
  db.d.settings.maintenanceAt = Date.now();
  db.save();
  return on ? builder.abortAll('maintenance') : 0;
}
bot.action('own:maint', ownerOnly(async (ctx) => {
  if (!isRoot(ctx.from.id)) return ctx.answerCbQuery('Maintenance hanya untuk owner utama (telegram.js).', { show_alert: true }).catch(() => {});
  const n = await setMaintenance(ctx, !maintOn());
  await screen(ctx, ownerText() + (maintOn() ? `\n\n🔧 Maintenance <b>DINYALAKAN</b>. ${n} build aktif dihentikan & credit dikembalikan.` : '\n\n🟢 Maintenance <b>DIMATIKAN</b>.'), ownerRows());
}));
bot.command('maintenance', async (ctx) => {
  if (!isRoot(ctx.from.id)) return ctx.reply(WARN_OWNER, { parse_mode: 'HTML' });
  const a = (ctx.message.text.split(/\s+/)[1] || '').toLowerCase();
  if (!['on', 'off'].includes(a)) return ctx.reply('Pakai: /maintenance on  atau  /maintenance off');
  const n = await setMaintenance(ctx, a === 'on');
  return ctx.reply(a === 'on' ? `🔧 Maintenance AKTIF. ${n} build dihentikan.` : '🟢 Maintenance dimatikan.');
});
bot.action('own:stats', ownerOnly((ctx) => {
  const us = Object.values(db.d.users);
  const c = (r) => us.filter((u) => roleOf(u.id) === r).length;
  const h = db.d.history;
  return screen(ctx, `📊 <b>STATISTIK</b>\n━━━━━━━━━━━━━━\nTotal user: <b>${us.length}</b>\nTerverifikasi: ${us.filter((u) => u.verified).length}\nMember: ${c('member')} • Reseller: ${c('reseller')} • Owner: ${c('owner')}\n\nBuild (500 terakhir): ${h.length}\n✅ ${h.filter((x) => x.state === 'success').length} • ❌ ${h.filter((x) => x.state === 'failed').length} • 🚫 ${h.filter((x) => x.state === 'aborted').length}\nBuild berjalan: ${builder.count()}`, [[b('⬅️ Panel Owner', 'owner')]]);
}));
bot.action('own:users', ownerOnly(async (ctx) => {
  const us = Object.values(db.d.users).slice(-25).reverse();
  const t = us.map((u) => `${ROLE[roleOf(u.id)].split(' ')[0]} <code>${u.id}</code> ${esc(u.name)} • 💳${u.role === 'member' ? u.credits : '∞'}`).join('\n');
  await ctx.reply(`👥 <b>25 USER TERBARU</b>\n${t || '-'}`, { parse_mode: 'HTML' });
}));
bot.action('own:sweep', ownerOnly(async (ctx) => {
  let t;
  try {
    let n = 0;
    for (const s of pool.all()) n += await s.gh.sweep(0, builder.activeTags()).catch(() => 0);
    t = `🧹 ${n} release lama dihapus dari ${pool.all().length} server.`;
  } catch (e) { t = '❌ ' + e.message; }
  await ctx.reply(t);
}));
bot.action('own:bc', ownerOnly((ctx) => ctx.reply('📣 Pakai: /broadcast teks pesan kamu')));

bot.command('broadcast', async (ctx) => {
  if (roleOf(ctx.from.id) !== 'owner') return ctx.reply(WARN_OWNER, { parse_mode: 'HTML' });
  const text = ctx.message.text.replace(/^\/broadcast(@\w+)?\s*/i, '').trim();
  if (!text) return ctx.reply('Pakai: /broadcast teks pesan');
  const ids = Object.values(db.d.users).filter((u) => u.verified).map((u) => u.id);
  await ctx.reply(`📣 Mengirim ke ${ids.length} user...`);
  let ok = 0;
  for (const id of ids) { try { await bot.telegram.sendMessage(id, `📣 <b>PENGUMUMAN</b>\n\n${esc(text)}`, { parse_mode: 'HTML' }); ok++; } catch {} await sleep(60); }
  return ctx.reply(`✅ Terkirim ${ok}/${ids.length}`);
});

// ---------- command role & credit ----------
const parseId = (s) => (/^\d{5,15}$/.test(s || '') ? Number(s) : null);
const tryDm = (id, text) => bot.telegram.sendMessage(id, text, { parse_mode: 'HTML' }).catch(() => {});

bot.command('addcredit', async (ctx) => {
  if (roleOf(ctx.from.id) === 'member') return ctx.reply(WARN_ABOVE_MEMBER, { parse_mode: 'HTML' });
  const [, idS, nS] = ctx.message.text.trim().split(/\s+/);
  const id = parseId(idS);
  if (!id) return ctx.reply('Pakai: /addcredit <ID user Telegram> [jumlah]\nContoh: /addcredit 123456789 10');
  let n = nS === undefined ? cfg.defaultAddCredit : Number(nS);
  if (!Number.isInteger(n) || n < 1) return ctx.reply('❌ Jumlah credit harus angka bulat ≥ 1.');
  if (roleOf(ctx.from.id) === 'reseller' && n > cfg.resellerMaxPerCommand) return ctx.reply(`❌ Reseller maksimal ${cfg.resellerMaxPerCommand} credit per command.`);
  if (n > 100000) return ctx.reply('❌ Jumlah terlalu besar.');
  const total = db.addCredit(id, n);
  tryDm(id, `🎁 Kamu mendapat <b>+${n} credit</b> dari ${esc(ctx.from.first_name || 'admin')}.\n💳 Saldo sekarang: <b>${total}</b>`);
  return ctx.reply(`✅ Berhasil menambah <b>${n} credit</b> ke <code>${id}</code>.\nSaldo user: ${total}`, { parse_mode: 'HTML' });
});
bot.command('address', async (ctx) => {
  if (roleOf(ctx.from.id) !== 'owner') return ctx.reply(WARN_OWNER, { parse_mode: 'HTML' });
  const id = parseId(ctx.message.text.trim().split(/\s+/)[1]);
  if (!id) return ctx.reply('Pakai: /address <ID user Telegram>');
  if (roleOf(id) === 'owner') return ctx.reply('ℹ️ User itu sudah OWNER.');
  db.setRole(id, 'reseller');
  tryDm(id, '🎉 Selamat! Role kamu naik menjadi <b>💼 RESELLER</b>.\nBuild UNLIMITED + bisa /addcredit. Ketik /menu');
  return ctx.reply(`✅ <code>${id}</code> sekarang <b>RESELLER</b>.`, { parse_mode: 'HTML' });
});
bot.command('delreseller', async (ctx) => {
  if (roleOf(ctx.from.id) !== 'owner') return ctx.reply(WARN_OWNER, { parse_mode: 'HTML' });
  const id = parseId(ctx.message.text.trim().split(/\s+/)[1]);
  if (!id) return ctx.reply('Pakai: /delreseller <ID user Telegram>');
  if (roleOf(id) !== 'reseller') return ctx.reply('ℹ️ User itu bukan reseller.');
  db.setRole(id, 'member');
  return ctx.reply(`✅ <code>${id}</code> dikembalikan menjadi MEMBER.`, { parse_mode: 'HTML' });
});
bot.command('addowner', async (ctx) => {
  if (roleOf(ctx.from.id) !== 'owner') return ctx.reply(WARN_OWNER, { parse_mode: 'HTML' });
  const id = parseId(ctx.message.text.trim().split(/\s+/)[1]);
  if (!id) return ctx.reply('Pakai: /addowner <ID user Telegram>');
  db.setRole(id, 'owner');
  tryDm(id, '👑 Kamu sekarang <b>OWNER</b> bot ini. Ketik /menu');
  return ctx.reply(`✅ <code>${id}</code> sekarang <b>OWNER</b>.\n<i>Catatan: maintenance tetap hanya untuk ID di telegram.js.</i>`, { parse_mode: 'HTML' });
});

bot.catch((e, ctx) => console.error(`[bot error] ${ctx?.updateType}:`, e.message));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));

// ---------- start ----------
(async () => {
  // pulihkan credit job yang terputus karena restart/crash
  const stale = Object.keys(db.d.active);
  for (const id of stale) {
    const uid = db.d.active[id].userId;
    if (db.refund(id)) tryDm(uid, '♻️ Bot sempat restart saat build kamu berjalan. <b>Credit sudah dikembalikan</b>, silakan build ulang.');
  }
  mt.start().catch((e) => console.error('[MTProto] ❌ gagal login:', e.message));
  for (const s of pool.all()) {
    try { console.log(`[GitHub] ${s.name} build.yml`, await s.gh.ensureWorkflow()); }
    catch (e) { console.error(`[GitHub] ❌ ${s.name}:`, e.message); }
  }
  const sweepOld = () => pool.all().forEach((s) => s.gh.sweep(cfg.retainHours, builder.activeTags()).catch((e) => console.error('[sweep]', s.name, e.message)));
  sweepOld(); setInterval(sweepOld, 3600e3);
  setInterval(() => { for (const [k, v] of pending) if (Date.now() - v.at > 600000) pending.delete(k); }, 60e3);

  bot.launch({ dropPendingUpdates: true }, () => console.log('✅ Bot aktif sebagai @' + bot.botInfo.username)).catch((e) => { console.error('❌ Gagal start bot:', e.message); process.exit(1); });
})();

let stopping = false;
async function shutdown(sig) {
  if (stopping) return; stopping = true;
  console.log(`\n${sig}: menghentikan bot...`);
  builder.abortAll('shutdown');
  await sleep(2500);
  db.flush();
  try { bot.stop(sig); } catch {}
  process.exit(0);
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
