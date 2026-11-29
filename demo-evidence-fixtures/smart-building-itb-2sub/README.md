# Smart Building ITB — fixture pack 2 subsystem (SB01 + SB02)

Pack terkurasi dari `demo-evidence-fixtures/smart-building-itb` yang hanya
menyertakan **dua subsystem** agar pipeline assurance dapat diuji end-to-end
secara fokus:

| Komponen | Subsystem | Kondisi (cut-off 30 Okt) | RAG antar sesi |
|---|---|---|---|
| SB01 | Alarm Kebencanaan | On-track (hijau) | Green di w4–w7 |
| SB02 | Kamera Pengawasan | Critical (merah) | Amber → Amber → Red → Red |

Baseline, MoM, dan kedua weekly report dipertahankan apa adanya dari pack
sumber (format asli dokumen sumber, tanpa regenerasi).

## Struktur

```
00_baseline/                                4 file baseline (identik dengan pack sumber)
  KEGIATAN SMART BUILDING.xlsx              baseline terjadwal (Gantt, Milestone, PIC)
  Spesifikasi Teknis ... .xlsx              cost baseline hardware
  Perhitungan dari ... .xlsx                estimasi pembagian
  Pengajuan Pembelian Hardware ... .xlsx    committed-cost request
sessions/
  2026-10-09_w4/  MoM + SB01 + SB02 (cut-off 09 Okt)
  2026-10-16_w5/  MoM + SB01 + SB02 (cut-off 16 Okt)
  2026-10-23_w6/  MoM + SB01 + SB02 (cut-off 23 Okt)
  2026-10-30_w7/  MoM + SB01 + SB02 (cut-off 30 Okt)
expected-2sub.json                          nilai harapan SB01/SB02 per sesi (ekstrak expected-results.json)
```

Inventori tepat (12 xlsx + 4 MoM) tercantum di `expected-2sub.json` → `files`.

## Kondisi yang dirancang

- **Re-upload antar sesi**: nama file SB01/SB02 identik di keempat sesi;
  periode dibedakan oleh `Cut-off Date` (sheet `Weekly Report`) dan
  `Reporting Cut-off` (sheet `PM Summary`).
- **Risk log dengan ID stabil**: `R-SB02-003` risiko baru di W6,
  `R-SB01-002` closed di W7, `R-SB02-001` rating naik Medium→High di W7.
- **MoM per sesi** sebagai evidence supporting — sengaja dipertahankan untuk
  menguji aturan snapshot `complete`: gap `evidence_role_supporting` dan
  `superseded_by_newer_confirmed_period` pada sesi lama bersifat informasional
  dan tidak boleh memblokir `complete` (lihat migrasi
  `202611290001_snapshot_complete_blocking_gaps.sql`).

## Verifikasi otomatis

```bash
node tools/verify-xlsx-formula-cache.mjs demo-evidence-fixtures/smart-building-itb-2sub
node --test tests/integration/smart-building-2sub-complete.test.mjs
```

Keduanya harus lulus dengan 0 file hilang dan 0 formula tanpa cached value
(semua workbook di pack ini menyimpan hasil formula ter-cache).
