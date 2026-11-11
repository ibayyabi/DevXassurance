# Constraint fase live (API hit) — paket testing inti

Fase live HANYA berjalan setelah fase offline hijau, dan tunduk pada kontrak berikut. Fase live menjawab satu pertanyaan yang tidak bisa dijawab offline: **apakah model nyata mampu mengekstraksi domain-domain itu dari dokumen asli** (bukti kualitas, bukan bukti rantai — rantai sudah dibuktikan offline).

## 1. Yang diizinkan

| Sumber | Diizinkan | Batas |
|---|---|---|
| LLM provider (konfigurasi `.env.local` aplikasi: GLM glm-5.3-flash) | ✅ untuk ekstraksi dokumen terpilih | Total **≤ 500 ribu input token** untuk seluruh fase live (hard cap di dispatcher) |
| Supabase remote | ⚪ **default TIDAK**. Hanya bila demo overview diperlukan: tulis HANYA ke proyek E2E khusus `25b98698-ddd5-40ed-8cb9-3f71fad27b3c` — dilarang menyentuh tabel/row proyek lain | — |

## 2. Hard stop (dispatcher wajib berhenti seketika)

- HTTP 429 / quota exceeded → stop, requeue tidak dilakukan, catat di report
- Total input token melewati ceiling → stop sebelum request berikutnya
- HTTP 401/403/404 → stop (konfigurasi bermasalah, bukan kualitas)
- `finish_reason: length` berulang 2× pada grup yang sama → skip grup, jangan loop
- Setiap prompt identik dikirim maksimal 2× (satu attempt + satu koreksi) — anti-loop

## 3. Lingkup dokumen live ( hemat, berurutan prioritas)

1. `Pengajuan Pembelian...xlsx` (asli) — **cost**: apakah model menemukan role cue & nilai tanpa bantuan simulator (perkiraan ~300–400k token; jika ceiling tak cukup, jalankan subset sheet via env grup)
2. `All Minutes of Meeting Smart Building.docx` — **risk/action** pada narasi nyata
3. Satu workbook mingguan `Pemantau Project/` — **progress/milestone** live (korpus termudah; paling murah)

Dokumen lain TIDAK di-live-kan hari ini (rasio biaya/nilai rendah; parser+rantai sudah tercakup offline).

## 4. Artifacts yang wajib disimpan

- `live/live-run-summary.json` — jumlah request, token in/out per request, status, lastError per grup (pola `.local-evaluation/final-testing/live-asli-cost/live-run-summary.json`)
- `live/live-attempts.jsonl` — ledger per request
- Report live membandingkan: observasi yang diterbitkan model nyata vs oracle offline (nilai dari `expected-results.json` / verifikasi lokal)

## 5. Yang TIDAK boleh dilakukan fase live

- Retry massal file yang sama untuk mengejar hasil lebih baik
- Mengubah validator/prompt agar lulus
- Menulis ke DB produksi atau proyek selain proyek E2E khusus
- Menjalankan ulang tanpa mencatat — setiap request masuk ledger

## 6. Kriteria sukses fase live

- Cost: ≥1 cost observation terbit dari model nyata di dokumen mana pun yang di-live-kan, dengan nilai verbatim + sumber terlacak; kegagalan dicatat dengan string penolakan (bukan diam)
- Risk/action: ≥1 observasi per domain dari MoM
- Progress: derivasi deterministik live tidak lebih rendah dari offline (168/72 tetap)
- Semua di atas dengan ≤500k token dan tanpa pelanggaran hard stop
