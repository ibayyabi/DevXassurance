# Laporan E2E live — DOKUMEN ASLI

Tanggal: 2026-11-09 · DB lokal · proyek baru `SB Asli` · ID `91300238-2bd3-4f4c-92a6-ba34b7f3cb2d`

**Hasil: HONEST-GAP, bukan USEFUL.** Overview secara jujur menyatakan belum ada dokumen selesai dan tidak menampilkan angka palsu, tetapi tujuan menampilkan kesehatan dan perbandingan W5 tidak tercapai. S1 gagal pada dokumen baseline pertama; stop condition mencegah upload berikutnya.

## Pre-flight

- Integrasi: 421/421 lulus; `npm run build` sukses; server `next start` dan layanan DB/n8n lokal sehat.
- REST lokal merespons. Tiga workflow terkait n8n berstatus aktif.
- Probe OpenCode berbentuk permintaan worker, dengan session header, mendapat HTTP 200 dan JSON valid. Ini membuktikan probe API dasar, bukan keberhasilan ekstraksi panjang.
- Tidak ada akses cloud, perubahan kode, pelonggaran validator, angka manual, atau bulk-accept.

## S1–S7

| Skenario | Hasil | Bukti / catatan |
|---|---|---|
| S1 Upload + parse | **FAIL** | Hanya `KEGIATAN SMART BUILDING.xlsx` diunggah. Job berakhir `failed`, attempt 3/3, `retry_limit_exceeded`, nol observasi. Tiga file mingguan utama tidak diunggah setelah error provider berulang. [Screenshot](shot-original-s1-keegiatan-failed-01.png) |
| S2 Progres | **BLOCKED** | Tidak ada dokumen SB01–SB03 di proyek, sehingga tidak ada observasi `actual`/`planned` untuk dibandingkan. DB tetap tanpa baris untuk nilai-nilai itu. |
| S3 Reviewer + snapshot | **BLOCKED** | Metadata baseline/current tidak dikonfirmasi; tidak ada assessment atau snapshot cut-off 2026-10-16. |
| S4 Overview | **HONEST-GAP** | 0 berkas berkontribusi, 0 observasi, 4 domain `Belum diproses`; tertulis “Belum ada dokumen selesai atau perlu diperiksa”. UI menjelaskan status domain hanya menunjukkan cakupan bukti, bukan kesehatan. Tidak ada RAG/kesehatan, perbandingan antar-subsistem, atau nilai W5; tidak terlihat string validator mentah. [Screenshot Overview](shot-original-overview-no-data-01.png) |
| S5 Template negatif | **NOT RUN** | Kandidat asli diperiksa: 16 baris laporan, seluruh `Actual %` kosong, termasuk W5. Tidak diunggah karena stop condition. |
| S6 Progres Air Bersih (opsional) | **NOT RUN** | Dilewati demi token dan karena stop condition S1. |
| S7 Ulang assessment | **NOT RUN** | Tidak ada metadata/snapshot untuk diubah dan dinilai ulang. |

## Nilai sumber vs DB lokal — W5, cutoff 2026-10-16

| Subsistem | Planned dari workbook | Actual asli | Actual di DB | Hasil |
|---|---:|---:|---:|---|
| SB01 Alarm | 18.13% | 20.40% | Tidak ada baris | Tidak dapat diverifikasi; file belum diunggah |
| SB02 Kamera | 14.25% | 6% | Tidak ada baris | Tidak dapat diverifikasi; file belum diunggah |
| SB03 Kontrol Akses | 17.25% | 8% | Tidak ada baris | Tidak dapat diverifikasi; file belum diunggah |

Angka sumber dibaca langsung dari `Weekly Report!A8:D8`; variance/RAG pada sel workbook berupa formula tanpa cached value. Turunan sumbernya: SB01 +2.27 pp / Green, SB02 −8.25 pp / Amber, SB03 −9.25 pp / Amber. Tidak ada nilai yang dimasukkan manual. DB memiliki **0 observasi** dari baseline yang gagal.

`KEGIATAN SMART BUILDING.xlsx` mencantumkan M3 2026-10-31 (minimum 60%), M4 2026-11-30 (minimum 80%), M5 2026-12-04, M6 2026-12-18, dan M7 2026-12-31. Tidak ada observasi milestone tersebut di DB.

## Blocker, perbaikan, dan jejak perubahan

- `S1-ORIG-01` (root cause belum terkonfirmasi): grup 1–2 ditolak karena tanggal milestone tidak dapat diatribusikan ke kolom tanggal jatuh tempo/peristiwa pada baris sitasi; grup 3–5 mengalami error provider request/timeout berulang. Worker mencatat `llm_provider_transient_failure`; satu grup memakan 180004 ms terhadap timeout 180000 ms. Job akhirnya `retry_limit_exceeded`. Query n8n terakhir (17:53 UTC) tidak menemukan execution Document Processing. Detail ada di [exec-log](exec-log.md) dan [failure ledger](failures.md).
- Tidak ada perbaikan kode yang dilakukan: bukti belum cukup untuk menetapkan akar masalah dan validator/sitasi tetap ketat. Tidak ada retry manual atau upload lanjutan.
- Perubahan non-kode: `.scratch/e2e-live-userflow/PLAN.md:76` menambahkan kandidat S5 sebelum upload; `.scratch/e2e-live-userflow/report/exec-log.md:270-281`, `failures.md:81-87`, `failures.json:291-304` mencatat run ini. Screenshot status gagal dan Overview tersimpan di folder `report/`.

## Estimasi waktu dan token

| Dokumen / aktivitas | Waktu | Estimasi token |
|---|---:|---|
| KEGIATAN baseline | 17:29:48–17:59:08 UTC, sekitar 29m20s; 3 job attempts, 19 group attempts | Usage token aktual tidak dicatat worker/provider. Proxy teks sumber saja: maksimum 19 × 7,000 karakter ≈ 133,000 karakter, sekitar 33k token pada asumsi 4 karakter/token; tidak termasuk prompt, output, klasifikasi, atau probe API. Bukan angka billing. |
| SB01, SB02, SB03, template S5, Progres Air Bersih S6 | Tidak diunggah | 0 token pemrosesan dokumen dalam run ini |
| Probe API pre-flight | Satu probe pendek berhasil | Usage tidak tersedia; terpisah dari pemrosesan dokumen |

## Rekomendasi UI — opsi 2

Jika opsi 2 dipilih, tampilkan satu status ringkas “belum dapat menilai kesehatan” beserta alasan operasional yang aman (belum ada dokumen selesai) dan langkah pemulihan yang jelas. Pertahankan penjelasan cakupan-bukti yang sudah ada; jangan tampilkan RAG atau perbandingan sebelum observasi tersitasi tersedia. Prioritas pertama tetap menyelesaikan akar kegagalan ekstraksi; desain ulang tidak menggantikan perbaikan pipeline.
