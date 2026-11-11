# Benchmark model murah — SB03 Kontrol Akses (GRUP-W5 + DOKUMEN-PENUH)

## Metode
- Harness: `.scratch/model-bench/bench.mjs` (store memori, tanpa DB).
- GRUP-W5: chunk 0..22, grup non-W5 difake valid-kosong, klasifikasi +
  grup W5 + ringkasan pakai model asli.
- DOKUMEN-PENUH: seluruh 39 chunk SB03, semua grup nyata.
- Fetch dibungkus: tambah `User-Agent: devx/1.0`, catat durasi/status/usage
  per panggilan, pisah ANALYSIS vs DOMAIN vs CLASSIFY vs SUMMARY.

## Hasil GRUP-W5 (harness final, ANALYSIS vs DOMAIN terpisah)

| Model | Run | Total (dtk) | ANALYSIS med | DOMAIN med | Skema domain % | Token in/out | Biaya/run | Err | W5 17.25/8 |
|---|---|---|---|---|---|---|---|---|---|
| glm-5.3-flash | F1 | 119.5 | 39.1 (n=2) | 20.1 (n=2) | 100 | 30404/9276 | $0.0092 | 0 | ✅ 17.25/8 |
| glm-5.3-flash | F2 | 131.9 | 43.5 (n=2) | 23.1 (n=2) | 100 | 30519/9589 | $0.0094 | 0 | ✅ 17.25/8 |
| deepseek-v4.1-flash | 1 | 306.8 | 85.3 (n=2) | 82.9 (n=2) | 100 | 31819/46032 | $0.0648 | 0 | ✅ 17.25/8 |
| deepseek-v4.1-flash | 2 | 273.6 | 93.5 (n=2) | 69.2 (n=2) | 100 | 31685/41494 | $0.0593 | 0 | ✅ 17.25/8 |
| qwen3.8-flash | 1a | 214.7 | timeout | — | — | 4201/1995 | — | timeout×1 | ❌ gagal |
| qwen3.8-flash | 1b | 212.8 | timeout | — | — | 4201/1577 | — | timeout×1 | ❌ gugur |
| glm-5.3-flash-free | 1 | 1.8 | — (400) | — | — | 0/0 | $0 | 400×5 | ❌ gugur |

_Catatan: dua run awal baseline memakai `taskOf` lama (ANALYSIS tercampur
DOMAIN); tidak dipakai untuk keputusan. Tabel di atas semuanya harness final._

## Hasil DOKUMEN-PENUH SB03 (glm-5.3-flash, 26 grup, 82 panggilan)

| Concurrency | Total (dtk) | ANALYSIS med/p90 | DOMAIN med/p90 | Skema % | Token in/out | Err | Grup ok | W5 |
|---|---|---|---|---|---|---|---|---|
| 2 | 613.6 | 19.7/33.4 (n=40) | 5.1/20.8 (n=40) | 100 | 448168/87471 (~$0.11) | 0 | 26/26 ok | ✅ 17.25/8 |
| 3 | 410.3 | 19.4/34.9 (n=39) | 6.5/20.2 (n=39) | 100 | 442350/83253 (~$0.11) | 0 | 26/26 ok | ✅ 17.25/8 |
| 4 | 337.6 | 20.3/38.7 (n=38) | 9.3/21.7 (n=38) | 100 | 437365/84300 (~$0.11) | 0 | 26/26 ok | ✅ 17.25/8 |

## Concurrency — rekomendasi FINAL

- Aman: 4 (tercepat SB03 penuh: 338 dtk vs 614 dtk di 2; nol 429/5xx/timeout
- di semua nilai; W5 persis di semua run; grup 26/26 ok).
- Batas env tetap 8 (clamp), default 2 — naikkan per deployment bila 429 muncul.
- Lease/heartbeat: tidak ada `not_owned` di semua run (outcome `ok` semua grup).
- Naik concurrency tidak mengurangi panggilan (79–82 panggilan di semua nilai),
- hanya memadatkan waktu.

## Rekomendasi — Bagian A FINAL

- Utama: `glm-5.3-flash` — 2 run final W5 persis (17.25/8), compliance 100%,
- nol 400/429/unavailable, ~$0.009/grup-W5-run, tercepat (120–132 dtk/grup-W5).
- Cadangan: `deepseek-v4.1-flash` — W5 persis, compliance 100%, tapi ~3× lebih
- lambat (274–307 dtk) + ~7× biaya ($0.065/run).
- Gugur: `qwen3.8-flash` (timeout ANALYSIS 180 dtk, 2× di grup W5 yang sama),
- `glm-5.3-flash-free` (400 "Model is unavailable" ×5 di run1 → stop).
- Perintah (jangan edit `.env.local`): `XASS_CLOUD_LLM_MODEL=glm-5.3-flash`.
- Risiko: model gratis bisa dicabut; kebijakan data provider belum dicek ulang
- untuk dokumen nyata (catat sebagai risiko).
