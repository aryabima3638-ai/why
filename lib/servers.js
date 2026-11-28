const crypto = require('crypto');
const { createGithub } = require('./github');

// Pool server build. Satu "server" = satu repo GitHub (+ token) yang menjalankan Actions.
// Server utama dari setting.js (id "main") + server tambahan yang ditambah owner lewat bot.
function createPool({ db, cfg, notify }) {
  const cap = Number(cfg.perServerConcurrent) || 3;
  const active = new Map(); // id -> jumlah job berjalan
  const extras = new Map(); // id -> server

  const mk = (rec) => ({
    id: rec.id, name: `${rec.owner}/${rec.repo}`, primary: false, capacity: cap, rec,
    gh: createGithub({ ...cfg, github: { token: rec.token, owner: rec.owner, repo: rec.repo, branch: rec.branch || 'main', workflow: 'build.yml' } }),
  });
  const primary = { id: 'main', name: `${cfg.github.owner}/${cfg.github.repo}`, primary: true, capacity: cap, gh: createGithub(cfg) };

  db.d.servers ||= {};
  db.d.settings.primaryServer ||= { enabled: true, downUntil: 0, fails: 0 };
  for (const rec of Object.values(db.d.servers)) extras.set(rec.id, mk(rec));

  const st = (s) => (s.primary ? db.d.settings.primaryServer : s.rec);
  const all = () => [primary, ...extras.values()];
  const usable = (s) => st(s).enabled !== false && (st(s).downUntil || 0) < Date.now();
  const load = (s) => active.get(s.id) || 0;

  // pilih server yang bisa dipakai dengan beban paling ringan
  function pick(exclude = new Set()) {
    const c = all().filter((s) => usable(s) && !exclude.has(s.id) && load(s) < s.capacity);
    if (!c.length) return null;
    c.sort((a, b) => load(a) / a.capacity - load(b) / b.capacity || Math.random() - 0.5);
    return c[0];
  }
  const capacity = () => all().filter(usable).reduce((n, s) => n + s.capacity, 0);
  const usableCount = () => all().filter(usable).length;
  const acquire = (s) => active.set(s.id, load(s) + 1);
  const release = (s) => active.set(s.id, Math.max(0, load(s) - 1));
  const markOk = (s) => { const x = st(s); if (x.fails || x.downUntil) { x.fails = 0; x.downUntil = 0; db.save(); } };
  function markFail(s, err) {
    const x = st(s);
    x.fails = (x.fails || 0) + 1;
    const hard = [401, 403, 404].includes(err?.status);
    if (hard || x.fails >= 3) {
      x.downUntil = Date.now() + 10 * 60e3;
      x.fails = 0;
      if (notify) notify(`⚠️ <b>Server build bermasalah:</b> <code>${s.name}</code>\n${String(err?.message || err).slice(0, 300)}\nDinonaktifkan sementara 10 menit; build dialihkan ke server lain.`);
    }
    db.save();
  }

  async function check(s) { // tes koneksi + pasang workflow
    const repo = await s.gh.api('GET', `/repos/${s.name}`);
    if (repo.permissions && repo.permissions.push === false) throw new Error('Token tidak punya akses tulis (push) ke repo ini.');
    const wf = await s.gh.ensureWorkflow();
    return { private: !!repo.private, workflow: wf };
  }

  async function add({ token, owner, repo, branch }) {
    if (all().some((s) => s.name.toLowerCase() === `${owner}/${repo}`.toLowerCase())) throw new Error('Server dengan repo itu sudah ada.');
    const rec = { id: 's' + crypto.randomBytes(3).toString('hex'), token, owner, repo, branch: branch || 'main', enabled: true, fails: 0, downUntil: 0, addedAt: Date.now() };
    const s = mk(rec);
    const info = await check(s); // gagal = tidak disimpan
    db.d.servers[rec.id] = rec;
    extras.set(rec.id, s);
    db.save();
    return { server: s, ...info };
  }
  function remove(id) {
    if (id === 'main' || !extras.has(id)) return false;
    delete db.d.servers[id]; extras.delete(id); db.save();
    return true;
  }
  function setEnabled(id, on) {
    const s = all().find((x) => x.id === id);
    if (!s) return null;
    st(s).enabled = on; st(s).downUntil = 0; st(s).fails = 0; db.save();
    return s;
  }
  const get = (id) => all().find((s) => s.id === id) || null;
  const secrets = () => [cfg.github.token, ...[...extras.values()].map((s) => s.rec.token)].filter(Boolean);
  const stateLabel = (s) => (st(s).enabled === false ? '⚪ nonaktif' : (st(s).downUntil || 0) > Date.now() ? '🔴 bermasalah' : '🟢 aktif');

  return { all, get, pick, capacity, usableCount, acquire, release, markOk, markFail, check, add, remove, setEnabled, secrets, stateLabel, load, primary };
}

module.exports = { createPool };
