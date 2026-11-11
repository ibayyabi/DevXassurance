# Paket Testing Inti XAssurance — T0–T5

**Tujuan**: membuktikan core function dan core value proposition — setiap domain (cost, risk, baseline, progress) menempuh rantai penuh `bukti → parse → ekstraksi → validasi fail-closed → observasi siap-publish`, dari **fixture smart-building-itb** dan **dokumen asli `DOKUMEN ASLI/`**, dengan kejujuran gap sebagai bagian yang diuji.

**Status**: offline-first. Fase live punya constraint tersendiri (lihat `live/constraints.md`, dibuat setelah fase offline hijau).

## Aturan mutlak (mengikat, termasuk untuk self-healing)

1. **Dilarang melonggarkan validator, worker, prompt, atau expected-value untuk membuat tes lulus.** Kegagalan harus diperbaiki di akar masalahnya (bug tes, bug harness, atau bug produk) atau dilaporkan BLOCKED dengan konteks.
2. Offline = nol jaringan, nol baca `.env*`, nol DB. Mock provider hanya membalas prompt model dengan respons terskrip — bukan bukti kualitas model; bukti kualitas = fase live.
3. Perubahan parser/produk wajib menjaga: `node --test tests/integration/*.test.mjs` hijau penuh + kedua corpus sweep menahan hitungan derivasi (fixture 408 progress + 248 milestone; asli 168/72) + `npx tsc --noEmit`.
4. Parser harus **generik**: tidak boleh di-overfit ke satu dokumen. Korpus uji generality = 12 subsistem `Pemantau Project/` + `Dokumen/` multi-format (PDF/PPTX/DOCX).
5. Setiap hasil tes dicatat dengan status `pass|fail|blocked` + bukti (nilai, source id, string penolakan) — bukan sekadar boolean.

## Struktur

```
runner.mjs        — orkestrator: jalankan modul tes, agregasi, report JSON+MD
heal.mjs          — self-healing: dispatch omp headless atas kegagalan, re-run, eskalasi
helpers.mjs       — kontrak bersama: loadModules, simulator mock, store, result schema
tests/t0-corpus.mjs    — inventaris + parse seluruh korpus (fixture + asli, semua format)
tests/t1-cost.mjs      — rantai cost: Pengajuan (fixture + asli) → cost_observations tervalidasi
tests/t2-risk-mom.mjs  — rantai risk+action: MoM → risk_snapshots + actions tervalidasi
tests/t3-baseline.mjs  — peran baseline: observasi baseline + perbandingan tingkat worker
tests/t4-honesty.mjs   — kejujuran: fabrikasi ditolak, formula tak segar tak jadi bukti, drift rows tak teratribusi
tests/t5-flow.mjs      — alur otomatis multi-dokumen satu proyek (tanpa Tinjauan Assurance manual)
report/           — report.json, report.md, healing-log.md (output, jangan di-commit isinya manual)
```

## Kontrak modul tes

```js
// tests/tN-*.mjs
import { defineTest } from "../helpers.mjs";
export default defineTest({
  id: "T1-cost",
  async run(ctx) {
    // ctx.parse(path) → { ok, chunks, parserMetadata } (buffer dari file, parseDocumentBuffer)
    // ctx.extract(job, chunks, metadata) → extractDocumentGroups dengan mock provider terskrip per-test
    // ctx.add({ id, domain, layer, doc, status, expected, actual, details })
    // ctx.modules → { parseDocumentBuffer, extractDocumentGroups, processDocumentJob }
  },
});
```

## Mock provider (extraction simulator)

Meniru pola `tests/integration/evidence-provenance.test.mjs`: respons terskrip yang **membaca `SOURCE_REFERENCES_JSON` dari prompt nyata** dan mengutip `source_id` + nilai **verbatim dari parser output** (digit-for-digit — validator menolak yang tidak persis). Konfigurasi per tes menentukan aturan pemilihan (header cue → measure), sehingga simulator generik antar dokumen. Prompt yang harus ditangani: classification (`Classify the entire document`), executive summary (`Create a concise whole-document assurance summary`), group analysis (`Task: analyze this bounded group`), domain evidence (`Task: collect every source-backed cost and assurance observation`).

## Lapisan yang diliputi vs tidak

| Lapisan | Fase offline | Fase live |
|---|---|---|
| Parser (semua format) | ✅ penuh | — |
| Ekstraksi + validasi per domain (model terskrip) | ✅ penuh | ✅ kualitas model nyata |
| Kejujuran fail-closed | ✅ penuh | — |
| Assessment otomatis + overview (DB/app) | ❌ butuh DB — constraint live | ⚪ opsional, hanya proyek E2E khusus |
