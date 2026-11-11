# Arsitektur X-Assurance — definisi ulang berbasis knowledge graph (2026-11-08)

Sumber: graphify-out/graph.json (5.034 node) + verifikasi langsung ke kode. Jalur file dikutip sebagai `path:line`.

## 0. Satu kalimat

Sistem memecah bukti proyek menjadi chunk ber-provenance per sel, menurunkan sebanyak mungkin observasi **secara deterministik** dari struktur itu, menyuruh model **hanya** untuk judgment yang tidak bisa dibuktikan struktur, memvalidasi semuanya dengan satu validator fail-closed yang sama, lalu menghitung asesmen/overview secara deterministik dari observasi yang lolos.

## 1. Lapisan input (parser — tanpa model sama sekali)

`parseDocumentBuffer` (worker/src/services/document-parser.ts:18) mendispatch per ekstensi ke modul `document-parser/`:

| Format | Modul | Catatan |
|---|---|---|
| XLSX | xlsx.ts (986 baris) | paling kaya: header detection, two-row/period-band headers, merged anchors, **layout-drift /23**, formula cache classification, date normalization, per-cell label+rawValue+locator |
| DOCX / PPTX / PDF / gambar | docx.ts, pptx.ts, pdf.ts, image.ts | PDF scan → OCR lokal PP-OCRv6 (butuh .venv-ocr) |
| TXT / CSV | text-csv.ts | heading + paragraph blocks |

Gerbang sebelum parse: signature check + zip-safety + batas ukuran (25MB entry / 100MB paket, 200 halaman PDF). **Fleksibilitas input**: format apa pun masuk; kontrak evidence bersifat *evidence-led* — jenis dokumen memandu interpretasi, tidak membatasi domain (dokumen apa pun boleh membawa bukti cost/schedule/progress/risk). Detektor drift bersifat generik (profil tipe per kolom), bukan template-specific. Tidak ada mode "watch folder" — ingest per upload via UI/API.

Output parser: `chunks` → `sourceReferences` (row + per-cell, cap 120/chunk) → setiap sel punya `label | value | rawValue | dateIso | locator`. Ini adalah **sumber kebenaran provenance** untuk seluruh sistem di belakangnya.

## 2. Lapisan LLM (worker — hanya judgment)

`extractDocumentGroups` (document-extraction.ts:721):

1. **Classifier** — 1 panggilan per dokumen: tipe artefak + evidence role, dari ≤12 referensi. Confidence <0,7 atau hint konflik → `needs_review`.
2. **Chunk groups** — partisi content-addressed: group key = sha256(parserVersion + schemaVersion + chunk texts + locators) — tanpa document hash/index, sehingga workbook minggu depan **memakai ulang** grup yang tak berubah lintas dokumen. Batas: ≤32 grup/dokumen, kepadatan via `XASS_EXTRACTION_MAX_GROUP_CHARACTERS` (7000 terbukti live).
3. **Per grup, 2 panggilan** (`extractGroupWithCorrection`:1349):
   - *Group analysis* → facts, summary, health_snapshots, alerts, actions, sheet_interpretation (candidate-only)
   - *Domain evidence* → cost_observations + assurance_observations (milestone/progress/risk)
   - Kepemilikan field ketat (`GROUP_TASK_OWNED_BY`) — field milik task lain tidak pernah diisi dari echo.
4. **Koreksi & retry**: MAX_GROUP_ATTEMPTS=2 + 1 loop koreksi; koreksi dirouting ke task pemilik field. 429/5xx → transient → grup checkpoint `failed` (retryable), requeue backoff ≤300s. Timeout model di-cap **300s** (`llmTimeoutMs`).
5. **Validator fail-closed tunggal** (`validateGroupExtraction`:3602) atas output gabungan: setiap klaim wajib sitasi yang resolve ke referensi parser; peran kolom dibuktikan dari `cell.label`; nilai wajib verbatim/numerik-match; measure harus ada cue di sekitar nilai (`COST_MEASURE_SOURCE_CUES`: RAB/pagu/HPS → approved_baseline, realisasi → actual, pengajuan pembelian → committed); scope butuh provenance; formula cache → review, bukan fakta; **ambiguitas = gap, bukan tebakan**.
6. **Executive summary** — 1 sintesis terakhir dari summary grup tervalidasi.

Provider (`configuredModelProvider`:2952): ollama / ollama_cloud / **openai-compatible (opencode, glm-5.3-flash, dengan `x-opencode-session`)** / gemini / groq — murni config, nol perubahan kode untuk ganti model.

## 3. Deterministic-first: seberapa "menjurus"?

**Jauh — dan semakin jauh secara terarah.** Tiga tingkat:

1. **Parser-level (semua sebelum model)**: struktur tabel, header, drift, formula cache, tanggal — model tidak pernah melihat "lembar Excel mentah"; ia melihat render berlabel yang sudah dinormalisasi.
2. **Deterministic pass** (`deterministicCellClaims`:3262 → `adjudicateDeterministicObservations`:3523): progress + milestone diturunkan **tanpa model** dari baris berlabel — sel persen berbentuk persen di bawah header progress-cue (Actual %/Realisasi), cut-off dari kolom record-date, scope dari kolom WBS — lalu **divalidasi dengan validator yang sama** dan hanya diterima bila scope terbukti. Di korpus 48 workbook: **408 progress + 248 milestone** berpindah total dari model ke deterministik (schema /39). Bila cakupan struktur lengkap (`deterministicCoverageComplete`), prompt domain task eksplisit melarang model mengulang baris spreadsheet.
3. **Deterministik di sisi validasi & aplikasi**: verbatim numeric match, measure cue, scope provenance, RAG hanya dari label literal, normalisasi cost (termasuk E-notasi /47), dan seluruh `runAssuranceAnalysis` + antrean asesmen otomatis (`runAutomaticAssessments`:315 — claim → assess → publish snapshot, **tanpa LLM**).

**Yang tetap wilayah model**: cost observation (pemilihan measure + nilai dari sumber), risk snapshot, facts/alerts/actions naratif, klasifikasi, summary. **Prinsip pembatasnya**: deterministik hanya mengklaim yang bisa dibuktikan validator; sisanya tetap model — dan keduanya bertemu di validator yang sama, tanpa tingkat kepercayaan ganda. Ekstensi /48 (value anchoring cost) memindahkan *penyalinan nilai* cost ke deterministik sementara *judgment measure* tetap di model — melanjutkan garis ini tanpa mengubah filosofi.

## 4. Konsumsi hasil (app — deterministik penuh)

Observasi tervalidasi tersimpan → `runAssuranceAnalysis` (assurance-actions.ts:114) menghitung schedule/wbs/cost comparison + risk assessment + coverage gaps dari keputusan reviewer dan snapshot sebelumnya (`analysis-pipeline.ts` — buildScheduleComparison:304, buildWbsComparison:254, buildProjectBudgetFinding:205, buildRiskSnapshotComparison:373) → overview dashboard membaca snapshot (dashboard/lib/queries.ts, automatic-snapshot-overview.tsx). Antrean otomatis (assessment/route.ts) hanya menyalurkan pekerjaan deterministik ini.

## 5. Karakteristik yang dijamin desain

- Fail-closed: kegagalan grup/parsial = gap jujur + `needs_review`, tidak pernah fakta karangan.
- Model-agnostic: ganti provider = env; deterministic-first membuat pilihan model makin tidak sensitif.
- Cache jujur: reuse hanya grup completed yang identik kuncinya dan lolos re-validasi saat dimuat.
- Setiap angka di overview dapat dilacak ke sel sumber; setiap kekosongan punya alasan eksplisit.
