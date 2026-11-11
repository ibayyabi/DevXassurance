# 01 — Deteksi layout drift per baris di parser XLSX

Type: feature
Status: resolved
Blocked by: -

## Ringkasan

Parser XLSX (`worker/src/services/document-parser/`) mendeteksi baris tabel yang tidak lagi cocok dengan header terdeklarasi, merendernya tanpa label kolom, menandainya `layoutDrift`, dan memancarkan warning `layout_drift`.

## Acceptance criteria

- [x] `detectLayoutDriftRows` di `xlsx.ts` sesuai spec (anchor min(3,n), self-consistency, skor, threshold 2, guard ≥3 baris data & ≥2 kolom berprofil).
- [x] Baris berdrift: sel `label: null`, modelText pakai prefix huruf kolom, annotation tetap; blok `table-row` berflag `layoutDrift: true`; tidak mendeklarasikan workbook subject; blok header tak berubah.
- [x] Warning per tabel dengan token `layout_drift` dan run terkompres; tidak memakai frasa `candidate ambiguity indicators`.
- [x] Flag ter-threading melalui `chunking.ts` (row reference, cell references, dan hasil `splitSourceBlock`).
- [x] `PARSER_VERSION` → `document-parser/23`.
- [x] Tes parser: baris berdrift terflag + unlabeled, baris conforming tetap berlabel, negatif (tabel seragam tak terflag, anchor tak konsisten dilewati, skor 1 tak terflag), split path membawa flag.
- [x] Semua tes lulus dan terbukti merah saat aturan dinonaktifkan.

## Comments

- 2026-11-07 (sesi 1): implementasi parser selesai — deteksi/render/warning/threading + PARSER_VERSION /23. `node --test tests/integration/phase6-document-parser.test.mjs` → **33/33** termasuk 4 tes baru (core, negatif uniform/konflik-tunggal/anchor, currency +2, split flag). `tsc --noEmit` bersih. Acceptance criteria: semua tercentang kecuali bukti "tes merah saat aturan dinonaktifkan" (menunggu sesi verifikasi). Status: implementasi selesai, belum di-commit — lihat [HANDOFF-session.md](../HANDOFF-session.md).
- 2026-11-08 (sesi 2): **semua acceptance criteria lulus.** (1) Bukti tes-merah: threshold dinonaktifkan (999999) → tes core merah; dipulihkan → hijau. (2) Dua guard anti false-positive ditambahkan setelah probe korpus: kolom berprofil date = wildcard dan sel date tidak pernah konflik (grid Gantt/mingguan memang mencampur tanggal-teks-kosong), dan header banner (satu label diulang di semua kolom, contoh nyata: title Master Gantt di KEGIATAN SMART BUILDING) tidak mendeklarasikan peran → deteksi dilewati. (3) Probe: kedua salinan nyata (DOKUMEN ASLI + fixture 00_baseline) bersih; rekonstruksi signature handoff (harga currency di Satuan/Spesifikasi) terflag di baris 5-6 tanpa label. Temuan data penting: **versi workbook berdrift tidak ada lagi di repo** — kedua salinan sudah diedit dan conforming penuh (lihat spec). Sweep: 100 file fixture → 0 drift, 408/248 HOLD; 30 file asli → 0 drift, 168/72 identik p22; harness A/B HEAD vs WORKTREE → 20/20 families unchanged, chunk parity 1852/1852, "No regressions". Suite penuh 419/419, tsc bersih, lint bersih.
