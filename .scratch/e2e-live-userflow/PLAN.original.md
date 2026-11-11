# E2E Plan — Skenario DOKUMEN ASLI (v1)

Tujuan: dengan dokumen asli (bukan fixture), Overview proyek menampilkan status kesehatan + perbandingan antar-subsistem pada satu cut-off (W5 = 2026-10-16). Bukan time-series (file asli hanya punya W5 per subsistem).

## 0. Aturan (sama dengan PLAN.md v2, ringkas)
- DB lokal saja (`127.0.0.1:54321`); jangan `supabase db push`/cloud. Jangan cetak/simpan password (login `ibayganteng@gmail.com`, password diketik lewat UI oleh user).
- Server wajib `next start` (bukan `next dev`). Upload satu per satu, tidak paralel.
- Jangan ubah nilai oracle / melonggarkan validator angka atau sitasi. Tidak ada angka manual / bulk-accept tanpa verifikasi.
- Worktree kotor dipertahankan (tanpa reset/clean/checkout). Proyek BARU, jangan pakai proyek 89ea311b (berisi fixture + snapshot 2026-10-01 basi).

## 1. Pre-flight (dikerjakan 2026-11-10, hasil)
| # | Item | Status |
|---|------|--------|
| P1 | Suite integrasi | **421/421 lulus** (sebelumnya 6 gagal) |
| P2 | Akar masalah 6 tes gagal | Regresi parser v24 (commit 00f6a6b): kutipan model (teks ringkas) tak lagi substring teks kanonis → 0 observasi progres. Diperbaiki di `document-extraction.ts` (`SourceCitation.model_excerpt`; validator menerima kutipan teks-ringkas lalu menyimpan teks kanonis; titik derivasi deterministik memakai `.text`). Tes usang di `evidence-provenance.test.mjs` disesuaikan (invarian sitasi-di-chunk; helper `alarmRowFields` membuang anotasi `[...]`). |
| P3 | Fix B1 (tanggal penuh), B8 (FK supersede), trim excerpt | sudah ada, lulus |
| P4 | 22 workbook asli parse OK | ya; actual W5 terbaca: SB01 20.4, SB02 6, SB03 8, SB04 5.1, SB06 13, SB09 10.2 |
| P5 | **WAJIB sebelum test**: `npm run build` lalu restart `next start` (kode worker berubah) dan pastikan n8n `Document Processing` aktif | belum dijalankan |
| P6 | `graphify update .` | selesai |
| P7 | **Akar S1-ORIG-01 (run 2026-11-09)**: satu error jaringan (`UND_ERR_SOCKET`, koneksi keep-alive basi) / 5xx pada `requestModel` langsung menggagalkan grup, grup lain ditunda, dokumen `failed`. Perbaikan: retry berbatas (`XASS_LLM_TRANSIENT_RETRIES`=2, backoff `XASS_LLM_RETRY_BASE_MS`=2000; tanpa retry untuk timeout, 429, ownership). Uji live KEGIATAN asli: 178 request OK, 5 error jaringan ter-retry, hasil `completed` (sebelumnya `failed`). Tes baru ditambahkan; suite 422/422. **Wajib build ulang + restart `next start` sebelum run ulang.** |

## 2. Set file (minimal token)
Proyek baru "SB Asli". Urutan upload:
1. `DOKUMEN ASLI/KEGIATAN SMART BUILDING.xlsx` — role **baseline**, periode 2026-09-18.
2. `Pemantau Project/1. ALARM KEBENCANAAN/01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx` (yang 44 chunk, BUKAN `(1)`) — role current, periode **2026-10-16**.
3. `.../2. KAMERA PENGAWAS/02_Kamera_Pengawas_Subcontractor_Weekly.xlsx` — current, 2026-10-16.
4. `.../3. KONTROL AKSES/03_Kontrol_Akses_Subcontractor_Weekly.xlsx` — current, 2026-10-16.
5. (opsional, bila token longgar) SB04 `04_Kelistrikan_Subcontractor_Weekly.xlsx`, SB06 `06_Pengondisian_Udara_...`, SB09 `09_Pengelolaan_Sampah_...`.

Dilewati dengan sengaja: file kedua per subsistem (`(1)`, `Elisa`, `Pengawasan`, `Pengkondisian`, dll.) = template hampir kosong salah judul "PENGELOLAAN UTILITAS" → **uji negatif** (lihat S5), bukan jalur utama; `Progres X.xlsx` = tabel WBS kecil (S6). MoM asli (1,9 MB) tidak diukur biayanya → di luar run ini; bila perlu pakai MoM fixture per-rapat.

## 3. Nilai yang diharapkan (dari file asli, W5)
| Subsistem | Actual W5 | Sumber |
|-----------|-----------|--------|
| SB01 Alarm | 20.4% (planned 18.13%, variance +2.27) | baris `Week: W5` sheet Weekly Report |
| SB02 Kamera | 6% | idem |
| SB03 Kontrol Akses | 8% | idem |
| (opsional) SB04 5.1, SB06 13, SB09 10.2 | | |
Planned SB02/SB03 dibaca dari file, jangan diasumsikan. Cut-off semua = 2026-10-16.

## 4. Skenario
- **S1 Upload+parse**: 4 file selesai `needs_review`/`completed`, tanpa job macet >10 mnt; log n8n tanpa `invalid fact citation`.
- **S2 Progres**: tiap subsistem punya observasi progres `actual` bernilai persis tabel §3 (cek DB `assurance_observations`), sitasi menunjuk sel `Actual %`.
- **S3 Reviewer**: lewat UI "Periksa metadata" isi periode (tanggal penuh) + role; simpan tanpa error. Assessment otomatis (maks ~5 mnt) → snapshot cut-off 2026-10-16.
- **S4 Overview (inti)**: tampil (a) status kesehatan/RAG per subsistem, (b) perbandingan antar-subsistem pada W5 (actual vs planned/baseline), (c) angka yang sama dengan §3. Bila fakta tak terverifikasi → pesan "belum cukup bukti" singkat dalam Bahasa Indonesia, bukan string validator mentah.
- **S5 Negatif**: upload satu file template kosong; harapan: ditandai minim bukti, tidak menghasilkan angka progres palsu.
- **S6 (opsional)**: `Progres Air Bersih.xlsx` — tabel WBS kecil terbaca atau ditandai tak terbaca, tanpa angka karangan.
- **S7 Ulang assessment**: ubah periode salah satu dokumen → re-assess berhasil (regresi B8).

## 5. Gate
- G1 suite 421/421 sebelum mulai (cek ulang setelah build).
- G2 S2 cocok 100% dengan §3 (toleransi 0).
- G3 S4: minimal status kesehatan + 1 perbandingan antar-subsistem terlihat tanpa scroll berlebih.
- G4 nol angka tanpa sitasi; nol string validator mentah di Overview.
- Hasil: USEFUL (G2–G4 lulus) / HONEST-GAP (data terbatas tapi dinyatakan jujur) / FAIL.

## 6. Risiko diketahui (belum diperbaiki)
- B2 halaman `/trends` masih placeholder → perbandingan antar-waktu tidak mungkin; hanya antar-subsistem.
- B3/B4: sel formula tanpa cache (Gantt, PM Summary KEGIATAN) memicu peringatan `formula_result_unavailable`/grup `failed` dan retry berbiaya; KEGIATAN 50 chunk mendekati batas MAX_GROUPS=64 tidak (aman) tapi lama.
- B5 HPS 0 cost observation; B6 ringkasan eksekutif sering invalid; UI Overview belum didesain ulang (opsi 2).
- Fallback Gemini belum terbukti aktif.
- Tidak ada W4 asli (kecuali SB07 `W4=14` di template) → tidak ada delta W4→W5 pada run ini; jalankan fixture terpisah untuk itu.
