# PLAN — E2E Live Userflow Testing (untuk agent eksekutor)

Tanggal diperbarui: 2026-11-09 · Branch target: `development` · HEAD saat handoff: `46073d7` · Eksekutor: agent dengan Ego Browser + terminal.

## 0. Peran & aturan mengikat

1. **Tugas Anda: MENGUJI dan MENCATAT — bukan memperbaiki.** Setiap kegagalan dicatat dengan bukti lengkap (format §4). Dilarang mengubah kode, validator, prompt, atau expected value agar test lulus.
2. **GUI-first**: alur pengguna melalui Ego Browser. Sebelum browser di sesi baru, jalankan `ego-browser skill` dan ikuti panduan versi terpasang. System action yang boleh dan wajib dicatat: (a) POST asesmen otomatis setelah ada bukti eligible; (b) pemeriksaan infra/n8n yang read-only. Jangan tulis nilai secret/password.
3. **Data**: database FULLY LOCAL (Supabase Docker di `127.0.0.1:54321`; cloud tidak tersentuh). Database lokal tidak kosong. Buat proyek baru via UI: **"E2E testing building smart"**. Jangan reuse atau hapus proyek lama `c9e49191-5f25-4682-85bb-7d8a4bbc8b76` dan riwayatnya. Jangan mengisi angka manual agar test lulus atau bulk-accept tanpa verifikasi sumber.
4. **Stop conditions**: HTTP 429/quota; app down; satu kegagalan baru pada upload/worker (500, 405, 408, `socket hang up`) atau status terminal tak terduga. Hentikan antrean, simpan bukti, dan jangan retry sebelum ada perubahan akar masalah. Tidak ada hard token cap; minimalkan panggilan dengan upload serial, tanpa duplikasi, dan catat penggunaan.
5. **Rahasia**: password hanya diketik ke UI; jangan simpan di plan, script, log, atau screenshot. Key dari `.env.local` tidak pernah di-print.
6. Login uji: `ibayganteng@gmail.com`; gunakan sesi browser yang sudah login atau minta password melalui handoff aman.

## 1. Pra-flight (semua wajib hijau sebelum Fase 1)

| # | Cek | Cara | Expected |
|---|---|---|---|
| P1 | Branch/worktree | `git branch --show-current` = `development`; catat HEAD dan tinjau file dirty/untracked. Snapshot handoff `46073d7`; pertahankan semua perubahan, jangan reset/clean/checkout | tercatat |
| P2 | Env | Pastikan `.env.local` memuat `XASS_EXTRACTION_MAX_GROUP_CHARACTERS=7000` dan `XASS_ASSESSMENT_SECRET`; cek presence saja, jangan print nilai | hijau |
| P3 | Regression evidence | Catatan terbaru setelah fix parser: `node --test tests/integration/phase6-document-parser.test.mjs` 34/34 dan `npm run build` lulus. Klaim 420/420 lebih lama; rerun test sempit hanya bila source berubah setelah catatan tersebut | lihat `report/exec-log.md` |
| P4 | App | `package.json` menetapkan `npm start` → `next start`; `:3000` merespons 200 dan bukan `next dev`. Jangan hidupkan dev server atau upload paralel. Jangan rebuild bila source tidak berubah | hijau |
| P4b | Supabase lokal | `docker ps` menunjukkan DB lokal healthy; REST lokal merespons 200 dari host dan n8n. Dari n8n, `SUPABASE_URL` harus menuju `host.docker.internal:54321`; tampilkan status saja, jangan key | hijau |
| P5 | n8n | Dari `workflows/n8n`, jalankan `docker compose --env-file .env --env-file ../../.env.local config --quiet`. Runtime harus memiliki URL app, secret asesmen, URL Supabase lokal, dan worker host gateway. Polling lokal memerlukan tidak ada Supabase Database Webhook aktif; jika ada hook/consumer lain, BLOCK dan laporkan—jangan reconfigure tanpa persetujuan user | hijau / BLOCKED |
| P6 | Proyek uji | Buat proyek baru via UI dan catat ID; database tidak kosong dan proyek lama berisi artefak uji | hijau |

Rujuk `report/exec-log.md` untuk bukti infra terbaru, status antrean, dan batas verifikasi. `failures.md`/`failures.json` menyimpan riwayat lama; jangan hapus atau menganggapnya hasil run baru.

### 1.1 Lingkungan lokal (fully local — cloud tidak dipakai)

| Layanan | Alamat | Keterangan |
|---|---|---|
| App (Next.js) | http://localhost:3000 | di-start dari branch `development` |
| Supabase API | http://127.0.0.1:54321 | Docker lokal (`supabase_db_XAss-Development`) |
| Supabase Studio | http://127.0.0.1:54323 | inspeksi DB bila perlu (read-only) |
| n8n | http://localhost:5678 | Polling + automatic assessment aktif. Workflow processing juga aktif, tetapi tidak ada Supabase Database Webhook terdaftar pada pemeriksaan 2026-11-09; verifikasi mode sebelum run |
| Mailpit | http://127.0.0.1:54324 | email lokal (konfirmasi dsb.) |

Login: `ibayganteng@gmail.com`; password hanya dari sesi login yang ada atau user melalui handoff aman. Jangan simpan di file atau bukti.
Dilarang menjalankan `supabase db push` / perintah apa pun yang menarget proyek cloud.

## 2. Oracle — expected outputs (jangan diubah)

Sumber: `demo-evidence-fixtures/smart-building-itb/expected-results.json` (oracle resmi) + verifikasi lokal 4 Nov. **Status yang boleh diberikan per asersi: `PASS / FAIL / BLOCKED / DATA GAP`** — DATA GAP berarti sistem jujur mengatakan tidak ada bukti (INI NILAI, bukan kegagalan). FAIL = angka salah, fabrikasi, atau kekosongan tanpa alasan.

| Bukti di-upload | Expected (dari oracle) |
|---|---|
| `KEGIATAN SMART BUILDING.xlsx` (baseline jadwal) | ±85 item; status klasifikasi "Schedule (Baseline Disetujui)"; 3 milestone baseline cocok: Administrative closeout, Kick-off, Project closeout |
| `01_Alarm_..._Weekly.xlsx` W4 | **Actual 12,50%** (Weekly Report!D7), cut-off 2026-10-09; planned/actual/variance W4 dari expected-results.json |
| `01_Alarm_..._Weekly.xlsx` W5 (upload kedua, nama sama — disengaja) | **Planned 18,13% · Actual 20,40% · Variance +2,27pp · RAG Green**; W4 tidak tertimpa (dokumen/periode terpisah) |
| `MoM_2026-10-09_Diskusi_Teknis.docx` W4 | ±19 item; action items dengan PIC & target terbaca |
| `Pengajuan Pembelian Hardware...xlsx` | Cost item Master Hardware; **GRAND TOTAL L33 = 1.309.670.793**; nilai literal HPS berformat E-notasi kini harus ter-normalisasi (fix /47) |
| `Perhitungan dari Spesifikasi Teknis...xlsx` | Kolom **HPS (Harga Perkiraan Sendiri)** = cue approved_baseline |

**Perilaku jujur yang DIHARAPKAN muncul (catat sebagai DATA GAP + stringnya — bukan FAIL):**
- Facts ditolak `does not numerically match the cited source` (kelemahan fidelitas numerik glm, terukur) → dokumen masuk `needs_review`
- Dokumen ber-cached-formula masuk `needs_review` dengan `formula_cache_review_required` (marker baru — pembuktian pertamanya live)
- Cost Pengajuan bisa 0 terbit: barisnya tanpa role cue (ambiguitas → gap by design). Cost Perhitungan (HPS) yang seharusnya terbit
- Variance/RAG hanya terhitung bila: baseline diterima reviewer + periode cocok + basis terbukti

## 3. Fase uji (eksekusi berurutan; setiap langkah catat)

### F1 — Ingress dokumen (menerima dokumen)
> Infra history: deadlock upload 40P01 ditangani migration `202611080001`; user melaporkan 5/5 upload berhasil. Server dev pernah wedged; `:3000` kini production (`next start`). Parser citation mismatch adalah bug logic terkonfirmasi yang sudah diperbaiki dan diuji—jangan menganggap semua kegagalan infra. Detail dan batas bukti ada di `report/exec-log.md`.
0. Buat proyek baru via UI; database lokal tidak kosong. Jangan reuse/hapus proyek lama atau retry batch lama.
1. Upload keenam fixture satu per satu: Pengajuan dahulu, W4 dan MoM berikutnya, lalu W5, Perhitungan, dan KEGIATAN terakhir. Tunggu dokumen sebelumnya mencapai status terminal sebelum mengirim berikutnya.
2. Untuk setiap dokumen, catat submission/batch ID, status upload, status job, attempt, jumlah item, error lengkap, dan execution ID n8n bila ada. Jangan lanjutkan antrean jika satu dokumen masih menggantung.
3. Bila muncul `document_extraction_limit_exceeded`, catat sebagai batas ukuran/grup input, bukan kegagalan infra; jangan menaikkan limit atau memecah fixture tanpa persetujuan user. Jangan retry massal.
4. **Expected**: setiap input mencapai `Selesai` atau `needs_review`; `Gagal` harus dihentikan, dicatat, dan di-root-cause sebelum retry.

### F2 — Validasi parsing dan metadata yang diperlukan
1. Periksa jumlah item, kutipan sumber, dan hasil per domain. Review hanya `needs_review`; setujui item hanya jika sumber mendukungnya.
2. Konfirmasi reporting period dan evidence role dari dokumen melalui UI; asesmen otomatis memerlukan metadata terkonfirmasi.
3. Catat seluruh string penolakan persis. Data tanpa bukti tetap `DATA GAP`, bukan angka yang diisi manual.

### F3 — Asesmen otomatis
1. Setelah ada observasi eligible dan metadata terkonfirmasi, biarkan schedule n8n berjalan atau gunakan POST yang diizinkan; catat status/counter, bukan nilai secret.
2. `ok: true` dengan `processed: 0` hanya membuktikan route/no-op, bukan asesmen proyek. Untuk PASS harus ada pekerjaan eligible yang diproses dan snapshot per cut-off tanpa kegagalan.
3. Verifikasi snapshot dan periodenya di UI sebelum membuka overview.

### F4 — Overview kesehatan proyek
1. Buka overview proyek TANPA membuat Tinjauan Assurance manual.
2. **Expected**: kartu kesehatan per domain menampilkan status dari snapshot otomatis; progress W4→W5 (12,50→20,40); **chart kosong harus ada penjelasan eksplisit**; cost/risk yang tidak terbukti tampil sebagai gap dengan alasan — bukan kosong tanpa keterangan.

> **Minimum scope sesi berikutnya: F1–F4.** F5–F7 tetap deferred kecuali user meminta; jangan menjalankannya sebagai bagian dari run minimum.

### F5 — Baseline acceptance + comparison (segmen app yang belum pernah diuji)
1. Terima baseline jadwal (KEGIATAN) via flow reviewer di aplikasi.
2. **Expected**: comparison W4→W5 muncul dengan variance +2,27pp dan RAG Green; bila kosong → catat alasan yang ditampilkan sistem (gate periode/basis = DATA GAP jujur; kosong TANPA alasan = FAIL).

### F6 — Draft report
1. Buat draft report satu klik dari overview.
2. **Expected**: draft berisi isi sesuai snapshot; gap dinyatakan jujur; tidak ada angka yang tidak dapat ditelusuri ke sumber.

### F7 — Konsistensi vs alur manual (regresi)
1. Buat SATU Tinjauan Assurance manual untuk W4 (cut-off 2026-10-09) seperti alur lama; jalankan analisis.
2. **Expected**: angka progress/cut-off konsisten dengan snapshot otomatis F3 (12,50%); perbedaan terjelaskan = catat; berbeda tanpa penjelasan = FAIL.

## 4. Protokol pencatatan kegagalan

> **Diagnostik sementara:** jika `upload/prepare` mengembalikan 500, catat `debugCode` persis di ledger. Nilainya bukan secret. Instrumentasi ini ditandai TEMPORARY dan harus direvert setelah E2E selesai.

Tulis ke `.scratch/e2e-live-userflow/report/failures.md` (dan akumulasi `failures.json`):

```json
{
  "id": "F2-03",
  "phase": "F2-extraction",
  "step": "review MoM W4",
  "expected": "risk snapshot dengan rating + PIC terbit",
  "actual": "0 risk snapshot; warning: '...'",
  "refusalString": "<string validator/parser persisnya>",
  "screenshot": "report/shot-f2-03.png",
  "timestamp": "ISO",
  "hypothesis": "clasifikasi: model | parser | validator | app | env | infra",
  "severity": "high|medium|low"
}
```

Aturan: screenshot tiap kegagalan; kutip pesan persis; satu kejadian = satu entri; bedakan hipotesis dari akar masalah terkonfirmasi. Jangan simpan password, token, atau screenshot yang menampilkannya. Catat keberhasilan ringkas di `report/exec-log.md`.

## 5. Deliverable akhir

`report/final-e2e-report.md` berisi: ringkasan status per fase (PASS/FAIL/BLOCKED/DATA GAP count), tabel oracle vs aktual per bukti, daftar lengkap failures.json, keputusan per pertanyaan besar — (1) dokumen diterima? (2) ekstraksi per domain? (3) overview muncul? (4) alur otomatis diterima sebagai default? — plus rekomendasi.

## 6. Ego Browser

- Di sesi baru, jalankan `ego-browser skill` sebelum browser action; ikuti output versi terpasang dan gunakan satu TaskSpace untuk seluruh userflow.
- Gunakan browser yang terlihat; setelah tiap aksi, baca ulang URL/snapshot dan verifikasi status sebelum lanjut. Jangan gunakan OpenCode Browse/Helium untuk run ini.
- Simpan screenshot kegagalan di `report/`; jangan capture credential fields atau secret.
- Navigasi yang diketahui: `/app/projects/<id-proyek>/{dashboard,documents,assurance}`. Ambil ID dari proyek baru yang dibuat di P6.
- Accordion metadata: “Metadata dokumen dan detail pembacaan” → “Periksa metadata”.
