# 🤖 Flutter SC Builder (Telegram → APK / Web)

Bot Telegram yang menerima ZIP project Flutter lalu membuild **APK (Release/Debug)** atau **Web**.
Bot berjalan di **panel (Pterodactyl)**, proses compile dikerjakan **GitHub Actions (ubuntu-latest)**.

> Panel hanya menjalankan bot (ringan). Flutter/Android SDK TIDAK perlu ada di panel.

## Alur kerja
`ZIP (file/link, s/d 2GB)` → validasi aman → upload ke **GitHub Release** (asset maks 2GB) → workflow build → hasil APK/ZIP diambil → dikirim ke user → release & file sementara dihapus.

## File
| File | Fungsi |
|---|---|
| `index.js` | Menu utama, role, credit, maintenance, command |
| `package.json` | Dependency & `npm start` untuk panel |
| `telegram.js` | **ID owner Telegram** (hanya ID ini yang boleh maintenance) |
| `setting.js` | Token bot, foto URL, channel, GitHub, limit |
| `lib/builder.js` | Siklus job, progres nyata, log error, refund, anti-stuck |
| `lib/github.js` | Release, upload 2GB, dispatch, polling Actions |
| `lib/mtproto.js` | Unduh ZIP besar via MTProto (api_id/api_hash) |
| `lib/mediafire.js` | Upload hasil build ke MediaFire → link |
| `lib/netlify.js` | Deploy situs web ke Netlify |
| `lib/servers.js` | Pool server build (banyak repo GitHub, failover) |
| `lib/zip.js` | Validasi ZIP (zip-slip, symlink, enkripsi, ukuran) |
| `lib/db.js` | Database JSON atomik (user, role, credit) |
| `.github/workflows/build.yml` | Workflow build (di-push otomatis ke repo oleh bot) |

## Instalasi
1. **Buat bot** di @BotFather → salin token.
2. **Buat channel**, jadikan bot **admin** channel.
3. **Buat repo GitHub** (boleh private) dan isi minimal 1 commit (mis. README).
4. **Buat token GitHub**: Classic PAT scope `repo` + `workflow` (atau fine-grained: Contents, Actions, Workflows = Read & Write).
5. Edit **`telegram.js`** → ID Telegram owner. Edit **`setting.js`** → token bot, `photoUrl`, `channel`, `github`.
6. Upload semua file ke panel. Egg **Node.js 18 atau lebih baru**. Startup: `npm install && node index.js` (atau `npm start`).
7. Saat start, bot otomatis memasang/memperbarui `build.yml` di repo. Cek log: `[GitHub] build.yml dibuat`.

## Role & Command
| Role | Hak |
|---|---|
| 👤 Member | Semua fitur build, **5 credit gratis**; habis → reset 24 jam |
| 💼 Reseller | Build **unlimited** + `/addcredit` |
| 👑 Owner | Semua + `/address`, `/addowner`, maintenance, broadcast |

- `/addcredit ID [jumlah]` — reseller & owner (default 5; reseller maks 100/command)
- `/address ID` — owner: naikkan member → reseller
- `/addowner ID` — owner: jadikan owner
- `/gencode`, `/codes`, `/delcode`, `/redeem`
- `/delreseller ID`, `/broadcast teks`, `/maintenance on|off`, `/id`, `/menu`, `/cancel`
- User biasa yang memakai command terlarang mendapat teks **WARNING**.

## Maintenance
Dinyalakan dari **Panel Owner** atau `/maintenance on` — **hanya ID di `telegram.js`**. Semua build yang sedang jalan dihentikan (run GitHub dibatalkan), credit dikembalikan, user melihat:
`MAAF BOT SEDANG DITUTUP OLEH OWNER DIKARENAKAN ADA SEDIKIT MASALAH`
Build baru ditolak sampai maintenance dimatikan.

## 🔗 Link MediaFire otomatis
Setelah build selesai, hasil (APK / ZIP web) otomatis di-upload ke **MediaFire** dan dikirim sebagai **link** + tombol ⬇️ Download. Bila hasil kecil, file juga tetap dikirim langsung di Telegram; bila besar (> batas Telegram), user menerima link saja.
- Isi `mediafire.email`, `mediafire.password`, `mediafire.appId` (+ `apiKey` jika ada, + `folderKey` opsional) di `setting.js`. Kosongkan/biarkan `ISI_...` untuk menonaktifkan.
- Jika upload MediaFire gagal: file tetap dikirim lewat Telegram (atau link GitHub jika terlalu besar) disertai alasan gagalnya.
- Password hanya dipakai di panel kamu dan otomatis disamarkan dari pesan error/log.

## 🖥 Server Build (khusus OWNER)
Satu **server** = satu repo GitHub + token yang menjalankan Actions. Server utama diisi di `setting.js`; owner bisa **menambah server lain** langsung dari bot, jadi build berjalan lebih banyak sekaligus dan tidak bergantung pada satu akun.
- Tambah: Panel Owner → 🖥 Server Build → ➕ Tambah Server, kirim `TOKEN owner/repo [branch]` (atau `/addserver TOKEN owner/repo [branch]`). Bot menguji akses tulis, memasang `build.yml`, dan **menghapus pesan berisi token**.
- Token: GitHub PAT scope `repo` + `workflow`. Repo boleh private, minimal 1 commit.
- Kelola: 🔄 Tes, ⏸/▶️ Nonaktifkan/Aktifkan, 🗑 Hapus (server utama hanya bisa dinonaktifkan). Command: `/servers`, `/testserver ID`, `/delserver ID`.
- **Bagi beban otomatis** ke server paling ringan (`perServerConcurrent` build per server; kapasitas total = jumlah server aktif × angka itu).
- **Failover**: jika upload/dispatch ke satu server gagal (token mati, rate limit, dll), build otomatis pindah ke server lain; server bermasalah dinonaktifkan 10 menit dan owner diberi tahu lewat DM. Jika semua server gagal, credit dikembalikan.
- Token server tambahan disimpan di `data/db.json` pada panel (sama seperti token di `setting.js`), dan disamarkan dari semua pesan/log.

## ZIP besar (sampai 2GB)
- **Upload langsung di Telegram** (butuh `api_id` + `api_hash`): isi `mtproto.apiId` & `mtproto.apiHash` di `setting.js` (ambil di https://my.telegram.org). Bot login lewat MTProto (GramJS) untuk **mengunduh ZIP besar** dan juga **mengirim hasil build besar langsung ke user** (APK debug > 49MB, dll) tanpa link GitHub.
- **Link direct download** (http/https): sampai ~2GB, tanpa setup tambahan.
- Tanpa `api_id/api_hash`, Bot API biasa hanya bisa mengunduh **20MB** dan mengirim **50MB** (tetap bisa pakai link / MediaFire).
- Fallback terakhir untuk hasil besar: link MediaFire (jika diaktifkan), lalu link GitHub (hanya bisa dibuka jika repo public).

## Catatan ZIP
- Folder pembungkus di awal ZIP otomatis dibuang; project dipindah ke base.
- **Symlink** bawaan Flutter (`linux/flutter/ephemeral/.plugin_symlinks`, `ios/.symlinks`, dll) tidak lagi membuat ZIP ditolak: bot mengabaikannya, dan workflow membuang symlink yang menunjuk ke luar project.

## Versi Flutter
Satu versi untuk semua build, diatur di `setting.js` → `flutterVersion` (default `3.38.x`; isi `latest` untuk stable terbaru). Tidak ada fallback ke versi lain; retry otomatis hanya untuk jaringan, R8, minSdk, dan validasi Gradle.

## Jika build gagal
Bot mengirim: tahap yang gagal, **penyebab (potongan error Gradle/Flutter)**, dan file **log lengkap** (4000 baris terakhir). Token disamarkan otomatis. Credit dikembalikan (atur `refundOnBuildError`).

## Troubleshooting
| Gejala | Solusi |
|---|---|
| `401 Bad credentials` | Token GitHub salah / kedaluwarsa |
| `404` saat dispatch | Repo kosong, nama repo salah, atau token tanpa scope `workflow` |
| Verifikasi gagal | Bot belum admin di channel / `channel.id` salah |
| Workflow tidak muncul | Aktifkan Actions di repo (Settings → Actions) |
| `Gradle` / `compileSdk` error | Lihat log; sering karena dependency project lama vs Flutter stable terbaru |
| Bot tidak jalan | Pastikan Node ≥ 18 dan `npm install` sukses |
