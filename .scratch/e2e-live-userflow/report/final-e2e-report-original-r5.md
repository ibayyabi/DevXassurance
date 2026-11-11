# E2E live R5 — DOKUMEN ASLI

Tanggal: 2026-11-11 · Project: `SB Asli R4` (`62739511-3a24-4d2c-be3d-80258ef187e7`) · DB lokal `127.0.0.1:54321`

## Putusan: PASS untuk gate S4

Overview cut-off `2026-10-16` menampilkan planned/actual/selisih W5 untuk SB01, SB02, SB03 pada tabel "Perbandingan progres antar dokumen", tanpa teks validator Inggris mentah dan tanpa klaim kesehatan proyek (aturan RAG belum disetujui).

## S1–S7

| Skenario | Hasil | Bukti |
|---|---|---|
| S1 Upload + parse | Lulus (R4) | Data proyek yang sama; tidak ada unggah ulang pada R5. |
| S2 Fidelitas progres | Lulus (R4) | Enam observasi aktual/rencana cocok oracle, toleransi 0; W5 `2026-10-16`, sitasi `Weekly Report!A8:M8`, sel `C8`/`D8`. |
| S3 Metadata + snapshot | Lulus | Metadata dokumen tetap: SB01–SB03 role `current`, periode `2026-10-16`; KEGIATAN baseline `2026-09-18`. |
| S4 Overview | **Lulus** | Tabel 3 baris dengan angka 18.13/20.4, 14.25/6, 17.25/8; selisih +2.27 pp, −8.25 pp, −9.25 pp; label "Status belum dinilai (aturan RAG belum disetujui)". Tidak ada `Source chunks`/`candidate-only`/validator mentah pada permukaan; teks asli hanya di `<details>`. |
| S5 Negatif | Lulus (R4) | Template tidak menyimpan actual progres; W5 planned `25%` bukan actual. |
| S6 Progres Air Bersih | Tidak dijalankan | Di luar paket utama. |
| S7 Ulang asesmen | Lulus | Job resmi `enqueue_assurance_assessment` generation 6 → `POST /api/internal/assurance/assessment` → snapshot `0ad8169a-d6c4-41b2-b7a9-99b7aa855958` terbit `2026-11-11 05:58:03.628972Z` (partial, live). Generation 5 ditandai superseded. |

### S2 — oracle vs snapshot generation 6

| Dokumen | Planned DB | Actual DB | Selisih | Cakupan sitasi |
|---|---:|---:|---:|---|
| 01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx | 18.13 | 20.4 | +2.27 pp | `Weekly Report!A8:M8`, nilai `C8`/`D8` |
| 02_Kamera_Pengawas_Subcontractor_Weekly.xlsx | 14.25 | 6 | −8.25 pp | `Weekly Report!A8:M8`, nilai `C8`/`D8` |
| 03_Kontrol_Akses_Subcontractor_Weekly.xlsx | 17.25 | 8 | −9.25 pp | `Weekly Report!A8:M8`, nilai `C8`/`D8` |

Snapshot generation 6: 69 observasi progres; 0 entri berlingkup `project` dengan `deltaGapReason=conflicting_observations`. Ketiga status terhitung `unassessed`/`no_approved_rule` — angka ditampilkan, verdict tidak diklaim.

## Perubahan kode

- `src/features/assurance/lib/schedule-comparison.ts`: progres berlingkup project dipecah per dokumen (`project::doc:<id>::<kind>`, label judul dokumen) hanya bila ≥2 dokumen berbeda melaporkan jenis ukur yang sama pada cut-off bertanggal yang sama; satu dokumen dengan nilai bertentangan tetap `conflicting_observations`. Berlaku di `buildProgressComparison` dan `buildProgressComputedStatuses`.
- `src/features/dashboard/lib/queries.ts`: `metadata.results.progress_computed_statuses` + `progress_rag_rule` diteruskan ke `AutomaticSnapshotState` (tanpa query ulang tabel observasi).
- `src/features/dashboard/components/automatic-progress-comparison.tsx` (baru): tabel `<caption>`/`<th scope>` planned, actual, selisih pp, keterangan; urut selisih paling negatif.
- `src/features/dashboard/lib/gap-reasons.ts` (baru): pemetaan alasan gap ke Indonesia, pengelompokan hitungan per dokumen, teks asli hanya di rincian teknis.
- `src/features/dashboard/components/automatic-snapshot-overview.tsx`, `overview-sections.tsx`, `usable-overview.tsx`, `dashboard/page.tsx`: dukungan tabel, ringkasan gap Indonesia, dan penyembunyian "Belum ada progres yang dilaporkan" bila tabel sudah berisi baris.

## Verifikasi

- `node --test tests/integration/*.test.mjs` → **430/430 lulus** (baseline 425 + 5 tes baru: 3 pemecahan per dokumen, 1 pemetaan gap, 1 penjaga judul dokumen).
- `npm run build` → exit 0; server produksi dijalankan ulang (`next start`, port 3000).
- UI nyata: `?assessment=2026-10-16`; lebar 444 px tidak menghasilkan overflow horizontal; screenshot `.scratch/e2e-live-userflow/report/shot-original-r5-overview.png`.
- Tidak ada migrasi, tidak ada perubahan `.env.local`, tidak ada insert manual ke DB.

## Tidak diverifikasi / di luar lingkup

- Snapshot generation ≤5 tidak dihitung ulang; tetap seperti adanya (stale/superseded).
- `/trends`, B4 recompute grup bergaris peringatan, B5 biaya HPS 0, B6 ringkasan eksekutif, KEGIATAN lama: tidak diuji.
- Konsep subsistem eksplisit (opsi 2) tidak ditambahkan; label cakupan memakai judul dokumen.
