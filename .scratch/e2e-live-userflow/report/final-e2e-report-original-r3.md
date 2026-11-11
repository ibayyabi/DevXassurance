# Laporan E2E live dokumen asli — R3

**Hasil: FAIL (gate S2/S4).** Seluruh job mencapai status terminal dan tidak ada angka W5 actual/planned yang diterima; namun ketiga subsistem tidak memiliki observasi W5 `actual`/`planned`, dan Overview tidak menampilkan perbandingan atau verdict kesehatan proyek. UI menampilkan teks validator Inggris yang panjang. Tidak ada angka oracle yang diubah, item ekstraksi yang diterima manual, validator yang dilonggarkan, atau kode yang diubah.

- Proyek baru: `SB Asli R3`, ID `1a45ba75-c72c-45be-9900-2806672253cf`.
- Database yang disentuh hanya Supabase lokal. `.env.local` tidak diubah; password tidak diketik atau disimpan; tidak ada manual retry atau trigger assessment.
- Pre-flight: `node --test tests/integration/*.test.mjs` **423/423**; `next start` di `:3000` HTTP 200; DB lokal, Docker, dan tiga workflow n8n aktif. Query execution DB n8n setelah 13:00 UTC tidak menemukan execution `Supabase Document Processing` atau payload `invalid fact citation`; ini bukan bukti bahwa workflow pemrosesan berjalan. Error grup terlihat sebagai validator exclusions di DB aplikasi.

## Hasil S1–S7

| Skenario | Hasil | Bukti |
|---|---|---|
| S1 Upload + parse | **PASS** | Empat dokumen utama diunggah serial, seluruhnya terminal `needs_review`; tidak ada job yang dibiarkan macet. Grup gagal berisi warning/validator exclusions; tidak ada retry manual. Durasi dan grup ada di tabel di bawah. |
| S2 W5 progress | **FAIL** | Tidak ada baris `progress` berjenis `actual` atau `planned`, juga tidak ada tanggal/periode W5 pada ketiga dokumen mingguan. Lihat perbandingan DB vs oracle. |
| S3 Reviewer + assessment | **PASS** | SB01–SB03 disimpan sebagai `current`, periode `2026-10-16`; KEGIATAN sebagai `baseline`, periode `2026-09-18`. Tanggal dokumen dan item ekstraksi tidak dikonfirmasi. Assessment otomatis W5 gen4 dan baseline gen1 terbit `partial`; tidak ada trigger manual. |
| S4 Overview | **FAIL** | Snapshot W5 gen4 menampilkan domain `Perlu bukti tambahan`, tetapi tidak ada verdict kesehatan proyek atau perbandingan actual/planned antar-subsistem. Penjelasan memuat string validator Inggris dan daftar source-chunk yang panjang. Screenshot: `.scratch/e2e-live-userflow/report/shot-original-r3-overview.png`. |
| S5 Template negatif | **PASS, dengan caveat** | Dokumen mencapai `needs_review`; tidak ada W5 actual/planned atau angka yang dikarang. Namun template yang salah judul itu berisi delapan nilai `% Complete = 0.0` yang diterbitkan sebagai progress `unspecified`, tanpa tanggal. Semuanya bersumber dari `Workplan & Gantt!J5:J12`, bukan W5 actual. |
| S6 Air Bersih | **Tidak dijalankan** | Opsional menurut rencana dan di luar jalur utama run ini. |
| S7 Ulang assessment | **PASS** | Periode SB01 diubah `2026-10-16` → `2026-10-17`. Job otomatis cutoff `2026-10-17` gen1 berhasil pada attempt 1; snapshot `partial` terbit `15:45:13.180 UTC`. W5 gen4 tetap `partial`; tidak ada assessment manual. |

## Nilai W5: file asli vs DB lokal

| Subsistem | Oracle actual | Oracle planned | DB W5 actual | DB W5 planned | Progress lain yang tersimpan (bukan W5) |
|---|---:|---:|---|---|---|
| SB01 — Alarm Kebencanaan | 20.4% | 18.13% | **Tidak ada** | **Tidak ada** | `unspecified`: 80%, 95%, 80% dari `Workplan & Gantt`, chunks 5/7/9; tanggal kosong. |
| SB02 — Kamera Pengawas | 6% | 14.25% | **Tidak ada** | **Tidak ada** | `unspecified`: 100% dari `Workplan & Gantt`, chunk 5; tanggal kosong. |
| SB03 — Kontrol Akses | 8% | 17.25% | **Tidak ada** | **Tidak ada** | `unspecified`: 100% dari `Workplan & Gantt`, chunk 5; tanggal kosong. |

Toleransi 0 tidak terpenuhi: tidak ada nilai actual/planned W5 di DB yang dapat dibandingkan dengan oracle. Nilai `unspecified` di atas bukan pengganti nilai W5.

## SB03 chunk 22: satu panggilan live dan validator produksi

- Satu panggilan tanpa retry (`retries=0`) ke `glm-5.3-flash` mengembalikan HTTP 200. File raw: `report/chunk22-live-response-r3.json`. Pemakaian probe: 5,766 prompt + 2,209 completion = **7,975 token** (295 reasoning).
- Baris sumber W5 (`Weekly Report`, row 8) berisi cut-off `2026-10-16`, Planned `17.25%`, Actual `8%`. Model menghasilkan fakta bertipe `issue`, bukan progress observation:
  - `original_value="Actual %: 8%"`; `extracted_text="W5 actual progress 8% against planned 17.25%; variance and RAG formula caches are empty."`
  - `original_value="Planned %: 17.25%"`; `extracted_text="W5 planned progress is 17.25% at cut-off date 2026-10-16."`
- Interpretasi sheet tetap `ambiguous`; nilai kandidat tidak dinormalisasi, period kosong, dan response tidak memiliki field `assurance_observations`. Ini membuktikan model membaca angka, bukan bahwa validator menerima angka.
- Grup produksi SB03 index 12 / chunk 22 berstatus `failed`, `attempt_count=2`, `result=NULL`. Validator menolak `facts[0]`, `[1]`, `[4]` karena `original_value` tidak cocok secara numerik dengan sumber kutipan; menolak `alerts[1]` dan `[2]` karena `formula_result_unavailable`; menghapus `progress[0].measure_kind="planned"` karena sumber tidak membuktikan jenis ukur; lalu menolak progress karena sumber formula tidak tersedia dan unit persen tidak eksplisit/terbukti. `last_error` terpotong pada batas 1.000 karakter. Probe satu-panggilan terpisah bukan response grup produksi.
- Perbaikan prompt “nilai persis” saja tidak cukup. Bukti mengarah ke pemetaan deterministik sel `Week`/`Planned %`/`Actual %` untuk layout ini, tetap memakai validasi sitasi dan angka. Ini rekomendasi; tidak ada perubahan kode pada R3.

## Waktu dan token per dokumen

Durasi dihitung dari `documents.created_at` sampai job mencapai status terminal. Token upload tidak dicatat pada `ai_jobs.metadata` maupun hasil grup; tidak diestimasi.

| Dokumen | Terminal / grup selesai–gagal | Durasi | Token upload |
|---|---:|---:|---|
| SB03 `03_Kontrol_Akses_Subcontractor_Weekly.xlsx` | `needs_review`, 12 / 14 | 11m 56.704s | Tidak tersedia |
| SB02 `02_Kamera_Pengawas_Subcontractor_Weekly.xlsx` | `needs_review`, 5 / 13 | 9m 04.034s | Tidak tersedia |
| SB01 `01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx` | `needs_review`, 10 / 16 | 11m 09.235s | Tidak tersedia |
| KEGIATAN `KEGIATAN SMART BUILDING.xlsx` | `needs_review`, 6 / 25 | 44m 25.861s | Tidak tersedia |
| S5 `02_Kamera_Pengawasan_Subcontractor_Weekly.xlsx` | `needs_review`, 15 / 8 | 23m 49.815s | Tidak tersedia |

## Blocker, perbaikan yang sudah ada, dan rekomendasi

- Retry transient network/408/5xx yang menjadi akar S1 run pertama sudah ada di `worker/src/services/document-extraction.ts:3032-3122`; timeout, 429, dan kehilangan ownership tidak di-retry. Parser v25 tercatat di `worker/src/services/document-parser/common.ts:17`; pemisahan banner/header XLSX di `worker/src/services/document-parser/xlsx.ts:97-134`.
- Validator numerik/sitasi tidak diubah. Bug tampilan yang teramati ada pada binding UI: `src/features/dashboard/components/automatic-snapshot-overview.tsx:103-105` menampilkan `finding.explanation` verbatim, `:117-127` menampilkan `gap.reason` verbatim, dan `src/features/dashboard/components/overview-sections.tsx:287-292` menampilkan `summary.warnings` verbatim. Tidak ada perubahan kode; karena itu tidak ada `graphify update .` atau suite pasca-perubahan.
- Agar gap ini menjadi HONEST-GAP yang ringkas (opsi UI 2): tampilkan satu status “Belum dapat menilai kesehatan”, alasan aman “Nilai actual/planned W5 belum tervalidasi”, dan langkah untuk meninjau sumber. Pertahankan cakupan bukti sebagai detail yang dapat dibuka; jangan tampilkan string validator mentah, RAG, atau perbandingan sebelum observasi bersitasi tersedia.
