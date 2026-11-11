# Handoff sesi: layout-drift parser (dilanjutkan besok)

Tanggal: 2026-11-07. Branch: `parser/document-23` (dari `refactor/parser-decomposition`). Semua perubahan implementasi **belum di-commit** — working tree.

## Yang sudah selesai

1. **Langkah 0**: diff barrel parser ternyata adalah refactor dekomposisi (staged) — di-commit terpisah sebagai `8a51d58` "Decompose the monolithic document parser into per-format modules". Branch `parser/document-23` dibuat.
2. **Tiket**: `.scratch/layout-drift-parser/` — spec.md + issues/01 + issues/02, keduanya `Status: claimed`.
3. **Parser selesai dan lulus tes** (`node --test tests/integration/phase6-document-parser.test.mjs` → 33/33, termasuk 4 tes baru):
   - `worker/src/services/document-parser/xlsx.ts`: `detectLayoutDriftRows` + `layoutDriftCellClass` + `layoutDriftConflictScore` (anchor min(3,n) modal, wildcard, self-consistency, threshold 2, currency +2); dipanggil setelah `diagnoseTableAmbiguity`; baris berdrift: `label = undefined` → prefix huruf kolom, `sourceCell.label = null`, blok `layoutDrift: true`, guard subject; warning per tabel dengan token `(layout_drift)` + run terkompres.
   - `types.ts`: flag `layoutDrift?` pada `ParsedSourceReference` + `SourceBlock`.
   - `chunking.ts`: `addReference` menyalin flag (row + cell refs); `splitSourceBlock` otomatis via spread `...block`.
   - `common.ts`: `PARSER_VERSION` → `document-parser/23`.
   - Tes baru: core (warning rows 5-7, label null, konforming berlabel, header utuh), negatif (uniform / konflik tunggal / anchor tak konsisten → tak terflag), currency +2, split part membawa flag.
4. **Ekstraksi selesai** (`npx tsc --noEmit` bersih):
   - `document-extraction.ts`: `promptReferences` menambah `layout_drift: true` hanya pada reference berflag; aturan statis baru di `buildGroupAnalysisPrompt` (analysis task rules) dan `buildDomainEvidencePrompt` (setelah rule as_of_date): nilai drift boleh dikutip sebagai unattributed evidence, dilarang untuk as_of_date/snapshot_date, tanggal milestone/due, period_label, scope_label/scope_source_id, measure_kind (harus `unspecified`), source_rag_claim; `EXTRACTION_SCHEMA_VERSION` → `/46` + changelog.
   - `process-document.ts`: `layoutDriftWarnings` (memuat `(layout_drift)`) masuk `reviewMessages` → `needs_review` + `processing_error`; filter per-chunk: warning drift hanya pada chunk yang memuat reference berflag.
5. **Tes provenance 1 dari 2 lulus** (`node --test tests/integration/evidence-provenance.test.mjs` → 29/30): "layout-drift rows stay citable as unattributed evidence while column-role claims are refused" — fact dengan `original_value: "2357276.0"` diterima (data terlihat), cost observation dengan klaim scope + as_of_date ditolak string standing (`scope_label`, `as_of_date cannot be attributed to a cut-off or period column`), 0 cost observation lolos. 4 assertion versi `/22` → `/23` sudah diganti (2 di parser test, 2 di provenance test).

## Yang sedang berjalan (titik berhenti tepat)

Tes "layout-drift rows yield no deterministic progress derivations" (akhir `evidence-provenance.test.mjs`) **masih merah**, tetapi pada **kontrol**, bukan pada asersi drift: baris berlabel ("Item"/"Actual %"/"Cut-off Date", value "45%", dateIso terisi) menghasilkan 0 derivasi deterministik, padahal diharapkan 1. Asersi drift (0 derivasi tanpa label) belum sempat diuji.

Jejak investigasi sejauh ini:
- Scan loop `deterministicCellClaims` (`document-extraction.ts:3399–3453`): baris kontrol memenuhi syarat kandidat di mata pembacaan — `sourceLocation.kind === "xlsx"` ✓, row-level ref ✓, `percentShapedClaimText("45%")` ✓, label "Actual %" harus cocok `PROGRESS_METRIC_LABEL` (belum diverifikasi regexnya), `citationFor` ✓, `recordDatedCells` via `isRecordDateColumn("Cut-off Date")` + dateIso ✓.
- Klaim lalu melewati `adjudicateDeterministicObservations` (`document-extraction.ts:3503`, dipanggil di `1359`) — **belum dibaca**; kemungkinan kontrol ditolak di sini (gate validasi atas klaim, mis. excerpt/locator/value-cell matching).
- Langkah berikutnya: (a) baca `adjudicateDeterministicObservations` + `progressMeasureKindFromCue`/`citedProgressMeasureCue`, (b) kalau perlu, debug cepat dengan skrip kecil yang memanggil `extractDocumentGroups` pada chunk kontrol dan mencetak klaim + penolakan, (c) perbaiki baris kontrol (bukan gate-nya — gate tidak boleh dilonggarkan), lalu pastikan asersi drift (0 derivasi) lulus.

## Yang belum dimulai

1. Probe tuning di file nyata: `.scratch/opencode-go-experiment/probe-layout-drift.mjs` (buat baru, pola probe existing seperti `cost-production-parser-probe.mjs`) — `DOKUMEN ASLI/Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx` harus menandai baris berdrift + warning; salinan `demo-evidence-fixtures/smart-building-itb/00_baseline/` TIDAK boleh terflag (sudah diverifikasi baris 5-nya conforming). Kalau file asli butuh threshold berbeda, sesuaikan konstanta di satu tempat.
2. Verifikasi penuh: `node --test tests/integration/*.test.mjs` (baseline 413+, sekarang 417 dengan 4 tes baru), `npx tsc --noEmit -p tsconfig.json` (terakhir bersih), `npx eslint .`, dua corpus sweep (`SWEEP_OUT=.local-evaluation/final-testing/corpus-sweep node .scratch/opencode-go-experiment/final-corpus-sweep.mjs` → **408 progress + 248 milestone harus tetap**; `SWEEP_ROOT="DOKUMEN ASLI" SWEEP_OUT=...corpus-sweep-asli ...` → 30/30 OK + warning drift hanya di tabel berdrift), `node tools/xlsx-parser-baseline/isolated.mjs`.
3. Bukti konvensi "tes merah saat aturan dinonaktifkan" (disable deteksi → tes core merah) — catat hasilnya.
4. `worker/README.md` — paragraf prosa aturan layout drift (gaya existing, sebut versi /23 dan hitungan korpus).
5. `graphify update .` setelah semua kode beres.
6. Commit (gaya parser stream: subject imperatif + body semantik + penanda versi; mungkin 1 commit parser + 1 ekstraksi, atau satu utuh) + update `## Comments` tiket 01/02 dengan evidence + ubah Status → `resolved` hanya setelah semua acceptance criteria lolos.

## Catatan desain yang sudah diputuskan (jangan dibuka lagi)

- Validasi TIDAK mendapat gate baru: `label: null` sudah membuat semua gate peran menolak persis seperti baris tanpa header — jangan tambahkan pengecekan `layoutDrift` di validator.
- Prefix test di `content-addressed-group-cache.test.mjs` ternyata behavioral (ukur panjang prefix), bukan pin byte — tidak perlu diubah; verifikasi saja lulus di suite penuh.
- Kontrak: data tetap terlihat sebagai unattributed evidence; klaim peran tetap ditolak; TIDAK menjanjikan observasi cost terbit (itu urusan live gate terpisah, ~300k token, butuh persetujuan budget).
- Salinan fixture `00_baseline` tidak berdrift — jangan kaget saat probe fixture tidak menampilkan warning.
