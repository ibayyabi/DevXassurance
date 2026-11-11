# E2E live R4 — DOKUMEN ASLI

Tanggal: 2026-11-11 · Project baru: `SB Asli R4` (`62739511-3a24-4d2c-be3d-80258ef187e7`) · DB lokal `127.0.0.1:54321`

## Putusan: FAIL

S2 membuktikan seluruh nilai W5 tersimpan persis, tetapi S4 gagal: Overview tidak menampilkan enam angka aktual/rencana maupun perbandingan SB01–SB03, menyatakan progres belum dilaporkan, dan memaparkan alasan validator berbahasa Inggris serta `Source chunks` yang panjang. Panel tinjauan manual terpisah juga menyebut `0 berkas`/belum mutakhir, sementara asesmen otomatis menyebut 228 observasi dari 5 dokumen.

## S1–S7

| Skenario | Hasil | Bukti |
|---|---|---|
| S1 Upload + parse | Lulus dengan catatan waktu | Keempat dokumen utama dan template negatif berakhir `needs_review`; seluruh 125 grup berstatus terminal. Pencarian `last_error` pada grup tidak menemukan `invalid fact citation`. Tidak ada retry manual. |
| S2 Fidelitas progres | Lulus | Enam observasi aktual/rencana cocok dengan oracle, toleransi 0; W5, tanggal `2026-10-16`, sitasi baris Weekly Report dan sel nilai tepat. Tabel di bawah. |
| S3 Metadata + snapshot | Lulus | Peran/periode dikonfirmasi melalui UI. Asesmen otomatis cutoff `2026-10-16`, generation 5 berhasil dan menerbitkan snapshot partial. KEGIATAN memiliki baseline `2026-09-18`. |
| S4 Overview | **Gagal** | Screenshot dan pemeriksaan teks menunjukkan angka target tidak muncul; tidak ada perbandingan antar-subsistem atau verdict kesehatan proyek. Tiga kartu domain berstatus “Perlu bukti tambahan” tetapi menampilkan validator mentah berbahasa Inggris. |
| S5 Negatif | Lulus | Template tidak menyimpan actual progres, termasuk W5. Ada W5 planned `25%`; itu bukan actual. |
| S6 Progres Air Bersih (opsional) | Tidak dijalankan | Di luar paket utama R4. |
| S7 Ulang asesmen | Lulus | Periode SB01 diubah ke `2026-10-17`; asesmen cutoff tersebut berhasil. Periode dipulihkan ke `2026-10-16`; generation 5 cutoff-16 berhasil diterbitkan. Metadata akhir SB01 tetap tanggal dokumen `2026-10-16`, role `current`, periode `2026-10-16`. |

### S2 — oracle vs DB

| Subsistem | Actual oracle / DB | Planned oracle / DB | Cakupan sitasi DB |
|---|---:|---:|---|
| SB01 Alarm | 20.4 / **20.4** | 18.13 / **18.13** | `Weekly Report!A8:M8`, actual `D8`, planned `C8`, chunk 26 |
| SB02 Kamera Pengawas | 6 / **6** | 14.25 / **14.25** | `Weekly Report!A8:M8`, actual `D8`, planned `C8`, chunk 22 |
| SB03 Kontrol Akses | 8 / **8** | 17.25 / **17.25** | `Weekly Report!A8:M8`, actual `D8`, planned `C8`, chunk 22 |

Semua baris berlabel `W5`, `as_of_date=2026-10-16`; excerpt menyebut `Week: W5`, `Cut-off Date`, `Planned %`, dan `Actual %`. Nilai aktual dan planned berasal dari sel sumber `D8` dan `C8`, bukan angka manual.

## Waktu, percobaan grup, token

Durasi dari unggah sampai status terminal. Kolom percobaan adalah jumlah `document_extraction_groups.attempt_count`, bukan jumlah panggilan model; seluruh retry yang terlihat bersifat otomatis.

| Dokumen asli | Status akhir | Durasi | Grup (selesai/gagal) | Jumlah percobaan grup | Token |
|---|---|---:|---:|---:|---|
| SB03 Kontrol Akses | `needs_review` | 48m 14s | 26 (11/15) | 41 | Tidak dicatat |
| SB02 Kamera Pengawas | `needs_review` | 1j 32m 30s | 19 (6/13) | 52 | Tidak dicatat |
| SB01 Alarm Kebencanaan | `needs_review` | 13m 28s | 26 (10/16) | 40 | Tidak dicatat |
| KEGIATAN SMART BUILDING | `needs_review` | 36m 07s | 31 (5/26) | 58 | Tidak dicatat |
| Template negatif Kamera Pengawasan | `needs_review` | 1j 45m 36s | 23 (15/8) | 57 | Tidak dicatat |

Tidak ada field token/usage pada hasil grup lokal; angka token tidak dapat dilaporkan tanpa mengarang. Template negatif menghasilkan 30 observasi (23 progres, 7 jadwal), tetapi nol progres dengan `measure_kind=actual` dan nol actual W5. SHA-256 file: `2d011fc11716fc7d11e4720d6a743c2ce84f3347219b7eac8f804938aa5c3d85`.

## Bukti Overview dan blocker

- Screenshot final cutoff W5: `.scratch/e2e-live-userflow/report/shot-original-r4-overview.png`.
- Snapshot otomatis cutoff `2026-10-16`: ID `a611e313-4425-4a95-b4d8-42e27b0e0f4c`, generation 5, status `partial`, terbit `2026-11-11 04:40:13.160380 UTC`; job `31410c8b-09cb-49ad-98f4-ed69f3879c5f` berhasil.
- Overview menghitung `228` observasi dari 5 dokumen, tetapi daftar progres menyatakan belum ada progres dan angka W5 tidak muncul. Pemeriksaan teks halaman: `20.4`, `18.13`, `14.25`, `17.25`, `6%`, dan `8%` semuanya tidak ditemukan.
- Raw validator/coverage-gap dirender pada `src/features/dashboard/components/automatic-snapshot-overview.tsx:103-105,123-127` dan `src/features/dashboard/components/overview-sections.tsx:287-292`; belum diperbaiki. `/trends` tetap placeholder pada `src/app/app/projects/[projectId]/trends/page.tsx:5-12` (tidak diuji pada R4).
- Perbaikan yang sudah tersedia sebelum R4: retry transient di `worker/src/services/document-extraction.ts:3116-3151`; parser v25 dan penanganan header merge XLSX di `worker/src/services/document-parser/common.ts:17` dan `worker/src/services/document-parser/xlsx.ts:97-134`. Tidak ada perubahan kode atau env pada R4. Suite `424/424` dan build terbaru adalah hasil yang disampaikan pengguna; tidak dijalankan ulang.
- Tidak dibuat `report/chunk22-live-response-r4.json`: kondisi pemicunya “nilai W5 tidak tersimpan” tidak terjadi. Tidak ada panggilan ulang chunk 22.
- S6, HPS, dan MoM di luar lingkup. Workflow n8n dibiarkan aktif; agregat eksekusi 12 jam tidak menunjukkan status `error`, namun saat diperiksa masih ada eksekusi polling dan automatic-assessment berstatus `running`.

Log append-only: `.scratch/e2e-live-userflow/report/exec-log.md`.