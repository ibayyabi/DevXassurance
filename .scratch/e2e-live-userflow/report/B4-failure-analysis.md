# B4 — Analisis kegagalan 65 grup ekstraksi (R6)

Hanya-baca. Tidak ada kode/DB/env yang diubah, tidak ada unggahan, tidak ada server/worker yang direstart.

Sumber data: proyek `E2E Original R6 Concurrency 4` (`8a6efca0-1223-469e-b84d-c2f44ca4e7a8`), tabel `document_extraction_groups` (65 baris `status='failed'`), `document_chunks`, `documents`, `extraction_runs`, dan `assurance_assessment_snapshots` `8f55de11-d667-4100-95f3-154ca65fa2be`.

Batasan bukti:
- `last_error` dipotong 1000 karakter saat disimpan (`worker/src/services/document-extraction.ts:989`); 42 dari 65 pesan tepat 1000 karakter, jadi hitungan per kategori di bawah adalah **batas bawah** dan dapat tumpang tindih.
- Hasil model yang ditolak **tidak disimpan** (`result = null`), sehingga nilai yang salah tidak bisa dibaca langsung; klasifikasi (a) vs (b) disimpulkan dari aturan validator + potongan sumber, bukan dari output model.

## Angka dasar

| Dokumen | Grup | ok | gagal | attempt=2 | attempt=1 |
|---|---:|---:|---:|---:|---:|
| 01_Alarm_Kebencanaan | 28 | 14 | 14 | 14 | 0 |
| 02_Kamera_Pengawas | 24 | 10 | 14 | 13 | 1 |
| 03_Kontrol_Akses | 18 | 6 | 12 | 12 | 0 |
| KEGIATAN SMART BUILDING | 31 | 6 | 25 | 24 | 1 |
| **Total** | **101** | **36** | **65** | **63** | **2** |

Fakta kunci: **65/65 grup gagal hanya karena `quality_warnings.length > 0`**, bukan karena skema tidak valid. Buktinya: isi `last_error` semuanya berupa kalimat "… was excluded because …" yang diproduksi `validateGroupExtraction` setelah `ok:true` (`worker/src/services/document-extraction.ts:3701`), dan tidak ada satu pun berawalan "The provider response failed schema or source-citation validation" (jalur `ok:false`, `:1495`). Dua grup berhenti di attempt 1 karena warning-nya non-retryable (lihat F3).

Akibat berantai: `partial = quality_warnings.length > 0` → grup disimpan `status='failed'` **dan `result: null`** (`:959`, `:984-989`). Semua baris yang lolos validasi di grup itu ikut terbuang.

## Klasifikasi

| Kode | Arti | Perkiraan grup (batas bawah) | Bukti utama |
|---|---|---:|---|
| (a) | Model salah: nilai/raw_value tidak ada di sumber, atau state tidak didukung kalimat | 38 (value mismatch) + 3 (raw_value risiko tidak ada) | `:4328-4337`, `src/features/documents/lib/source-value-validation.ts:62` |
| (b) | Validator/derivasi terlalu ketat untuk sumber yang sah | 27 formula + 15 tanggal sama + ≤9 cakupan KEGIATAN | `:4312`, `:4040`, `:447` |
| (c) | Satu baris opsional menggagalkan seluruh grup | **65/65** (4 di antaranya murni opsional) | `:959`, `:984-989`, `:5475` |

### Sebaran kategori per dokumen (batas bawah)

| Kategori | 01 Alarm | 02 Kamera | 03 Kontrol | KEGIATAN | Total |
|---|---:|---:|---:|---:|---:|
| Nilai tidak cocok | 10 | 6 | 7 | 15 | 38 |
| `formula_result_unavailable` | 10 | 8 | 9 | 0 | 27 |
| Milestone (tanggal/cakupan/ekscerpt) | 5 | 4 | 5 | 19 | 33 |
| ↳ tanggal sama di >1 sel | 2 | 1 | 3 | 9 | 15 |
| ↳ cakupan tidak terbukti | 2 | 1 | 4 | 9 | 16 |
| Sitasi/ID sumber tidak valid | 3 | 5 | 3 | 4 | 15 |
| Hanya saran header opsional | 1 | 2 | 1 | 0 | 4 |
| `raw_value` risiko tidak ada di kutipan | 1 | 1 | 1 | 0 | 3 |

## Tiga penyebab terbesar + 2 contoh nyata

### F1 — Nilai/`original_value` tidak terbukti oleh teks sumber (38 grup, kategori a, efek c)

Validator membandingkan token angka + satuan model dengan seluruh teks sumber yang dikutip (`:4328-4337`). Nilai yang tidak ada di sumber memang harus ditolak; masalahnya penolakan satu fakta membuang grup.

1. `01_Alarm_…` grup 5, chunk 5–7, `attempt_count=2`:
   - Pesan: `facts[0] was excluded because facts[0].original_value does not numerically match the cited source and cannot be accepted from the excerpt alone.. facts[1] …`
   - Sumber: lembar `Workplan & Gantt` dengan kolom `I: Weight`, `J: % Complete`, `K: Weighted Progress`; sel-sel `Duration`/`Weighted Progress` adalah formula `cached_empty` (`Duration: G5-F5+1 (cached value: empty); formula cache: cached_empty …`). Fakta yang mengutip nilai turunan formula tidak mungkin cocok dengan teks.
2. `KEGIATAN SMART BUILDING.xlsx` grup 3, chunk 3, `attempt_count=2`:
   - Pesan: rentetan `facts[0..k].original_value does not numerically match …`
   - Sumber: `Master Gantt` dengan header mingguan `I: 46283.0 … AY: 46325.0` dan sel aktivitas berisi `■`; tidak ada kolom persentase. Fakta numerik dari sheet ini memang tidak punya bukti teks.

Penilaian: (a) benar secara aturan, tetapi kelas (c) membuat 38 grup kehilangan seluruh fakta lain yang lolos.

### F2 — Tanggal milestone "ambigu" saat kolom Start = Finish (15 grup, kategori b, efek c)

`:4040` menolak bila lebih dari satu sel pada baris yang dikutip memuat tanggal yang sama. Aktivitas satu hari menghasilkan `Start == Finish`, jadi kasus sah tetap ditolak.

1. `KEGIATAN` grup 22, chunk 32, `attempt_count=2`:
   - Pesan: `assurance_observations.milestones[2] was excluded because … .date is ambiguous: more than one cited cell states 2026-12-04.`
   - Sumber: baris Task Register `ID: 28.0 … Aktivitas: UAT / handover readiness | Start: 2026-12-04 [raw value: 46360.0 …] | Finish: 2026-12-04 [raw value: 46360.0 …] | Durasi: 1.0`.
2. `KEGIATAN` grup 23, chunk 33, `attempt_count=2` — pesan identik untuk `milestones[2]`; kelompok 1 hari yang sama (15 dari 15 grup tanggal-ambigu tersebar 9 di KEGIATAN, 3 di 03, 2 di 01, 1 di 02).

Penilaian: (b). Parser sudah menandai kolom (`F: Start`, `G: Finish`, `isDueColumn`), jadi pilihan kolom jatuh tempo bisa deterministik, bukan tebakan.

### F3 — Sel formula tanpa cache membunuh grup (27 grup, kategori b+c, 2 grup berhenti di attempt 1)

`:4312` menolak setiap item yang mengutip `formula_result_unavailable`, dan warning itu **tidak ikut** percobaan koreksi (`:1553-1559`). Namun gerbang akhir tetap menghitungnya, jadi grup tidak pernah bisa selesai.

1. `01_Alarm_…` grup 25, chunk 41, `attempt_count=1`:
   - Pesan: `alerts[0] was excluded because alerts[0].source_id cites formula_result_unavailable and cannot support an alert..`
   - Sumber: `PM Summary` yang seluruh barisnya formula `cached_empty`: `A: 'Workplan & Gantt'!A13 (cached value: empty); formula cache: cached_empty …`
2. `02_Kamera_…` grup 23, chunk 35–36, `attempt_count=1`:
   - Pesan sama (`alerts[0] … formula_result_unavailable`).
   - Sumber: `PM Summary` `'Workplan & Gantt'!A9 … I9 … J9` dengan `cached value: empty`.

Penilaian: (b) di tingkat derivasi — chunk yang isinya hanya sel formula tidak bisa menghasilkan domain apa pun; model seharusnya diarahkan tidak menyentuhnya, dan grup tetap boleh menyimpan baris lain. Saat ini `unavailableFormula` juga memaksa cakupan domain `unprocessed` (`:5247`, `:5263-5272`).

### F4 — Cakupan "Komponen" tidak dikenali sebagai kolom struktural (≤9 grup KEGIATAN, kategori b) [INFERENCE]

`SCOPE_COLUMN_CUE = /sub-system|component|work package|discipline|package|scope|wbs/i` tidak memuat `komponen`/`subsistem` (`:447`). Task Register KEGIATAN punya `B: Komponen` berisi `Kelistrikan`, `Kontrol Akses`, `Air Bersih`. Model melaporkan cakupan itu, validator menolak karena tidak ada bukti struktural, dan pesannya:

`assurance_observations.milestones[0].scope_source_id must cite the matching declared subject value cell; assurance_observations.milestones[0].scope_label must be supported by a structural scope source.` (KEGIATAN grup 25, chunk 35, `attempt_count=2`).

Untuk 01/02/03 (yang kolomnya `WBS` dan `Phase`, bukan `Komponen`), kegagalan cakupan lebih mungkin karena model memakai `Phase` sebagai cakupan — itu (a), bukan (b).

### F5 — Satu saran header opsional menggagalkan grup (4 grup, kategori c murni)

`header candidate was excluded because its source IDs were invalid or the label was not present in the cited source.` (`:5475`) adalah satu-satunya warning pada `01` grup 26, `02` grup 0, `02` grup 24, `03` grup 24 — termasuk sheet `Read Me` milik 02 chunk 0. Tidak ada satu baris pun yang benar-benar diklaim salah; grup tetap dibuang seluruhnya.

## Dampak pada snapshot

- Cakupan domain `current` = `unprocessed` untuk budget/schedule/progress/risk, dan `baseline` = `ambiguous_conflicting`, karena setiap grup bergaris peringatan dihitung `unprocessed` (`:5263`) — bukan karena sistem mengklaim nol.
- `cost_observations` = 0 dan `cost_baselines` = 0, sehingga Budget tidak punya EAC maupun baseline diterima; `assurance_observations` = 206 (progress 102, schedule 101, risk 3), sehingga risk/milestone yang tertinggal di grup gagal tidak pernah masuk.
- Semua ini konsisten dengan laporan R6: snapshot `partial`, tiga domain “Perlu bukti tambahan”.

## Usulan perbaikan (berperingkat, belum dikerjakan)

Tidak ada usulan yang melonggarkan pembuktian nilai: nilai yang tidak ada di teks tetap ditolak, cache formula tetap tidak dipakai, dan cakupan tetap harus terbukti struktural.

| # | Perbaikan | Jenis | Grup terdampak | Catatan kebenaran |
|---|---|---|---:|---|
| P1 | Simpan baris yang lolos, buang yang ditolak; grup menjadi `completed` dengan `quality_warnings` (caveat), bukan `failed` + `result:null` | parsial berperingatan | **65/65** | Setiap baris tetap melewati validator yang sama; yang berubah hanya cakupan kerugian. Tidak ada nilai baru yang diterima. |
| P2 | Saran header/sheet/metadata opsional (`:5475`, `:5409-5452`) tidak pernah menggagalkan grup; cukup tampil sebagai catatan | parsial berperingatan | 4 murni + 12 yang memuat warning header | Hanya memengaruhi saran opsional, bukan fakta/observasi. |
| P3 | Percobaan kedua khusus chunk formula-only: instruksi "jangan kutip sel ber-`cached_empty`; lewati alert/action dari baris itu" | koreksi prompt percobaan kedua | 27 (2 grup bisa langsung bersih) | Sel formula tetap tidak dijadikan bukti; model hanya diminta berhenti mengklaimnya. |
| P4 | Derivasi deterministik tanggal milestone: bila >1 sel cocok, pilih kolom jatuh tempo (`isDueColumn`), bukan langsung "ambiguous" | derivasi deterministik | ≤15 (9 di KEGIATAN) | Nilai tanggal tetap harus cocok dengan sel; hanya pemilihan kolom yang dibuat eksplisit. |
| P5 | Tambah cue cakupan struktural Indonesia (`komponen`, `subsistem`, `paket`, `disiplin`) | derivasi deterministik | ≤9 (KEGIATAN; 01–03 tidak terbantu) | `scope_label` tetap wajib sama persis dengan nilai sel berlabel cue. |
| P6 | Cakupan domain dihitung per baris yang diterima + caveat grup, bukan "ada warning di grup mana pun" | model kesegaran | memengaruhi semua temuan domain | Hanya boleh dilakukan bersamaan dengan caveat eksplisit; jangan sampai menghasilkan klaim `on_track` dari bukti yang belum terbaca. |

Efek gabungan yang bisa dijanjikan sekarang: P1 menghentikan kerugian total 65 grup (jumlah baris yang terselamatkan tidak bisa dihitung karena `result` tidak pernah disimpan); P2 memulihkan 4 grup sepenuhnya; P3–P5 menurunkan hambatan pada 27/15/≤9 grup dengan tumpang tindih (union tiga penyebab teratas = 58 grup).

Urutan aman: P2 → P1 → P3 → P4/P5 → P6, dengan tes regresi untuk tiap aturan yang tetap fail-closed.

## Tidak diverifikasi

- Nilai persis output model yang ditolak (tidak disimpan) dan jumlah baris valid di dalam grup gagal.
- Efek perbaikan di atas: belum diterapkan dan belum diuji; tidak ada re-run ekstraksi sesuai aturan.
- Apakah `Komponen` benar-benar sumber warning cakupan KEGIATAN (inferensi dari regex cue + teks chunk), dan apakah 4 grup `03` bercakupan juga memakai `Komponen` atau `Phase`.
- Perilaku yang sama pada Dokumen Asli/R2–R4 tidak dihitung ulang; hanya R6 yang dianalisis.
