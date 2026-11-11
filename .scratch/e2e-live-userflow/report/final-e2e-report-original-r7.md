# Laporan E2E dokumen asli — R7

**Hasil: HONEST-GAP.** Pengukuran dijalankan 2026-11-11 pada branch `development`, HEAD `5ceb4dd6887a3b631d832768d2fc5758e7329119`, memakai Supabase lokal saja. Proyek baru: `E2E Original R7 Concurrency 4` (`e6b7a63d-2519-40f8-9ba1-6884b48331e8`). Model `glm-5.3-flash`; `XASS_PROVIDER_CONCURRENCY=4` aktif melalui runtime override karena variabel itu tidak ada di `.env.local` (file tidak diubah). Empat file asli diunggah satu per satu sesuai urutan SB01, SB02, SB03, KEGIATAN; hash cocok dengan R6, tidak ada file sumber yang diubah. Reviewer mengonfirmasi ketiga weekly sebagai `current` / 2026-10-16 dan KEGIATAN sebagai `baseline` / 2026-09-18. Semua dokumen berakhir `needs_review`; tidak ada item/fakta yang diterima manual.

## Durasi dan hasil ekstraksi

Durasi dihitung dari klik Unggah sampai `ai_jobs.completed_at`; semua waktu UTC. Percobaan grup adalah jumlah `document_extraction_groups.attempt_count`; percobaan job dicantumkan terpisah dan bukan retry manual.

| Dokumen | R7 durasi | R7 grup selesai/gagal/total | R7 percobaan job/grup | R7 terminal 429/5xx/timeout | R7 status | R6 durasi | R6 grup selesai/gagal/total | R6 percobaan grup | Δ durasi |
|---|---:|---:|---:|---:|---|---:|---:|---:|---:|
| SB01 — Alarm Kebencanaan | 21m30.247s | 28/0/28 | 2/65 | 0/0/0 | `needs_review` | 8m09.182s | 14/14/28 | 41 | +13m21.065s |
| SB02 — Kamera Pengawas | 7m47.993s | 24/0/24 | 1/36 | 0/0/0 | `needs_review` | 10m12.904s | 10/14/24 | 38 | −2m24.911s |
| SB03 — Kontrol Akses | 7m21.538s | 17/0/17 | 1/29 | 0/0/0 | `needs_review` | 7m41.839s | 6/12/18 | 31 | −20.301s |
| KEGIATAN | 22m24.629s | 31/0/31 | 1/59 | 0/0/0 | `needs_review` | 23m02.518s | 6/25/31 | 57 | −37.889s |

R7 berakhir dengan 100/100 grup berstatus `completed`; R6 36/101. Tidak ada status grup `partial` pada R7. Ini adalah perubahan status grup, bukan bukti cakupan domain lengkap: di KEGIATAN, 27/31 grup `completed` tetap memiliki `quality_warnings`. Percobaan job SB01 = 2; sistem melanjutkan otomatis, tidak ada retry manual. Tidak ada terminal 429, 5xx, timeout, atau `not_owned` pada kolom error job/grup; semua empat `ai_jobs.error_code/error_message` kosong. Tidak ada rangkaian 429 yang terlihat pada status tersimpan. Log stdout Next worker tidak dapat dibaca lewat `proc://`, jadi telemetri percobaan HTTP provider yang pulih tidak dapat dihitung.

## S2 — nilai W5 dan observasi

| Dokumen | Planned R7 (R6) | Actual R7 (R6) | Periode / tanggal | Sitasi nilai |
|---|---:|---:|---|---|
| SB01 — Alarm Kebencanaan | 18.13 (18.13) | 20.4 (20.4) | W5 / 2026-10-16 | `Weekly Report!C8` / `D8` |
| SB02 — Kamera Pengawas | 14.25 (14.25) | 6 (6) | W5 / 2026-10-16 | `Weekly Report!C8` / `D8` |
| SB03 — Kontrol Akses | 17.25 (17.25) | 8 (8) | W5 / 2026-10-16 | `Weekly Report!C8` / `D8` |

Keenam baris DB tepat sama dengan oracle; `as_of_date=2026-10-16`, `period_label=W5`; rentang baris yang disimpan `Weekly Report!A8:M8`. Nilai tidak dimasukkan manual. Snapshot tidak memiliki marker `conflicting_observations`; 47 status perhitungan progres semuanya `unassessed` karena aturan RAG belum disetujui.

| Dokumen | Cost R7/R6 | Milestone R7/R6 | Risk R7/R6 | Progress R7/R6 |
|---|---:|---:|---:|---:|
| SB01 | 0/0 | 1/0 | 1/1 | 18/18 |
| SB02 | 0/0 | 1/1 | 1/1 | 16/22 |
| SB03 | 0/0 | 0/1 | 1/1 | 16/16 |
| KEGIATAN | 0/0 | 66/99 | 0/0 | 27/46 |
| **Total** | **0/0** | **68/101** | **3/3** | **77/102** |

## P1 — grup ber-warning tetap aman terhadap klaim cakupan

Tiga contoh nyata dari SB01; semuanya `completed` walau ada `quality_warnings`:

| Grup / chunk | Potongan sumber asli | Peringatan yang tersimpan | Cakupan grup |
|---|---|---|---|
| 5 / 5–7 | `Workplan & Gantt`: WBS 1.2, baseline finish 2026-10-16, weight 8%, complete 95%. | Beberapa `facts[*].original_value` tidak cocok secara numerik dengan sumber kutipan. | Budget, progress, risk, schedule: `unprocessed`. |
| 18 / 32 | `Issue Risk & Change`: R-002, 2026-10-13, “Panel FACP baru tumpang tindih dengan sistem alarm eksisting gedung”. | `risk_snapshots[0/1].raw_value` tidak ditemukan pada excerpt yang dikutip; keduanya dikecualikan. | Risk: `unprocessed`; domain lain `absent` untuk grup ini. |
| 22 / 36 | `PM Summary`: “Next Critical Milestone: 1.2 Dokumen desain teknis disetujui — 16-Oct-2026”. | Tanggal milestone tidak dapat diatribusikan ke kolom due/event-date pada baris kutipan. | Budget, progress, risk, schedule: `unprocessed`. |

Cakupan dokumen SB01 tetap `unprocessed` untuk keempat domain. Snapshot R7 tidak mengubah warning tersebut menjadi klaim “tidak ada risiko/anggaran”.

## Snapshot dan hitungan risiko

Snapshot utama cutoff 2026-10-16: generation 4, ID `543ed001-1665-4fe9-87b0-163fcce2227d`, status `partial`, `coverage_complete=false`, empat sumber, diterbitkan 2026-11-11 15:35:13 UTC. Job otomatis berhasil; snapshot baseline cutoff 2026-09-18 generation 1 juga `partial`.

- **Budget — `more_evidence_required`:** tidak ada baseline biaya yang disetujui reviewer; label metadata “Baseline Disetujui” saja tidak mengaktifkan cost baseline. Coverage baseline `ambiguous_conflicting`.
- **Schedule — `more_evidence_required`:** belum ada tanggal baseline disetujui dan tanggal forecast pada scope yang sama; coverage `unprocessed`.
- **Risk — `more_evidence_required`:** dibutuhkan risk register terkini atau pernyataan risiko periode berjalan; coverage current `unprocessed`, baseline `ambiguous_conflicting`.
- Snapshot menyimpan 68 milestone dan 3 observasi risiko; tidak ditemukan klaim “No risk observations…” atau “No budget observations…” untuk grup current. Overview menjelaskan status domain sebagai cakupan bukti, bukan kondisi sehat.
- Kartu domain Risiko menampilkan 3 observasi dari 3 sumber, sama dengan 3 baris risiko DB; hitung ganda tidak terlihat. Namun dua dokumen berbeda sama-sama memakai ID lokal `R-001` dengan deskripsi berbeda (API kamera dan kapasitas elevator). `risk_item_findings` hanya berisi dua canonical ID; `R-001` berstatus `period_not_comparable` dengan current/previous null, sedangkan R-002 terwakili. Ini indikasi risiko penggabungan/undercount lintas dokumen, bukan bukti double-count pada kartu. Jalur T6 `openCritical/openHigh` tidak dapat diuji secara bermakna karena ketiga baris tidak memiliki status/rating.

## S4 — Overview

URL: `http://localhost:3000/app/projects/e6b7a63d-2519-40f8-9ba1-6884b48331e8/dashboard?assessment=2026-10-16`.

- Tabel perbandingan menampilkan enam angka benar, W5, dan tanggal 16 Oktober 2026. Label perbandingan bersih: “Kontrol Akses”, “Kamera Pengawas”, “Alarm Kebencanaan”.
- Screenshot default tidak menampilkan string validator Inggris mentah; teks teknis mentah masih ada jika bagian `<details>` “Rincian teknis” dibuka. Kartu sumber di bawah tabel masih memakai nama file mentah, mis. `02_Kamera_Pengawas_Subcontractor_Weekly.xlsx`.
- Tidak ada verdict kesehatan proyek. UI menyebut progres belum dinilai karena aturan RAG belum disetujui dan menegaskan observasi bukan status kesehatan terverifikasi.
- Screenshot full-page: `.scratch/e2e-live-userflow/report/shot-original-r7-overview.png`.

## Batas pengukuran

Token per dokumen dan jumlah percobaan HTTP/provider tingkat rendah tidak tersedia pada metadata; tidak diestimasi. Percobaan grup terukur pada tabel di atas. Perbandingan R6/R7 adalah observasi dua run, bukan eksperimen terkontrol yang mengisolasi efek patch dari variasi respons provider. Tidak ada perubahan kode, `.env.local`, validator, atau `DOKUMEN ASLI/`; tidak ada commit. Build terbaru sudah berhasil; suite penuh tidak dijalankan sesuai instruksi. Pemeriksaan `not_owned` mencakup tabel job/grup; stdout worker tidak tersedia dari managed service.

**Verdict: HONEST-GAP — P1/P2 menaikkan status grup selesai dari 36/101 menjadi 100/100, tetapi tidak menaikkan kelengkapan observasi bersih (milestone 101→68, progress 102→77); tidak ada klaim nol risiko/anggaran yang menyesatkan, namun ID risiko `R-001` lintas dokumen berpotensi menggabungkan dua risiko berbeda.**
