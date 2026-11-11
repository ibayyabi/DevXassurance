# 02 — Kontrak ekstraksi untuk baris berdrift + surfacing review

Type: feature
Status: resolved
Blocked by: 01

## Ringkasan

Lapisan ekstraksi memperlakukan reference berflag `layout_drift` sebagai unattributed evidence: aturan prompt kedua task, field pada `promptReferences`, routing warning ke review, dan bump schema. Validator tidak mendapat gate baru — `label: null` sudah membuat semua refusal existing menolak.

## Acceptance criteria

- [x] `promptReferences` menyertakan `layout_drift: true` hanya pada reference berflag.
- [x] Aturan statis di `buildGroupAnalysisPrompt` dan prompt domain task: nilai `layout_drift` boleh dikutip sebagai unattributed evidence; dilarang untuk `as_of_date`/`snapshot_date`, tanggal milestone/due, `period_label`, `scope_label`/`scope_source_id`, `measure_kind`.
- [x] `EXTRACTION_SCHEMA_VERSION` → `/46` + satu baris changelog.
- [x] `process-document.ts`: warning `layout_drift` masuk `reviewMessages` (→ `needs_review` + `processing_error`); per-chunk hanya pada chunk berflag.
- [x] Tes provenance: kutipan baris berdrift untuk snapshot_date/due date/scope/measure_kind menghasilkan string penolakan existing; deterministic pass tidak menghasilkan klaim dari baris berdrift.
- [x] `content-addressed-group-cache.test.mjs`: prefix statis tetap lulus tanpa perubahan (tesnya behavioral, mengukur panjang prefix — aturan baru ada di blok statis sebelum konteks dokumen).

## Comments

- 2026-11-07 (sesi 1): ekstraksi selesai — promptReferences `layout_drift`, 2 aturan prompt statis, schema /46, routing review + filter per-chunk. `tsc --noEmit` bersih. Tes provenance refusal **lulus**: fact pada baris drift diterima sebagai unattributed evidence, klaim scope/as_of_date ditolak string standing, 0 cost observation lolos (`node --test tests/integration/evidence-provenance.test.mjs` → 29/30). Tersisa: tes deterministic-skip masih merah pada KONTROLNYA (baris berlabel tidak derivasi — investigasi di `adjudicateDeterministicObservations`, document-extraction.ts:3503; gate tidak boleh dilonggarkan) dan verifikasi prefix cache behavioral di suite penuh. Detail: [HANDOFF-session.md](../HANDOFF-session.md).
- 2026-11-08 (sesi 2): **semua acceptance criteria lulus.** Tes deterministic-skip beres — akar masalahnya di fixture tes, bukan gate: (a) klaim deterministik dengan `scope_level: "unknown"` memang difilter adjudication (perilaku existing, benar), jadi baris kontrol diberi kolom scope WBS berlabel; (b) bukti scope `cited_row_column` butuh per-cell reference (parser nyata selalu memancarkannya; fixture buatan tangan sebelumnya tidak) — dilengkapi, kontrol derivasi 1 ✓. Baris drift tetap 0 lewat dua gate jujur: label null → bukan record column → as_of tak terbukti, dan scope tak terbukti. Tes prefix cache behavioral lulus tanpa perubahan (aturan baru ada di blok statis). Suite penuh **419/419**, tsc + lint bersih.
