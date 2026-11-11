# Spec: per-row layout-drift detection in the XLSX parser

Sumber kontrak: `.scratch/opencode-go-experiment/HANDOFF-drifting-table-parser.md` (handoff stream LLM-optimization ke parser stream). Spec ini merangkum kontrak itu plus keputusan desain yang disetujui user; tiket 01–02 adalah potongan eksekusinya.

## Masalah

`DOKUMEN ASLI/Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx` (sheet Master Hardware) mendeklarasikan header 1 baris, tetapi sebagian baris datanya mengikuti layout implisit lain — nilai bergeser ke kolom yang salah (harga di kolom teks Satuan/Spesifikasi). Karena label kolom adalah provenance parser, setiap atribusi kolom yang diklaim model tidak dapat dibuktikan dan validator menolak fail-closed: 8/8 grup gagal (dua percobaan live terbukti), domain cost menghasilkan gap diam-diam. Iterasi prompt sudah terbukti tidak cukup — masalahnya struktural.

Catatan data (diperbarui 2026-11-08): versi workbook berdrift yang dideskripsikan handoff **tidak ada lagi di repo** — kedua salinan saat ini (`DOKUMEN ASLI/` sha256 3b2f2410…, fixture `00_baseline` sha256 3417cba5…) sudah diedit setelah handoff ditulis dan parse conforming penuh (semua baris cocok header-nya; hash ketiga 155d5363… dari dump lama juga berbeda). Karena itu verifikasi empiris memakai: (a) kedua salinan nyata harus tetap bersih (no false positive), dan (b) rekonstruksi sintetis signature handoff (harga berformat currency di kolom teks Satuan/Spesifikasi, nama komponen di Kode Komponen) harus terflag — dieksekusi `probe-layout-drift.mjs`. Kelas drift sendiri tetap nyata (terbukti pernah ada) dan workbook PMO terus diedit manusia, jadi detektor tetap dibangun sebagai guard.

## Kontrak (dari handoff, mengikat)

1. Baris yang cocok dengan header-nya: peran kolom tetap terbukti seperti hari ini.
2. Baris yang terdeteksi drift: dirender **tanpa label kolom** (sel mentah + annotation tetap terlihat), ditandai flag `layoutDrift`, plus parser warning dengan token mesin `layout_drift` yang muncul ke review.
3. Validator **tetap menolak** klaim peran kolom pada baris berdrift. Model boleh mengutip nilainya sebagai unattributed evidence.
4. Yang merusak kontrak: merekonstruksi arti kolom secara diam-diam (mis. "kolom I berisi angka 7 digit berarti harga") dan memberikan peran hasil rekonstruksi ke model sebagai peran terbukti.
5. `PARSER_VERSION` dan `EXTRACTION_SCHEMA_VERSION` di-bump karena output berubah, sehingga cached extraction group lama tidak pernah dipakai ulang.

## Keputusan desain (disetujui user, 2026-11-07)

- Deteksi per tabel, dua fase: profil kelas sel per kolom dari anchor = `min(3, n)` baris data pertama (baris terdekat header = layout terdeklarasi), lalu skor konflik per baris. Kelas sel dari ground truth `WorkbookCell` (`empty|text|number|date`), konvensi pengecualian sama dengan `diagnoseTableAmbiguity` (formula cache tak terselesaikan dilewati, cached pakai `formulaCacheType`).
- Skor: kelas beda +1; angka ber-format currency/percent di kolom berprofil teks +2 (signature harga di kolom teks); empty 0; kolom wildcard (tanpa sel non-empty di anchor) tidak pernah konflik. Threshold default 2, konstanta tunggal, dituning empiris.
- Guard: tabel butuh ≥ 3 baris data dan ≥ 2 kolom berprofil; bila baris anchor sendiri skor ≥ 2 terhadap profilnya, profil tidak andal → deteksi dilewati untuk tabel itu (perilaku saat ini).
- Baris berdrift: `label = null` pada semua selnya (mekanisme tunggal yang membuat semua gate peran validator existing menolak persis seperti baris tanpa header), prefix label jatuh ke huruf kolom (`"I: "`), blok baris berflag `layoutDrift: true`, tidak mendeklarasikan workbook subject. Blok `table-header` tidak berubah.
- Warning per tabel: `Sheet "<name>" table rows <ranges> (<cells>) has layout drift indicators (layout_drift): N rows no longer match the declared header columns; their values are kept as raw unattributed evidence without column-role labels and may need a review.` — frasa berbeda dari `candidate ambiguity indicators` agar tidak ditelan `collectCandidateInterpretation`.
- Prompt kedua task mendapat aturan statis: reference `layout_drift` boleh dikutip sebagai unattributed evidence (facts/alerts/actions/candidate context) tetapi tidak untuk `as_of_date`/`snapshot_date`, tanggal milestone/due, `period_label`, `scope_label`/`scope_source_id`, `measure_kind`.
- `layout_drift` masuk `reviewMessages` → `needs_review` + `processing_error` (pola formula review).

## Verifikasi

- Suite integrasi penuh + `tsc --noEmit` + lint.
- Kedua corpus sweep offline: hitungan derivasi deterministik 408 progress + 248 milestone tetap; `SWEEP_ROOT="DOKUMEN ASLI"` → 30/30 parse OK dan warning `layout_drift` hanya pada tabel yang benar-benar berdrift.
- Baseline harness `tools/xlsx-parser-baseline/isolated.mjs` lulus; probe `DOKUMEN ASLI` menandai baris berdrift dan salinan fixture 00_baseline tidak terflag.
- Tes baru terbukti merah saat aturannya dinonaktifkan (konvensi commit 3798a39).

## Di luar lingkup

Live gate (~300k token) untuk membuktikan observasi cost terbit pada file Pengajuan — terpisah, butuh persetujuan budget. Ledger live existing `.local-evaluation/final-testing/live-asli-cost/` menyimpan string penolakan validator per grup sebagai pembanding.
