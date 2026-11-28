const fs = require('fs');
const https = require('https');
const crypto = require('crypto');
const { sleep } = require('./util');

const BASE = 'https://www.mediafire.com/api/1.5/';

// Upload hasil build ke MediaFire lewat API resmi (get_session_token + upload/simple + poll_upload).
function createMediafire(cfg) {
  const c = cfg.mediafire || {};
  const enabled = !!(c.email && c.password && c.appId) && !String(c.email).startsWith('ISI_');
  let session = null, sessAt = 0;

  async function jget(p, params) {
    const u = new URL(BASE + p);
    for (const [k, v] of Object.entries({ ...params, response_format: 'json' })) u.searchParams.set(k, v);
    const r = await fetch(u, { signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => null);
    const x = j && j.response;
    if (!x || x.result !== 'Success') throw new Error(`MediaFire: ${x?.message || x?.error || 'respons tidak valid'}`);
    return x;
  }

  async function token(force) {
    if (!force && session && Date.now() - sessAt < 8 * 60e3) return session;
    const sig = crypto.createHash('sha1').update(`${c.email}${c.password}${c.appId}${c.apiKey || ''}`).digest('hex');
    const x = await jget('user/get_session_token.php', { email: c.email, password: c.password, application_id: c.appId, signature: sig });
    session = x.session_token; sessAt = Date.now();
    return session;
  }

  const sha256 = (file) => new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });

  function putFile(url, file, headers, onProgress, signal) {
    return new Promise((resolve, reject) => {
      const size = fs.statSync(file).size;
      const req = https.request(new URL(url), { method: 'POST', headers: { ...headers, 'Content-Length': size } }, (res) => {
        const ch = [];
        res.on('data', (d) => ch.push(d));
        res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(ch).toString())); } catch { reject(new Error('Respons upload MediaFire tidak valid')); } });
      });
      req.on('error', reject);
      req.setTimeout(180000, () => req.destroy(new Error('Timeout upload ke MediaFire')));
      if (signal) {
        const onAbort = () => req.destroy(new Error('Dibatalkan'));
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const rs = fs.createReadStream(file);
      let sent = 0;
      rs.on('data', (d) => { sent += d.length; if (onProgress) onProgress(sent, size); });
      rs.on('error', reject);
      rs.pipe(req);
    });
  }

  // return: link download (string)
  async function upload(file, name, { onProgress, signal } = {}) {
    if (!enabled) throw new Error('MediaFire belum diatur di setting.js');
    const size = fs.statSync(file).size;
    const hash = await sha256(file);
    let out;
    for (let attempt = 0; attempt < 2; attempt++) {
      const st = await token(attempt > 0);
      const q = new URLSearchParams({ session_token: st, response_format: 'json', action_on_duplicate: 'keep' });
      if (c.folderKey) q.set('folder_key', c.folderKey);
      out = await putFile(`${BASE}upload/simple.php?${q}`, file, {
        'Content-Type': 'application/octet-stream',
        'x-filename': encodeURIComponent(name),
        'x-filesize': String(size),
        'x-filehash': hash,
      }, onProgress, signal);
      if (out?.response?.result === 'Success' && out.response.doupload?.key) break;
      if (attempt === 1 || !/session|token/i.test(String(out?.response?.message || ''))) {
        throw new Error(`MediaFire: ${out?.response?.message || 'upload ditolak'}`);
      }
    }
    const key = out.response.doupload.key;

    let quick = null;
    for (let i = 0; i < 90 && !quick; i++) {
      if (signal?.aborted) throw new Error('Dibatalkan');
      const x = await jget('upload/poll_upload.php', { key });
      const d = x.doupload || {};
      const fe = String(d.fileerror ?? '0');
      if (fe !== '0' && fe !== '') throw new Error(`MediaFire menolak file (kode ${fe}): ${d.description || ''}`);
      if (String(d.status) === '99' && d.quickkey) quick = d.quickkey; else await sleep(2000);
    }
    if (!quick) throw new Error('MediaFire belum selesai memproses file (timeout).');

    try {
      const x = await jget('file/get_links.php', { session_token: await token(), quick_key: quick, link_type: 'normal_download' });
      const l = x.links?.[0]?.normal_download;
      if (l) return l;
    } catch {}
    return `https://www.mediafire.com/file/${quick}/${encodeURIComponent(name)}/file`;
  }

  return { enabled, upload };
}

module.exports = { createMediafire };
