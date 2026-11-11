# B5 — Biaya 0 pada proyek R7 dan penurunan observasi R6→R7 (diagnosis)

Hanya-baca. Tidak ada kode, `.env.local`, `DOKUMEN ASLI/`, atau DB yang diubah; tidak ada unggahan; tidak ada server/worker yang direstart.

Data: proyek R7 `E2E Original R7 Concurrency 4` (`e6b7a63d-2519-40f8-9ba1-6884b48331e8`), pembanding R6 `E2E Original R6 Concurrency 4` (`8a6efca0-1223-469e-b84d-c2f44ca4e7a8`), dokumen HPS `37cd9e1d-bff7-4e5e-a4c1-c72077d90273` (proyek `89ea311b-9216-47e9-97a5-02c29e7b9827`), tabel `document_chunks`, `document_extraction_groups`, `assurance_observations`, `cost_observations`, `cost_baselines`, snapshot `543ed001-1665-4fe9-87b0-163fcce2227d`.

Batasan: output model yang ditolak pada run lama tidak tersimpan (grup `failed` → `result` null), jadi penyebab per baris di R6 hanya bisa disimpulkan dari pesan `last_error`; R7 menyimpan seluruh hasil grup sehingga bisa dibaca langsung.

## 1. Apakah workbook asli memuat nilai biaya? — Tidak

Grup yang dipindai: 100 (R7) + 36 (R6) = 136 grup `completed`; **0 grup** yang `result.cost_observations` tidak kosong, dan **0 warning** yang menyebut `cost_observations` pada kedua run. Tabel `cost_observations` dan `cost_baselines` berisi 0 baris.

| Dokumen | Chunk | Sheet yang ada | Bukti nilai biaya (strict) | cost_observations model | Ditolak validator | Penyebab satu kalimat |
|---|---:|---|---|---:|---:|---|
| 01_Alarm_Kebencanaan | 44 | Workplan & Gantt, PM Summary, Weekly Report, Issue Risk & Change, Read Me, Project Info, Integration Readiness, Data Quality Audit, Evidence & Handover | `\mRp\.?\s*[0-9]` = 0 chunk, `_("Rp` = 0, IDR/USD = 0 | 0/28 grup | 0 | Workbook tidak memuat satu pun nilai biaya: angka yang ada hanya serial tanggal, `Weight` %, `% Complete` %, dan formula tanpa cache, sehingga model mengembalikan `cost_observations: []` dan tidak ada yang perlu ditolak. |
| 02_Kamera_Pengawas | 39 | sama (8 sheet) | idem: 0/0/0 | 0/24 | 0 | Sama; kolom biaya tidak ada — yang ada hanya bobot, % selesai, label Impact/Probability/Priority. |
| 03_Kontrol_Akses | 39 | sama (8 sheet) | idem: 0/0/0 | 0/17 | 0 | Sama. |
| KEGIATAN SMART BUILDING | 42 | Master Gantt, Task Register, PIC Summary, Milestones, Read Me | idem: 0/0/0 | 0/31 | 0 | Jadwal/register tanpa nilai biaya; `penagihan/invoice` hanya kata di Read Me tanpa angka; `Jumlah Komponen: 2.0` dan `Progress %: 0%` bukan biaya. |

Tiga contoh konten termahal per dokumen (paling dekat ke biaya, semuanya bukan biaya):

| Dokumen | Contoh 1 | Contoh 2 | Contoh 3 |
|---|---|---|---|
| 01 (chunk 5, 34, 3) | `Workplan & Gantt` kolom `I: Weight` 6–14%, `J: % Complete` 80–95%, `K: Weighted Progress` formula `cached_empty` | `Evidence & Handover` `Ref ID: EV-001…`, `Approval Status: Not Submitted` — tanpa nominal | `Project Info` `Overall Contract / PO Ref.: TS CA_ITB_12A2` — referensi kontrak, tanpa nilai |
| 02 (chunk 5, 28, 32) | `Workplan & Gantt` bobot/% selesai | `Issue Risk & Change` `Impact/Probability/Priority: Medium` | `PM Summary` teks naratif |
| 03 (chunk 5, 28, 30) | idem Workplan | idem Issue Risk & Change | idem Evidence & Handover |
| KEGIATAN (chunk 24, 32, 26) | `Milestones` target date + `Target Progress / Output` | `Task Register` `Progress %: 0% [raw value: 0.0]`, `Durasi: 9.0` | `PIC Summary` `Jumlah Komponen: 2.0`, teks peran |

Jalur kode: prompt domain memang meminta biaya ("collect project cost evidence found anywhere in these sources", `worker/src/services/document-extraction.ts:3005`), `cost_observations` wajib array dan boleh `[]` (`:4674-4681`), lalu validator menolak baris tanpa cue peran (`:4744-4751`). Karena model mengembalikan array kosong di semua grup, tidak ada baris yang pernah sampai ke validator; akibatnya `mapSelectedCostObservations` (`src/features/assurance/lib/analysis-pipeline.ts:454`) selalu kosong dan `buildProjectBudgetFinding` (`:205-245`) hanya menghasilkan gap `baseline_not_accepted` (`cost-evidence.ts:339`) — sudah sesuai snapshot R7.

**Kesimpulan bagian ini: "Cost 0" pada R7 benar secara data, bukan bug jalur biaya.** Angka 0 cocok dengan aturan "kesenjangan tetap kesenjangan, bukan nol sehat": snapshot menyebut `more_evidence_required` + `baseline_not_accepted`, bukan "biaya nol".

## 2. Perbandingan dengan catatan B5 (HPS) dan jalur normalisasi

| Aspek | HPS (`Perhitungan dari Spesifikasi Teknis …xlsx`) | R7 SB01–03 + KEGIATAN |
|---|---|---|
| Nilai biaya di sumber | **Ada**: `Estimasi Rincian Pembagian` `Nilai Kontrak: 6.802375321E9` (number format `_("Rp."* #,##0_)`), `Potongan 30%` & `Hardware: 1309670793.0` (formula `cached_value`); sinyal biaya ada di sheet `Hardware` (11 chunk), `Revised ADB Procurement Recap` (18), `Master Hardware` (7), `Estimasi Rincian Pembagian` (1) | **Tidak ada** (0 chunk) |
| Model menghasilkan baris biaya? | **Ya**, `cost_observations[0]` pada grup `1` (chunk 1-1) | Tidak; `[]` di semua grup |
| Hasil | Grup `1` `failed`: `cost_observations[0] was excluded because cost_observations[0].measure does not match its cited source.`; ditambah `2 candidate-only XLSX sheet interpretation(s) need reviewer confirmation` di `documents.processing_error` | Tidak ada yang ditolak |
| Penyebab penolakan | Cue peran tidak ditemukan/diragukan di sekitar nilai: "Nilai kontrak" **sengaja** tidak diakui sebagai cue `approved_baseline` (`document-extraction.ts:615-617`), dan `costMeasureMatchesCitation` menuntut `source_value` muncul harfiah di teks kutipan serta cue terdekat tunggal (`:631-664`) | — |
| Kalau lolos validator pun | `normalizeCostAmount` menangani notasi ilmiah (`cost-evidence.ts:170-200`), tetapi `normalizeCostCurrency` menuntut satu angka dan satu token mata uang yang bersebelahan (`:120-160`); pada sel HPS mata uang hanya ada di anotasi number format sementara nilainya `6.802375321E9`, sehingga token angka terbaca dua → currency null → `selectReportedEac` menyaringnya (`:271-300`) **[INFERENCE dari regex, bukan hasil eksekusi]** | — |

Jadi B5 ("HPS → 0 observasi biaya") adalah **penolakan kebijakan/validasi atas data yang ada**, sedangkan R7 adalah **data yang memang tidak ada**. Dua hal berbeda yang kebetulan sama-sama berakhir 0.

## 3. Penurunan R6→R7

Input identik: keempat chunk text sama persis antar-run (44/44, 39/39, 39/39, 42/42 hash MD5 sama), `document-parser/25`, hash dokumen sama.

| Dokumen | Milestone R6→R7 | Progress R6→R7 | Risk R6→R7 | Cost |
|---|---|---|---|---|
| 01 | 0 → 1 | 18 → 18 | 1 → 1 | 0/0 |
| 02 | 1 → 1 | 22 → 16 | 1 → 1 | 0/0 |
| 03 | 1 → 0 | 16 → 16 | 1 → 1 | 0/0 |
| KEGIATAN | 99 → 66 | 46 → 27 | 0 → 0 | 0/0 |
| **Total** | **101 → 68** | **102 → 77** | **3 → 3** | 0 |

Dua fakta pembanding penting:

| Ukuran | R6 | R7 |
|---|---|---|
| Grup `completed`/`failed` | 36 / 65 | 100 / 0 |
| Jumlah baris pada `result` grup (ms/prog/facts, hanya grup completed) | 01: 0/0/17 · 02: 0/0/18 · 03: 0/0/13 · KE: 19/6/15 | 01: 1/18/33 · 02: 1/16/32 · 03: 0/25/25 · KE: 66/27/183 |
| Baris terbit di `assurance_observations` | 101 ms / 102 prog | 68 ms / 77 prog |

R6 menerbitkan 99 milestone KEGIATAN walaupun checkpoint-nya hanya menyimpan 19 (25 grup `failed` menyimpan `result` null) — jadi angka R6 berasal dari nilai in-memory grup berperingatan yang tidak pernah dipersistensi. R7 menerbitkan tepat sejumlah yang tersimpan (KE: 66/66 dan 27/27), sehingga **tidak ada baris yang hilang antara checkpoint dan publikasi pada R7**; efek P1 justru menambah yang tersimpan, bukan mengurangi.

### Tiga contoh grup (kunci grup identik, chunk identik)

| Dokumen / chunk | R6 (status → ms/prog/facts/warn) | R7 (status → ms/prog/facts/warn) | Bukti |
|---|---|---|---|
| KEGIATAN 28-28 | completed → 12 / **6** / 7 / 0 | completed → 12 / **0** / 7 / 6 | Enam baris progress R6 hilang di R7; warning R7: `assurance_observations.progress[0..5] …excerpt is not present in the cited source.` — grup kini `completed` (P1) tetapi baris sahnya berkurang |
| KEGIATAN 24-24 | completed → 7 / 0 / 7 / 0 | completed → 7 / 0 / 7 / 0 | 7 baris schedule punya `observation_fingerprint` **identik** di kedua run → bagian deterministik stabil |
| 03_Kontrol_Akses 0-0 | completed → 0 / 0 / **2** / 0 | completed → 0 / 0 / **1** / 1 | Warning R7: `A column role was excluded because its column/range or source IDs were invalid.` |
| 02_Kamera 3-3 | completed → 0/0/**9**/0 | completed → 0/0/**8**/0 | Satu fakta berkurang tanpa warning tambahan |
| 01_Alarm 1-1 | completed → 0/0/**0**/0 | completed → 0/0/**8**/0 | Arah sebaliknya: bertambah 8 fakta (variasi model) |

### Distribusi baris schedule KEGIATAN per chunk (bukti variasi, bukan kehilangan sistematis)

| Chunk | R6 | R7 | Baris fingerprint sama |
|---|---:|---:|---:|
| 4, 5 | 5, 4 | 0 | 0 |
| 10–13 | 10, 8, 5, 4 | 0 | 0 |
| 18, 19 | 5, 1 | 0 | 0 |
| 21, 22 | 0 | 4, 3 | 0 |
| 24 | 7 | 7 | **7** (identik) |
| 28 | 12 | 12 | 0 (jumlah sama, isi berbeda) |
| 29 | 6 | 0 | 0 |
| 30 | 0 | 12 | 0 |
| 31–33 | 10, 10, 6 | 0 | 0 |
| 34 | 0 | 6 | 0 |
| 36 | 0 | 12 | 0 |
| 39 | 6 | 0 | 0 |
| 40, 41 | 0 | 6, 4 | 0 |
| **Total** | **99** | **66** | 7 |

### Penyebab penurunan (urut bobot bukti)

1. **Variasi respons model (dominan).** Input chunk identik, validator identik; baris yang diterima per grup berbeda di kedua arah (contoh 01:0→8; 03:2→1; KE 28-28: 6 progress→0) dan `R-001`/`R-002` tetap 3 baris. Bagian deterministik tetap stabil (chunk 24: 7 baris fingerprint identik), sehingga selisih berasal dari baris keluaran model.
2. **Cache lintas dokumen (kecil, terverifikasi).** R7 03 hanya punya **17** baris grup, R6 **18**: kunci `5e3db16d467a…` (chunk 35-36) pada R7 sudah `completed` di 02 dan dipakai ulang untuk 03 (`document-extraction.ts:837-884` jalur `reusableByKey`), sehingga 03 tidak menulis baris grup baru; di R6 baris 02 untuk kunci itu `failed`, jadi 03 harus mengekstraknya sendiri. Ini perubahan jumlah baris *grup*, bukan kehilangan baris observasi (nilai hasil pakai-ulang tetap diagregasi).
3. **P1/P2 tidak mengurangi baris.** P1 hanya mengubah status/`result` checkpoint (`:999-1014`) dan P2 hanya mengklasifikasi warning opsional (`:556-566`); tidak ada filter baris tambahan. Bukti: jumlah baris pada `result` R7 = jumlah baris terbit R7 untuk KEGIATAN, dan total grup R7 naik 36→100.

## 4. Implikasi (tanpa perubahan kode di sesi ini)

- Cost 0 di R7 tidak perlu diperbaiki di jalur biaya: sumber tidak memuat biaya. Yang perlu diperbaiki hanya bila ingin HPS menghasilkan observasi (B5): pengakuan cue `nilai kontrak`/`pemasukan` dan pembacaan mata uang dari anotasi number format — keduanya keputusan kebijakan, bukan bug.
- Perbandingan R6/R7 bukan eksperimen terkontrol: angka R6 tidak dapat direproduksi dari checkpoint-nya (65 grup `result` null). Untuk mengukur efek patch, jalankan dua run pada kode yang sama.
- Tabel per-grup di atas menunjukkan batas nyata jalur ini: grup bisa `completed` dengan 0 baris sah (KE 28-28 progress) — status grup bukan ukuran kelengkapan, cakupan domain per domain tetap penentu (`quality_warnings` + `assurance_observation_coverage`).

## Tidak diverifikasi

- Penyebab per baris pada R6 (output ditolak tidak disimpan) dan nilai persis yang dipakai model pada grup yang sama di kedua run.
- Perilaku `normalizeCostCurrency` atas teks HPS yang sebenarnya (disimpulkan dari regex, tidak dieksekusi).
- Efek cache lintas dokumen untuk dokumen lain (hanya SB03 yang diperiksa) dan apakah variasi model berkorelasi dengan concurrency 4 (log provider tidak tersedia).
