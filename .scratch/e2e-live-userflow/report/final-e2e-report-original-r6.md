# E2E live R6 — DOKUMEN ASLI, concurrency 4

Tanggal: 2026-11-11 (UTC) · Project: `E2E Original R6 Concurrency 4` (`8a6efca0-1223-469e-b84d-c2f44ca4e7a8`) · DB lokal `127.0.0.1:54321`.

## Putusan: HONEST-GAP

Enam nilai W5 tersimpan tepat di DB dan tampil pada Overview tanpa teks validator Inggris mentah. Namun snapshot terbaru berstatus `partial` (`coverage_complete=false`), domain anggaran/jadwal/risiko masih “Perlu bukti tambahan”, dan tidak ada verdict kesehatan proyek agregat. Progress table menyatakan aturan RAG proyek belum disetujui; UI tidak mengklaim status sehat.

## Setup dan integritas sumber

- Branch `development`, HEAD `45c01205c67e3139c4f175a332ca7a731fcc777c`; `next start` pada `:3000`, respons pre-flight `200`; hanya DB Supabase lokal.
- Model `glm-5.3-flash`. `.env.local` ternyata tidak memuat `XASS_PROVIDER_CONCURRENCY`; file tidak diubah. Proses server dijalankan dengan override runtime `XASS_PROVIDER_CONCURRENCY=4`, sehingga konfigurasi efektif run ini adalah 4.
- Upload satu per satu sesuai urutan SB01 → SB02 → SB03 → KEGIATAN. Semua metadata reviewer tersimpan: tiga weekly role `current`, periode `2026-10-16`; KEGIATAN role `baseline`, tanggal/periode `2026-09-18`.
- Hash SHA-256 sebelum/sesudah run sama; dokumen asli tidak diubah:
  - SB01: `ee26921e0ef9b02366ee89d0b583bea0842280f2016bf1cf0293dcb49cf6c9c5`
  - SB02: `e2390ed6391dd11926e749282df130c68db1d75093c708b2b2c2772fd0f33b91`
  - SB03: `96437950e89edb383dc9cb30e6f1dd7bc727b1f815704ec530e7bb270c25dcf7`
  - KEGIATAN: `7513a46fbabe6b4058ee5985b0d654834bb1f3351b93e2be2be5a4ac5640e771`

## S1 — durasi dan hasil ekstraksi

Durasi dihitung dari klik unggah sampai `ai_jobs.completed_at`. `Group attempts` adalah jumlah `document_extraction_groups.attempt_count`; setiap `ai_jobs.attempt_count=1`. Semua dokumen berakhir `needs_review`.

| Dokumen | Upload → terminal (UTC) | Durasi | Grup ok / parsial / gagal (total) | Percobaan grup / job | Terminal 429 / 5xx / timeout |
|---|---|---:|---:|---:|---:|
| SB01 — ALARM KEBENCANAAN | 07:42:46.914 → 07:50:56.096 | 8m09.182s | 14 / 0 / 14 (28) | 41 / 1 | 0 / 0 / 0 |
| SB02 — KAMERA PENGAWAS | 08:00:54.852 → 08:11:07.756 | 10m12.904s | 10 / 0 / 14 (24) | 38 / 1 | 0 / 0 / 0 |
| SB03 — KONTROL AKSES | 08:18:45.699 → 08:26:27.538 | 7m41.839s | 6 / 0 / 12 (18) | 31 / 1 | 0 / 0 / 0 |
| KEGIATAN SMART BUILDING | 08:32:49.549 → 08:55:52.067 | 23m02.518s | 6 / 0 / 25 (31) | 57 / 1 | 0 / 0 / 0 |

Total: 101 grup, 36 ok, 0 parsial, 65 gagal, 167 percobaan grup. KEGIATAN tidak mengalami 429 beruntun; tidak ada retry manual. Klasifikasi 429/5xx/timeout memakai pesan/kode terminal yang tersimpan di grup; semuanya 0. Pesan grup yang diperiksa mencakup penolakan validator (nilai/citation/scope/tanggal). Pencarian `500` generik sempat cocok dengan validator “at most 500 characters”; itu bukan HTTP 5xx. DB tidak merekam transient provider retry yang kemudian sukses, jadi jumlah HTTP request aktual tidak tersedia.

| Perbandingan run-2 | R6 | Run-2 | Perubahan |
|---|---:|---:|---:|
| SB01 | 8m09.182s | 16m01.551s | 7m52.369s lebih cepat (49.1%) |
| KEGIATAN | 23m02.518s | 1h01m52.138s | 38m49.620s lebih cepat (62.8%) |

Run-2 tidak menyediakan pembanding SB02/SB03.

## S2 — oracle W5 dan sitasi DB

Semua baris `assurance_observations` adalah `domain=progress`, `period_label=W5`, `as_of_date=2026-10-16`. Toleransi nilai: 0.

| Dokumen | Planned DB / sel | Actual DB / sel | Sumber sitasi |
|---|---:|---:|---|
| SB01 — ALARM KEBENCANAAN | 18.13% / `C8` | 20.4% / `D8` | `Weekly Report!A8:M8`, chunk 26 |
| SB02 — KAMERA PENGAWAS | 14.25% / `C8` | 6% / `D8` | `Weekly Report!A8:M8`, chunk 22 |
| SB03 — KONTROL AKSES | 17.25% / `C8` | 8% / `D8` | `Weekly Report!A8:M8`, chunk 22 |

Enam observasi tersimpan dengan `measure_kind` actual/planned dan `raw_value` yang sama persis dengan sumber. Pemeriksaan kunci per dokumen+periode+tanggal+jenis ukur menemukan 0 grup W5 dengan nilai berbeda. Array progress dan computed statuses pada snapshot juga berisi 0 marker `conflicting_observations`. Skema snapshot tidak memiliki kolom hitungan konflik khusus; angka nol di atas berasal dari pemeriksaan isi snapshot/observasi, bukan kolom khusus.

## S3 — snapshot

- Cut-off `2026-10-16`, generation 4, snapshot `8f55de11-d667-4100-95f3-154ca65fa2be`, status `partial`, diterbitkan `2026-11-11 09:00:13.175Z`.
- `source_count=4`: tiga sumber `current` (SB01–SB03) dan satu `baseline` (KEGIATAN); keempatnya ada di `source_versions` dengan `document-parser/25`.
- `coverage_complete=false`. Cakupan budget/risk baseline menandai `ambiguous_conflicting` karena interpretasi kandidat KEGIATAN; cakupan domain lain juga belum lengkap. Ini bukan `conflicting_observations`, tetapi menjelaskan status snapshot parsial dan kesenjangan yang tetap muncul di UI.

## S4 — Overview

URL: `http://localhost:3000/app/projects/8a6efca0-1223-469e-b84d-c2f44ca4e7a8/dashboard?assessment=2026-10-16`.

Screenshot: `.scratch/e2e-live-userflow/report/shot-original-r6-overview.png`.

Tabel “Perbandingan progres antar dokumen” menampilkan tiga baris W5 dengan `18.13/20.4`, `14.25/6`, dan `17.25/8`, tanggal `16 Oktober 2026`, serta selisih `+2.27`, `−8.25`, dan `−9.25 pp`. Pemeriksaan teks halaman tidak menemukan `Source chunks`, `assurance_observations.`, `was excluded because`, `coverage gap`, atau string validator mentah berbahasa Inggris. Anggaran, Jadwal, dan Risiko masing-masing menjelaskan “Perlu bukti tambahan”; progres menampilkan “Aturan RAG proyek belum disetujui”. Belum ada satu status kesehatan proyek agregat.

## Lease, batas pengukuran, dan perubahan

- `ai_jobs.error_code/error_message` dan `document_extraction_groups.last_error` untuk project ini: 0 `not_owned`/lease-ownership errors. Log container n8n pada interval run kosong; stdout service Next tidak tersedia lewat `proc://`, jadi log worker langsung tidak dapat diperiksa.
- Token per dokumen dan jumlah retry HTTP yang pulih tidak tersedia di `document_extraction_groups.result` atau `ai_jobs.metadata`; tidak diestimasi. S5/S7 tidak dijalankan ulang pada R6. Suite penuh tidak dijalankan sesuai instruksi.
- Tidak ada perubahan kode, `.env.local`, validator, atau dokumen asli; tidak ada commit/push. Artefak R6 yang dibuat: screenshot, laporan ini, dan append pada `report/exec-log.md`.
