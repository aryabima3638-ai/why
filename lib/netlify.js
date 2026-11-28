const fs = require('fs');
const { sleep } = require('./util');

const API = 'https://api.netlify.com/api/v1';
const MAX_ZIP = 300 * 1024 * 1024;

// Deploy hasil build web (ZIP) ke Netlify -> URL https://<nama>.netlify.app
function createNetlify(cfg) {
  const token = cfg.netlify?.token || '';
  const enabled = !!token && !token.startsWith('ISI_');
  const H = { Authorization: `Bearer ${token}`, 'User-Agent': 'flutter-sc-builder' };

  async function call(method, p, { json, body, type, signal } = {}) {
    const timeout = AbortSignal.timeout(300000);
    const sig = signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : timeout;
    const headers = { ...H };
    if (json) headers['Content-Type'] = 'application/json';
    if (type) headers['Content-Type'] = type;
    const res = await fetch(API + p, { method, headers, body: json ? JSON.stringify(json) : body, signal: sig });
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch {}
    return { status: res.status, json: j, text };
  }
  const fail = (r) => {
    if (r.status === 401) return new Error('Token Netlify tidak valid (401). Periksa netlify.token di setting.js.');
    if (r.status === 429) return new Error('Rate limit Netlify tercapai. Coba lagi beberapa menit.');
    return new Error(`Netlify error ${r.status}: ${String(r.json?.message || r.text).slice(0, 200)}`);
  };

  async function deploy(name, zipPath, siteId, signal) {
    if (!enabled) throw new Error('Netlify belum diatur. Isi netlify.token di setting.js.');
    const size = fs.statSync(zipPath).size;
    if (size > MAX_ZIP) throw new Error(`Hasil web ${(size / 1048576).toFixed(0)}MB terlalu besar untuk deploy ZIP Netlify (maks 300MB).`);

    let site = null;
    if (siteId) {
      const r = await call('GET', `/sites/${siteId}`, { signal });
      if (r.status === 200) site = r.json;
      else if (r.status !== 404) throw fail(r);
    }
    if (!site) {
      const r = await call('POST', '/sites', { json: { name }, signal });
      if (r.status === 422 || r.status === 409) throw new Error(`Nama "${name}" sudah dipakai di Netlify. Coba nama lain.`);
      if (r.status !== 200 && r.status !== 201) throw fail(r);
      site = r.json;
    }

    const d = await call('POST', `/sites/${site.id}/deploys`, { body: fs.readFileSync(zipPath), type: 'application/zip', signal });
    if (d.status !== 200 && d.status !== 201) throw fail(d);
    let dep = d.json;
    for (let i = 0; i < 60 && !['ready', 'error'].includes(dep.state); i++) {
      await sleep(3000);
      if (signal?.aborted) throw new Error('Dibatalkan');
      const r = await call('GET', `/deploys/${dep.id}`, { signal });
      if (r.status === 200) dep = r.json;
    }
    if (dep.state === 'error') throw new Error('Deploy Netlify gagal: ' + (dep.error_message || 'tidak diketahui'));
    return { siteId: site.id, url: site.ssl_url || site.url || `https://${name}.netlify.app`, ready: dep.state === 'ready' };
  }

  return { enabled, deploy };
}

module.exports = { createNetlify };
