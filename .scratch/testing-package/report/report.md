# XAssurance core testing package — offline

Started 2026-11-08T08:37:41.945Z · finished 2026-11-08T08:37:48.791Z

**31 pass · 0 fail · 1 blocked** — NOT GREEN

| domain × layer | pass | fail | blocked |
|---|---|---|---|
| baseline × app-db | 0 | 0 | 1 |
| baseline × validate | 2 | 0 | 0 |
| cache × extract | 1 | 0 | 0 |
| core × parse | 6 | 0 | 0 |
| cost × extract | 1 | 0 | 0 |
| cost × validate | 3 | 0 | 0 |
| honesty × validate | 7 | 0 | 0 |
| multi-domain × validate | 1 | 0 | 0 |
| risk+action × validate | 10 | 0 | 0 |

## T0-corpus

- ✅ **T0.1-fixture.parse-ok** (61/61 documents; parse) — pass
  - evidence: {"ok":61,"ocrBlocked":0,"failed":0}
- ✅ **T0.2-real.parse-ok** (30/30 documents; parse) — pass
  - evidence: {"ok":30,"ocrBlocked":0,"failed":0}
- ✅ **T0.3-drift-only-verified** (all corpora; parse) — pass
  - evidence: {"warnings":{"DOKUMEN ASLI/Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx":"Sheet \"Master Hardware\" table rows 16 (A16-P16) has layout drift indicators (layout_drift): 1 row no longer matches the declared header columns; their values are kept as raw unattributed evidence without column-role labels and may need a review."}}
- ✅ **T0.4-format-coverage** (DOKUMEN ASLI; parse) — pass
  - evidence: {"byExt":{"docx":2,"pdf":3,"pptx":1,"xlsx":24}}
- ✅ **T0.5-generality.parse-ok** (20/20 documents; parse) — pass
  - evidence: {"ok":20,"ocrBlocked":0,"failed":0}
- ✅ **T0.5-generality** (Pemantau Project/*; parse) — pass

## T1-cost

- ✅ **T1.1-cue-discovery** (3 documents with role cues; extract) — pass
  - evidence: {"dynamic":"rules derived from parsed text, no document hardcoding"}
- ✅ **T1.2-published** (DOKUMEN ASLI/Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx; validate) — pass
  - evidence: {"published":[{"measure":"approved_baseline","value":"11950000","normalized":null,"currency":null,"scope":"project","provenanceKinds":[]},{"measure":"approved_baseline","value":"660000000","normalized":null,"currency":null,"scope":"project","provenanceKinds":[]},{"measure":"approved_baseline","value":"40336920","normalized":null,"currency":null,"scope":"project","provenanceKinds":[]},{"measure":"a
- ✅ **T1.3-scope-provenance** (t1-scope.xlsx; validate) — pass
  - evidence: {"published":[{"measure":"approved_baseline","value":"2357276","normalized":2357276,"currency":null,"scope":"wbs:Kamera Pengawasan","provenanceKinds":["cited_row_column"]},{"measure":"approved_baseline","value":"11950000","normalized":11950000,"currency":null,"scope":"wbs:Kamera Pengawasan","provenanceKinds":["cited_row_column"]},{"measure":"approved_baseline","value":"38000000","normalized":38000
- ✅ **T1.4-ambiguity-honest** (DOKUMEN ASLI/Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx; validate) — pass
  - evidence: {"warnings":["Source chunks 0-2: The parser flagged an ambiguous XLSX group, but no candidate sheet_interpretation was returned.","Source chunks 3-5: The parser flagged an ambiguous XLSX group, but no candidate sheet_interpretation was returned.","Source chunks 6-8: The parser flagged an ambiguous XLSX group, but no candidate sheet_interpretation was returned."]}

## T2-risk-mom

- ✅ **T2.1-mom-01** (DOKUMEN ASLI/All Minutes of Meeting Smart Building.docx; validate) — pass
- ✅ **T2.1-mom-02** (demo-evidence-fixtures/smart-building-itb/mom/MoM_2026-09-18_Pemetaan_Kegiatan_dan_Timeline.docx; validate) — pass
- ✅ **T2.1-mom-03** (demo-evidence-fixtures/smart-building-itb/mom/MoM_2026-09-25_Koordinasi_Teknis_dan_Pengadaan.docx; validate) — pass
- ✅ **T2.1-mom-04** (demo-evidence-fixtures/smart-building-itb/mom/MoM_2026-09-30_Diskusi_Teknis.docx; validate) — pass
- ✅ **T2.1-mom-05** (demo-evidence-fixtures/smart-building-itb/mom/MoM_2026-10-09_Diskusi_Teknis.docx; validate) — pass
- ✅ **T2.1-mom-06** (demo-evidence-fixtures/smart-building-itb/mom/MoM_2026-10-16_Diskusi_Teknis.docx; validate) — pass
- ✅ **T2.1-mom-07** (demo-evidence-fixtures/smart-building-itb/sessions/2026-10-09_w4/MoM_2026-10-09_Diskusi_Teknis.docx; validate) — pass
- ✅ **T2.1-mom-08** (demo-evidence-fixtures/smart-building-itb/sessions/2026-10-16_w5/MoM_2026-10-16_Diskusi_Teknis.docx; validate) — pass
- ✅ **T2.1-mom-09** (demo-evidence-fixtures/smart-building-itb/sessions/2026-10-23_w6/MoM_2026-10-23_Weekly_Meeting_ke-6.docx; validate) — pass
- ✅ **T2.1-mom-10** (demo-evidence-fixtures/smart-building-itb/sessions/2026-10-30_w7/MoM_2026-10-30_Weekly_Meeting_ke-7.docx; validate) — pass
- ✅ **T2.2-fabricated-risk-refused** (original/fixture MoM evidence; validate) — pass
  - evidence: {"source_id":"c2s1","fabricatedWording":"fabricated risk wording","citedSourceExcerpt":"sal dapat direalisasikan.Karena proyek berada di bawah koordinasi Kazee, setiap kendala harus segera dikomunikasikan dan tidak boleh terjadi communication gap antar-PIC.Akan dilakukan rapat koordinasi minggu","validatorRefusal":"Source chunks 0-2: assurance_observations.risk_snapshots[1] was excluded because as

## T3-baseline

- ✅ **T3.1-approved-baseline** (DOKUMEN ASLI/Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx; validate) — pass
  - evidence: {"publishedCount":17,"promptReferenceCount":1323}
- ✅ **T3.2-reviewer-measure** (DOKUMEN ASLI/Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx; validate) — pass
  - evidence: {"sample":{"measure":"approved_baseline","source_value":"11950000","normalized_amount":null,"currency":null,"scope_level":"project","scope_label":null,"wbs_code":null,"wbs_parent_code":null,"wbs_name":null,"scope_description":null,"period_label":null,"as_of_date":null,"status_label":null,"evidence_chunk_index":9,"source_location":{"kind":"xlsx","sheetName":"Revised ADB Procurement Recap (","tableN
- ✅ **T3.3-wrong-actual-refused** (DOKUMEN ASLI/Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx; validate) — pass
  - evidence: {"citedSource":{"source_id":"c22s0","chunk_index":22,"source_location":{"kind":"xlsx","sheetName":"Master Hardware","tableNumber":0,"rowStart":32,"rowEnd":32,"cellRangeStart":"A32","cellRangeEnd":"V32"},"text":"Kode Komponen: SB12 | Nama Komponen: BISMA | PIC: Kazee | Kode Hardware: SB12-05 | No. Hardware: 5.0 | Nama Hardware: Workstation | Spesifikasi: CPU Min. 12-Core/24-Thread (Base clock 4.7GH
- ⛔ **T3.4-baseline-acceptance-boundary** (DOKUMEN ASLI/Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx; app-db) — blocked [fixable: env]
  - expected: full baseline acceptance persists to cost_baselines and appears in comparison RAG
  - actual: not exercised: cost_baselines persistence and comparison RAG are application/database decisions; offline package runs without a database

## T4-honesty

- ✅ **T4.1-fabrication-refused** (t4-honesty.xlsx; validate) — pass
- ✅ **T4.2-formula-not-comparable** (t4-formula.xlsx; validate) — pass
- ✅ **T4.2b-formula-review-marker** (t4-formula.xlsx; validate) — pass
  - evidence: {"note":"Potential product gap: the review marker path (cachedCostValue) did not fire for a row-cited cached formula value even though the cache status is parser-known. Needs a product decision; not auto-healed."}
- ✅ **T4.3-drift-unattributed** (t4-drift.xlsx; validate) — pass

## T5-flow

- ✅ **T5.1-merged-domain-flow** (demo-evidence-fixtures/smart-building-itb/sessions/2026-10-09_w4/01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx; demo-evidence-fixtures/smart-building-itb/sessions/2026-10-09_w4/MoM_2026-10-09_Diskusi_Teknis.docx; DOKUMEN ASLI/Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx; validate) — pass
  - evidence: {"deterministicProgressSample":{"raw_value":"100%","percent":100,"scope_level":"wbs","scope_label":"1.1","measure_kind":"unspecified","source_rag_claim":null,"scope_provenance":[{"kind":"cited_row_column","source_id":"c5s3","sheet_name":"Workplan & Gantt","cell_reference":"A5","excerpt":"WBS: 1.1"}],"period_label":null,"period_basis":null,"as_of_date":null,"evidence_chunk_index":5,"source_location
- ✅ **T5.2-first-pass-fresh-groups** (demo-evidence-fixtures/smart-building-itb/sessions/2026-10-09_w4/01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx; demo-evidence-fixtures/smart-building-itb/sessions/2026-10-09_w4/MoM_2026-10-09_Diskusi_Teknis.docx; DOKUMEN ASLI/Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx; extract) — pass
  - evidence: {"groupLoads":[{"projectId":"t5-single-project","documentId":"doc-t5-weekly","groupKeys":["9721d6d35299e0ac1f41d31046fc5345d9d6cf87ad5cce2991ab18e1195c60fd","73999974f8577d7c60c92ae28a3ae1fac8043ec4906a91f72effb3bf55b71773","b91bfe310dfc41323eb6f36645b8ca87c78b6cc0b6a7ba3544acca5dbf6bc4aa","45a9168ec6bf059dafb4de74d90f81b31042cbdf50b0ffba6ffcc9903608d838","4714d05df6b10b3dcdf02525467bc79d1023cb194
- ✅ **T5.3-cross-document-citation-refused** (demo-evidence-fixtures/smart-building-itb/sessions/2026-10-09_w4/01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx → demo-evidence-fixtures/smart-building-itb/sessions/2026-10-09_w4/MoM_2026-10-09_Diskusi_Teknis.docx; validate) — pass
  - evidence: {"source_id":"c4s0","wording":"am Excel dan spesifikasi pada lampiran kontrak. Seluruh komponen yang diusulkan perlu dipastikan identik atau memiliki dasar klarifikasi dan persetujuan yang jelas sebelum implementasi dilanjutkan.Beberapa hal yang m","validatorRefusal":"Source chunks 0-2: assurance_observations.risk_snapshots[2] was excluded because assurance_observations.risk_snapshots[2].source_id
