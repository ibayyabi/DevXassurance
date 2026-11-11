# Laporan E2E live userflow — DOKUMEN ASLI — run 2

**Hasil: FAIL (S2/S4).** Tidak ada angka W5 `actual/planned` yang tersimpan, dan Overview belum menampilkan status kesehatan/perbandingan antar-subsistem serta menampilkan string validator mentah. Job tidak macet dan tidak ada angka W5 yang diterima secara manual.

Proyek baru: `SB Asli R2` (`a0048498-898b-40dc-ac48-ab9126b15e4b`). DB lokal saja (`127.0.0.1:54321`); tidak ada akses cloud, perubahan kode, penerimaan fakta manual, commit, atau push. Pre-flight integration suite: **423/423 lulus**. Server dijalankan dengan `npm start` → `next start`; port aplikasi lain `:20128` tidak disentuh.

## Hasil S1–S7

| S | Hasil | Bukti |
|---|---|---|
| S1 — upload dan ekstraksi | Terminal; `needs_review` | Empat dokumen utama selesai. Ada grup gagal karena validator, bukan job macet. Detail waktu di bawah. |
| S2 — progres W5 | **FAIL: nilai oracle tidak tersimpan** | Tiga grup W5 (`chunk 22`) berakhir `numeric/source mismatch`; masing-masing gagal setelah 2 percobaan. DB tidak punya observasi `actual` atau `planned` untuk ketiga dokumen. |
| S3 — metadata dan snapshot | Selesai, snapshot parsial | Role/periode dikonfirmasi di UI dan DB. Cut-off 16 Okt gen 4 dan baseline 18 Sep gen 1 berhasil diterbitkan dengan status `partial`. |
| S4 — Overview | **FAIL** | Tidak ada verdict kesehatan proyek atau perbandingan antar-subsistem. Kartu gap menampilkan diagnosis internal berbahasa Inggris yang panjang. Screenshot: [`shot-original-r2-overview.png`](shot-original-r2-overview.png). |
| S5 — uji negatif | Parsial | Template tidak menghasilkan W5 `actual/planned`; tetapi tersimpan 8 observasi progres `unspecified` bernilai 0%, sehingga hasil negatif bukan tanpa angka sama sekali. Tidak ada item yang diterima manual. |
| S6 — Progres Air Bersih | Dilewati | Opsional dalam rencana asli. |
| S7 — ubah periode dan re-assess | Job berhasil; snapshot parsial | SB01 dipindah dari periode 16 ke 17 Okt. Job cut-off 17 Okt gen 1 berhasil dan menerbitkan snapshot `partial`; tidak ada pemanggilan assessment manual. Cut-off 16 Okt tetap gen 4. |

### S1 — durasi dan token per dokumen

| Dokumen | Batch | Hasil terminal | Durasi aplikasi | Grup selesai/gagal; percobaan | Token |
|---|---|---|---:|---:|---|
| `01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx` (SB01) | `a9429912` | `needs_review` | 16m 01.551s | 14/14; 41 | Tidak direkam |
| `02_Kamera_Pengawas_Subcontractor_Weekly.xlsx` (SB02) | `7b4c41fa` | `needs_review` | 12m 57.751s | 11/13; 39 | Tidak direkam |
| `03_Kontrol_Akses_Subcontractor_Weekly.xlsx` (SB03) | `7052bbc2` | `needs_review` | 11m 35.897s | 4/14; 31 | Tidak direkam |
| `KEGIATAN SMART BUILDING.xlsx` (baseline) | `ecdc136b` | `needs_review` | 1h 01m 52.138s | 5/26; 112 | Tidak direkam |
| Template negatif `02_Kamera_Pengawasan_Subcontractor_Weekly.xlsx` | `5770ad11` | `needs_review` | 12m 36.651s | 12/11; 33 | Tidak direkam |

Token tidak tersedia dari log/provider response; tidak diestimasi. Grup gagal pada file mingguan diperiksa setelah melewati 10 menit. KEGIATAN selesai tanpa retry manual; pembanding ekstraksi di luar aplikasi yang diberikan sebelumnya adalah 1.996 detik/119 request, sedangkan run aplikasi memakan 3.712 detik.

## S2 — oracle vs DB

Sumber: tabel W5 `Weekly Report` pada dokumen asli; toleransi yang diminta 0. `0 baris` di DB berarti tidak ada observasi dengan tipe tersebut, **bukan nilai 0%**.

| Subsistem | Actual W5 di sumber | Planned W5 di sumber | Baris DB `actual` | Baris DB `planned` | Progres lain bertipe `unspecified` |
|---|---:|---:|---:|---:|---:|
| SB01 Alarm | 20.4% | 18.13% | 0 | 0 | 3 |
| SB02 Kamera | 6% | 14.25% | 0 | 0 | 1 |
| SB03 Kontrol Akses | 8% | 17.25% | 0 | 0 | 1 |

Ketiga dokumen hanya memiliki progres `unspecified`, bukan nilai W5 yang dapat dibandingkan. Grup sumber chunk 22 berakhir `result IS NULL` dengan penolakan numeric/source mismatch; validator tidak dilonggarkan.

## S3/S7 — metadata dan snapshot

- Setelah S3: SB01/SB02/SB03 `current`, periode `2026-10-16`, tanggal dokumen `2026-10-16`; KEGIATAN `baseline`, periode/tanggal dokumen `2026-09-18`.
- S7: UI mengubah hanya periode SB01 menjadi `2026-10-17`. DB mengonfirmasi role tetap `current` dan tanggal dokumen tetap `2026-10-16`.
- Job `2026-10-17`: generation 1, attempt 1, `succeeded` pada `2026-11-10T11:30:13Z`; snapshot `partial` diterbitkan. Job `2026-10-16` tetap generation 4, `succeeded`/`partial`; perubahan periode tidak membuat generation baru untuk cut-off lama.
- Snapshot S3: `2026-10-16` gen 4 `partial`, diterbitkan `04:55:13Z`; `2026-09-18` gen 1 `partial`, diterbitkan `04:55:13Z`.

## S4 — bukti Overview

Screenshot W5: [`shot-original-r2-overview.png`](shot-original-r2-overview.png). Overview menunjukkan cut-off 16 Okt versi 4, 5 berkas dan 117 observasi proyek setelah uji negatif. Domain menyatakan perlu bukti tambahan, tetapi UI tidak memberi status kesehatan proyek atau perbandingan W5 SB01–SB03. Pesan coverage/validator mentah yang panjang dan berbahasa Inggris terlihat langsung; ini gagal persyaratan ringkas, bahasa Indonesia, dan tanpa string validator.

## Blocker, perubahan yang sudah ada, dan rekomendasi UI

- **S2:** W5 chunk 22 pada ketiga laporan mingguan ditolak validator karena numeric/source mismatch (`exec-log.md:374-377`). Tidak ada penerimaan manual atau perubahan validator.
- **B4:** grup peringatan dihitung ulang dan menambah biaya/waktu (`worker/src/services/document-extraction.ts:977-984`); perilaku ini tetap ada.
- **Perbaikan pra-run yang sudah ada, tidak diulang:** retry transient network/408/5xx (`worker/src/services/document-extraction.ts:3032-3122`); parser v25 (`worker/src/services/document-parser/common.ts:17`); pemisahan judul merge/header XLSX (`worker/src/services/document-parser/xlsx.ts:97-134`). Tidak ada kode yang diubah pada R2.
- **Overview:** `gap.reason` ditampilkan langsung di [`automatic-snapshot-overview.tsx:117-130`](../../../src/features/dashboard/components/automatic-snapshot-overview.tsx); `gapReason` dan `warnings` juga dirender langsung di [`overview-sections.tsx:281-292`](../../../src/features/dashboard/components/overview-sections.tsx). Bagian domain sendiri tidak menyediakan skor gabungan kesehatan (`overview-sections.tsx:248-303`). Tidak diperbaiki dalam run ini.
- B2 `/trends` placeholder, B5 HPS menghasilkan 0 observasi biaya, B6 ringkasan eksekutif sering invalid, dan fallback Gemini 500/429 tetap menjadi blocker yang diketahui; tidak diuji ulang di luar cakupan run ini.
- **Rekomendasi UI opsi 2:** satu status ringkas “Belum dapat menilai kesehatan”, dengan alasan operasional aman: “Nilai actual/planned W5 belum tervalidasi”, dan langkah pemulihan ke bukti sumber. Pertahankan penjelasan gap per domain, tetapi ganti trace mentah dengan ringkasan Indonesia. Jangan tampilkan RAG atau perbandingan sebelum observasi tersitasi tersedia; perbaikan ekstraksi tetap prioritas, bukan digantikan redesain.

Log lengkap: [`exec-log.md`](exec-log.md).

## Diagnosis susulan S2 — chunk 22

Satu panggilan live pada prompt domain produksi dijalankan untuk W5 SB03 (`c22s26`: Actual `8%`, Planned `17.25%`, cut-off `2026-10-16`). Prompt sudah memuat nilai tampilan persis dan meminta teks `raw_value` persis; cakupan deterministik belum lengkap dan prompt menyertakan interpretasi sheet candidate-only. Provider OpenAI-compatible (`MiMo-V2.6-Flash`) membalas HTTP 400. Tidak ada output model atau data token untuk dibandingkan; body error tidak tersimpan. Tidak ada retry.

Belum ada dasar untuk mengubah kode. Instruksi agar nilai persis sudah ada; jalur pembacaan sel deterministik masih mungkin, tetapi belum terbukti dapat menghasilkan observasi yang lolos validator saat interpretasi tabel berstatus candidate-only. Selesaikan penyebab HTTP 400 sebelum probe satu-panggilan berikutnya. Metadata: [`chunk22-live-response-r2.json`](chunk22-live-response-r2.json); log eksekusi: [`exec-log.md`](exec-log.md).