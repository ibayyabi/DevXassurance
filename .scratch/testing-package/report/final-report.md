# Laporan Testing Inti XAssurance — T0–T5

Tanggal: 2026-11-08T05:33:12.568Z · Fase offline: **30 pass / 0 fail / 3 blocked** · OFFLINE BELUM HIJAU

## Matriks cakupan (domain × lapisan)

| domain × lapisan | pass | fail | blocked |
|---|---|---|---|
| baseline × app-db | 0 | 0 | 1 |
| baseline × validate | 2 | 0 | 0 |
| cache × extract | 1 | 0 | 0 |
| core × parse | 6 | 0 | 0 |
| cost × extract | 1 | 0 | 0 |
| cost × validate | 3 | 0 | 1 |
| honesty × validate | 6 | 0 | 1 |
| multi-domain × validate | 1 | 0 | 0 |
| risk+action × validate | 10 | 0 | 0 |

## Fase live (bukti kualitas model nyata)

- Dokumen: `DOKUMEN ASLI/Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx`
- Model: `openai-compatible/gemma-4-26b-a4b-it` · 61 request · 430622 input / 95807 output token · stop: `request_cap`
- Ekstraksi selesai: false · cost terbit: **0** · progress: 0 · milestone: 0 · peringatan kualitas: 0

## Temuan (blocked = butuh keputusan produk, tidak di-patch diam-diam)

- **T1.2b-normalization-e-notation** [product] — normalizeCostAmount parses Excel scientific-notation values (1.0767E7) so real-workbook cost amounts become comparable
  - all 17 published observations have normalized_amount=null; values like '3.8E7' split into two digit runs in normalizeCostAmount (src/features/assurance/lib/cost-evidence.ts)
- **T3.4-baseline-acceptance-boundary** [env] — full baseline acceptance persists to cost_baselines and appears in comparison RAG
  - not exercised: cost_baselines persistence and comparison RAG are application/database decisions; offline package runs without a database
- **T4.2b-formula-review-marker** [product] — formula_cache_review_required marker fires so the document lands in needs_review (worker/README: cached cost values are not freshness proof)
  - quality_warnings for the row-cited cached formula: (none - the row-level citation carries the cache status only as text annotation)

## Log self-healing

```
# Healing log

Started 2026-11-08T05:18:54.506Z

```

## Batas jujur laporan ini

- Lapisan aplikasi (overview/DB/acceptance baseline) tidak diliputi fase offline — lihat T3.4 blocked dan `live/constraints.md`.
- Bukti kualitas model terbatas pada dokumen yang di-live-kan (korpus uji = Smart Building). Generalisasi ke proyek baru tetap ranah pilot.
- Mock provider offline membuktikan RANTAI (parser→validasi→publish), bukan kualitas model.
