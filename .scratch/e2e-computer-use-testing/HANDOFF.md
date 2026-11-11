# Handoff — E2E Computer-Use Testing: Smart Building ITB

Tanggal handoff: 2026-11-04. Branch: `ticket/04-risk-snapshot-comparison`.
Penguji sebelumnya: ZCode session (browser-use IAB). Lanjutkan dari **Bagian 5 (W5)**.

---

## 1. Objektif & sumber kebenaran

- Buktikan pipeline: upload bukti → review `needs_review` → pilih bukti → assurance per cut-off → **Overview/chart yang jujur**.
- Fixture golden: `demo-evidence-fixtures/smart-building-itb/` — pembanding ada di `expected-results.json` (**JANGAN di-upload**; juga jangan upload `generator/` atau arsip zip).
- Skenario lengkap & aturan penguji: lihat prompt skenario pengguna (bagian "Skenario E2E ideal: Smart Building ITB"). Aturan wajib yang masih berlaku:
  - Murni GUI via computer use; **dilarang tulis DB / manipulasi state**.
  - Jangan bulk-accept tanpa verifikasi sumber; jangan isi angka manual agar test lulus.
  - Berhenti & laporkan saat 429/quota; jangan retry massal file yang sama.
  - Satu proyek uji: **"E2E testing building smart"** (id `25b98698-ddd5-40ed-8cb9-3f71fad27b3c`).

## 2. Environment (terverifikasi 2026-11-04)

| Komponen | Status |
|---|---|
| App | `http://localhost:3000` (Next dev, jalan) |
| Worker parser | terintegrasi (route API), versi provenance per-sel |
| n8n | jalan di :5678 (Docker) |
| Supabase | terhubung (remote, ref `oaoevvwwjvcnjlonltcw`) |
| Migrasi `202611030001_assurance_cutoff_period.sql` | **sudah diterapkan** via `supabase db push` (kolom `cutoff_precision` ada) |
| LLM provider | dikonfigurasi di `.env.local`; **catatan: submission pertama gagal karena model terpakai gpt-oss-20b, seharusnya gpt-oss-120b** — 1 file baseline (`Perhitungan dari Spesifikasi...xlsx`) berstatus **Gagal** permanent (jangan di-retry tanpa arahan user) |
| Login | akun uji: `ibayganteng@gmail.com` (password dari user di sesi; jangan ditulis di file) |

## 3. State aplikasi saat ini

Dokumen (6): semua kecuali 1 berstatus **Selesai**:

| Dokumen | Jenis (dikonfirmasi reviewer) | Status | Item |
|---|---|---|---|
| KEGIATAN SMART BUILDING.xlsx | Schedule (Baseline Disetujui) | Selesai | 85 (2 diterima terverifikasi; sisanya pending) |
| Perhitungan dari Spesifikasi...xlsx | Not sure | **Gagal** (model mismatch) | — |
| Pengajuan Pembelian Hardware...xlsx | Procurement Request (Bukti Pendukung) | Selesai | 10 |
| Spesifikasi Teknis...xlsx | Procurement Request* | Selesai | 8 |
| 01_Alarm_...Weekly.xlsx (W4) | Progress Report | Selesai | 11 |
| MoM_2026-10-09_Diskusi_Teknis.docx (W4) | Meeting Minutes | Selesai | 19 |

*Catatan: sebelumnya direkomendasikan "Approved Baseline" tapi dikonfirmasi "Procurement Request" — tidak memblokir (ekstraksi evidence-led).

Tinjauan assurance: **"9 Oktober 2026 Assurance Review"** sudah dibuat; bukti tersimpan:
- Baseline Disetujui: KEGIATAN SMART BUILDING.xlsx
- Periode Berjalan: 01_Alarm W4 + MoM W4
- Analisis sudah dijalankan (deterministik, tanpa biaya LLM). Hasil: semua domain "Perlu Bukti Tambahan"/coverage gap — perilaku jujur, benar.

Overview proyek: "Perlu Bukti Tambahan — Bukti belum lengkap", chart "Grafik tidak tersedia" dengan alasan eksplisit. ✅ sesuai skenario.

## 4. Temuan penting (masih terbuka)

1. **DATA GAP (Budget):** Tidak ada kandidat baseline biaya, padahal sumber memuat `Master Hardware!L33 = 1.309.670.793` dan GRAND TOTAL B58 (terverifikasi lokal). Semua `cost_observations` ditolak worker: "measure does not match its cited source". Sistem jujur (tidak mengarang), tapi ini gap terhadap objektif MVP.
2. **FAIL (Schedule/progress):** Nilai literal W4 `Weekly Report!C7=11,45%`, `D7=12,50%`, `E7=+1,05 pp` (dan `PM Summary!B6=0.125`) **tidak tersimpan sebagai observasi progress terstruktur** → hasil assurance tidak menampilkan 12,50% di mana pun (`has125=false` di seluruh main). Ringkasan dokumen mengutipnya secara naratif (sumber 23). Sesuai skenario: dicatat, jangan diisi manual.
3. Milestone: baseline tanggal hanya match untuk 3 milestone (Administrative closeout/Kick-off/Project closeout); sisanya baseline "—" karena observasi milestone baseline ditolak (kutipan tidak mengandung tanggal). Prakiraan dari MoM W4 terkutip baik.
4. **Usability:** label "**WBS null**" tampil di bagian "Progres dilaporkan"; metadata dokumen hanya presisi bulan (`2026-09-01`) — tidak ada cut-off mingguan pada metadata (keterbatasan yang diminta dicatat skenario).
5. **Usability/automation:** metadata dokumen berada di accordion bersarang ("Metadata dokumen dan detail pembacaan" → "Periksa metadata") dan `<select>` native tidak bisa dioperasikan via Playwright/IAB — konfirmasi metadata dilakukan manual oleh user.
6. Dev overlay Next.js menampilkan "**2 Issues**" (kemungkinan console error) — belum diidentifikasi.
7. Data Quality Audit sheet menyebut 403 sel formula `cached_empty` — warning tampil jujur; fakta yang mengutip formula ditolak sistem (perilaku benar).

## 5. Lanjutan: Langkah W5 (PEKERJAAN BERIKUTNYA)

User (manusia) yang melakukan upload file — IAB tidak bisa membuka file chooser. Agent mengerjakan sisanya.

1. Minta user upload 2 file dari `sessions/2026-10-16_w5/`: `MoM_2026-10-16_Diskusi_Teknis.docx` + `01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx` (nama sama dengan W4 — memang disengaja).
2. Verifikasi di Evidence: W4 tidak tertimpa; W5 = dokumen/snapshot terpisah; keduanya bisa dibedakan dari detail (periode/cut-off). Jika UI hanya menampilkan nama sama + periode bulan sama → catat sebagai **masalah usability/identifikasi**.
3. Review item `needs_review` W5 bila ada. Pembanding W5: planned **18,13%**, actual **20,40%**, variance **+2,27 pp**, RAG Green; actual naik 12,50→20,40 (+7,90 pp) — dari `expected-results.json`.
4. Di Assurance → "Tinjauan baru" → tanggal cut-off **2026-10-16** → pilih baseline (KEGIATAN) + Periode Berjalan (Alarm W5 + MoM W5) → Simpan pilihan bukti → Jalankan analisis.
5. Gunakan pemilih tinjauan (chip "9 Oktober 2026" di atas) untuk berpindah W4↔W5; pastikan nilai tidak tercampur.
6. Cek Overview: titik/perubahan antar-review hanya untuk metrik yang tersedia; chart kosong harus ada penjelasannya.
7. Jika kuota masih aman SETELAH W5 selesai: opsional tambah SB02 Kamera W4–W7 (`02_Kamera_Pengawasan_Subcontractor_Weekly.xlsx`) untuk uji Amber→Red; pembanding ada di skenario. Lalu W6/W7 penuh hanya bila user setuju.
8. Susun laporan final sesuai format skenario (bagian 7): Environment / Ringkasan / Skenario (langkah, cut-off, harapan, aktual, PASS/FAIL/BLOCKED/DATA GAP, screenshot) / Kuota.

## 6. Playbook teknis computer-use (IAB) — PENTING

Bootstrap setiap call `mcp__node_repl__js` (kernel baru tiap call):

```js
const root = process.env.ZCODE_PLUGIN_ROOT ?? process.env.CLAUDE_PLUGIN_ROOT;
const { pathToFileURL } = await import("node:url");
const { join } = await import("node:path");
const { setupBrowserRuntime } = await import(pathToFileURL(join(root, "scripts", "browser-client.mjs")).href);
await setupBrowserRuntime({ globals: globalThis });
const browser = await agent.browsers.get("iab");
const tabs = await browser.tabs.list(); // pilih tab by id/url (jangan by posisi)
const tab = await browser.tabs.get(<id>);
```

Jebakan yang sudah diketahui & solusinya:

- **DOM terduplikasi** (desktop+mobile/portal): hampir semua elemen ada 2 instance, satu `display:none`. Locotor Playwright `.filter({visible:true})` kadang menolak elemen yang jelas visible (khususnya `<select>`). Solusi andal:
  - Baca posisi via `tab.playwright.evaluate(() => {...getBoundingClientRect()...})` (read-only), lalu klik dengan **`tab.cua.click({x,y})`**.
  - Tombol Terima/Tolak item: selector atribut `[aria-label*="Tinjau <uuid>"] [aria-label*="Terima"]` + `.filter({visible:true})` berfungsi.
- **`<select>` native** (jenis artefak, peran, filter dropdown): TIDAK bisa dioperasikan (popup native tertangani IAB). Delegasikan ke user, atau komposisi klik+keyboard belum berhasil. Checkbox & input tanggal (`fill` OK) berfungsi normal.
- **Accordion bersarang** di dialog dokumen: buka "Metadata dokumen dan detail pembacaan" lalu "Periksa metadata" (klik via `getByText(...).filter({visible:true}).first().click()` — berfungsi).
- **Scroll**: `cua.scroll` kadang timeout 30 s; anchor di dalam kontainer yang mau discroll (mis. x=900,y=690 untuk dialog kanan). `PageDown` butuh fokus di area yang tepat.
- **Navigasi halaman**: `tab.goto(URL)` ke URL yang sudah terverifikasi lebih stabil daripada klik link dalam state dalam (link step di Evidence page kadang tak terlihat). URL pola: `/app/projects/25b98698-.../{dashboard,documents,assurance}`.
- **Read text besar**: `document.querySelector("main").textContent` menggabungkan SEMUA section (SPA) — gunakan `indexOf` untuk potong segmen.
- Viewport saat ini 1280×1000 (diperbesar dari 720 utk interaksi metadata); `setViewportSize` tersedia.
- Screenshot evidence: simpan ke `gui-test-screenshots/` (sudah ada t1–t15, lihat Bagian 7).

## 7. Artefak

- Screenshot: `gui-test-screenshots/t1_overview_awal.png` … `t15_overview_scroll.png` (nama self-describing: status baseline, dialog metadata, panel baseline biaya, hasil analisis W4, Overview pasca-W4).
- Verifikasi sumber lokal (python/openpyxl): `Master Hardware!L33=1309670793`; `Weekly Report!C7/D7/E7` W4 = 0.1145/0.125/0.0105; W5 C8/D8 dst. lihat `expected-results.json`.

## 8. Aturan pelaporan

- Status: `PASS / FAIL / BLOCKED / DATA GAP` (definisi di skenario).
- Jangan tampilkan kredensial; nama provider/model boleh (tanpa key).
- Setiap temuan wajib: langkah, file, cut-off, aktual vs harapan, screenshot, dugaan sumber (tandai sebagai dugaan).
