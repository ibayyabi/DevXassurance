# Plan — Benchmark model murah + naikkan concurrency (untuk agent eksekutor)

Tujuan: dokumen mingguan asli selesai jauh lebih cepat dan murah tanpa kehilangan nilai W5 (SB01 18.13/20.4, SB02 14.25/6, SB03 17.25/8) dan tanpa melonggarkan validator.
Dua bagian: **A** pilih model (ukur, bukan tebak), **B** concurrency. Kerjakan A dulu; B memakai pemenang A.

## Konteks (sudah terbukti, jangan diulang)
- Waktu dokumen didominasi panggilan model: tiap grup = 2 panggilan berurutan (analisis, lalu domain evidence), prompt ±20 ribu karakter, hingga 2 percobaan per grup. Run-2: SB01 14 grup/41 percobaan ≈16 mnt; KEGIATAN 26+ grup/112 percobaan ≈62 mnt.
- Concurrency hard-coded: `MAX_CONCURRENT_PROVIDER_REQUESTS = 2` di `worker/src/services/document-extraction.ts:550` (dipakai di sekitar baris 722 dan 893).
- Satu provider aktif per proses: `XASS_LLM_PROVIDER=openai-compatible`, `XASS_CLOUD_LLM_BASE_URL`, `XASS_CLOUD_LLM_API_KEY`, `XASS_CLOUD_LLM_MODEL` (di `.env.local`). Model sekarang `glm-5.3-flash` (diganti dari `MiMo-V2.6-Flash` yang sudah mati; backup `.env.local.mimo-backup`). Gateway wajib header `x-opencode-session` (sudah dikirim kode) dan menolak tanpa `User-Agent` non-default pada fetch Node polos (tambahkan `User-Agent: devx/1.0` di harness).
- W5 kini diturunkan deterministik walau model gagal (parsial). Jadi benchmark model mengukur **kecepatan, kepatuhan skema, dan kualitas fakta lain**, bukan lagi syarat tunggal W5.
- Model lain dengan nama di daftar opencode (harga $/juta token in/out): `glm-5.3-flash` 0.15/0.50, `glm-5.3-flash-free` 0/0, `deepseek-v4.1-flash` 0.30/1.20, `qwen3.8-flash` 0.15/0.47, `minimax-m3.1-flash-free` 0/0. Model gratis bisa dicabut tanpa pemberitahuan.

## Aturan keras
1. Jangan cetak/simpan secret. Baca env dengan `set -a; . ./.env.local; set +a`; ganti model hanya lewat variabel env proses (`XASS_CLOUD_LLM_MODEL=… node …`), JANGAN edit `.env.local`.
2. Jangan ubah file di `DOKUMEN ASLI/`. Jangan melonggarkan validator, jangan ubah nilai oracle.
3. Tidak ada `supabase db push`/akses cloud. Harness benchmark memakai store memori (tanpa DB).
4. Satu run suite pada satu waktu: `node --test tests/integration/*.test.mjs` (jangan paralel; jangan dua proses sekaligus). Harus 424/424 setelah perubahan kode.
5. Setelah ubah kode: `graphify update .`. Jangan commit/push. Worktree kotor dipertahankan.
6. Hentikan dan laporkan bila provider membalas 429 beruntun atau 400 "Model is unavailable"; jangan retry manual berulang.

## Bagian A — Benchmark model (opsi 1)

### A1. Harness
Buat `.scratch/model-bench/bench.mjs` (hapus setelah selesai atau biarkan di .scratch; jangan di tests/). Pola sama dengan probe sebelumnya:
- `import { loadWorkerModules } from "../../tests/integration/helpers/worker-modules.mjs"`; parse `DOKUMEN ASLI/Pemantau Project/3. KONTROL AKSES/03_Kontrol_Akses_Subcontractor_Weekly.xlsx`, `extractDocumentGroups(job, chunks, parsed.parserMetadata, memoryStore)` dengan store memori (`loadGroups/saveGroup`).
- Bungkus `globalThis.fetch`: tambahkan header `User-Agent`, catat per panggilan: durasi ms, HTTP status, `usage.prompt_tokens/completion_tokens`, jenis tugas (prompt berisi "domain evidence task" = DOMAIN, selainnya ANALYSIS/CLASSIFY), dan apakah isi balasan memuat kunci `assurance_observations` (tugas domain) atau `facts`+`summary` (analisis). Simpan JSON per run di `.scratch/model-bench/result-<model>.json` (tanpa header/secret).
- Dua mode: **GRUP-W5** (hanya chunk 0..22 dengan fetch dipalsukan valid-kosong untuk grup lain, supaya cepat; hanya grup yang memuat "Week: W5" memakai model asli) dan **DOKUMEN-PENUH** (seluruh SB03, semua grup nyata).

### A2. Kandidat dan urutan
Jalankan GRUP-W5 untuk: `glm-5.3-flash` (baseline), `deepseek-v4.1-flash`, `qwen3.8-flash`, `glm-5.3-flash-free`. Ulangi tiap model 2 kali (variasi). Tunggu antar model ≥30 dtk. Hanya 1–2 model teratas lanjut ke DOKUMEN-PENUH.

### A3. Metrik per model (tabel wajib di laporan)
| Metrik | Cara ukur |
|---|---|
| Median / p90 durasi panggilan (detik) | dari log fetch, dipisah ANALYSIS vs DOMAIN |
| Kepatuhan skema domain | % panggilan DOMAIN yang memuat `assurance_observations` dengan 4 array |
| Lolos validator | fakta/progres/milestone yang diterima vs ditolak pada grup W5; salin pesan penolakan teratas |
| Token in/out per grup | dari `usage` (hitung biaya dengan harga di atas) |
| Error | jumlah 400/429/5xx/timeout |
| Hasil W5 | planned/actual terbaca persis (18.13/20.4, 14.25/6, 17.25/8 untuk SB01..03; di SB03: 17.25/8) |

### A4. Kriteria pilih
Pilih model tercepat yang memenuhi SEMUA: kepatuhan skema domain ≥ 95%, nol 400/"unavailable" pada 2 run, nilai W5 persis, dan bukan model yang kebijakan datanya belum dicek bila dokumen nyata akan diunggah (catat sebagai risiko). Bila model gratis menang, tulis risiko pencabutan dan tetapkan model berbayar murah sebagai cadangan.
Output: `.scratch/model-bench/REPORT.md` berisi tabel, rekomendasi satu model utama + satu cadangan, dan perintah untuk menyetel `XASS_CLOUD_LLM_MODEL` (jangan edit `.env.local`; serahkan ke user).

## Bagian B — Concurrency (opsi 2)

### B1. Perubahan kode minimal
Di `worker/src/services/document-extraction.ts`, jadikan batas bisa diatur lewat env, default tetap 2:
```ts
const MAX_CONCURRENT_PROVIDER_REQUESTS = Math.min(
  8,
  Math.max(1, Number(process.env.XASS_PROVIDER_CONCURRENCY ?? "2") || 2),
);
```
Tidak ada perubahan lain pada logika. Tambahkan satu tes di `tests/integration/` (atau perluas tes yang ada) yang membuktikan: default 2, nilai env 3 menaikkan jumlah permintaan serentak maksimum yang teramati pada fetch mock menjadi 3, dan nilai tak valid kembali ke 2. Catatan: konstanta dibaca saat modul dimuat; tes harus mengatur env sebelum memuat modul (lihat pola `loadWorkerModules`).
Tambahkan `XASS_PROVIDER_CONCURRENCY` (komentar singkat) ke `.env.example`.

### B2. Pengukuran
Dengan model pemenang A, jalankan DOKUMEN-PENUH SB03 pada `XASS_PROVIDER_CONCURRENCY` = 2, 3, 4 (satu run per nilai, berurutan, jeda 60 dtk). Catat: total detik, jumlah 429/5xx/timeout, jumlah grup selesai/parsial/gagal, jumlah observasi progres W5 yang benar. Hentikan menaikkan bila 429 muncul atau hasil grup memburuk.
Output: tabel di `.scratch/model-bench/REPORT.md` + nilai konkurensi yang direkomendasikan.

### B3. Catatan risiko untuk laporan
- Lease/heartbeat worker harus tetap sehat saat paralel naik (cek tidak ada `not_owned`).
- Cache grup tidak memuat nama model; jangan ganti model di tengah satu dokumen. Catat bila hasil cache dari model lama terpakai (bersihkan dengan kunci/cache baru bila perlu, laporkan dulu).
- Naik concurrency tidak mengurangi panggilan; hanya memadatkan waktu. Bila 429 dominan, hentikan dan laporkan.

## Di luar lingkup (jangan dikerjakan)
- Multi-model/failover per grup (butuh perubahan cache + audit model per grup).
- Integrasi Jev (menunggu dokumentasi API; calon pemakaian: klasifikasi dokumen dan triase grup).
- Perbaikan teks Overview dan blocker B2/B4/B5/B6.

## Laporan akhir (agent eksekutor)
Ringkas ke user dalam 5–8 baris (Bahasa Indonesia): model terpilih + cadangan, tabel kecepatan/biaya, konkurensi yang aman, hasil W5, status suite, dan risiko. Sebut apa yang tidak sempat diukur.
