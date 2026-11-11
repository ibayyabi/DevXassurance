# T6 — Budget, risiko, dan milestone saat dua dokumen melaporkan minggu yang sama

Hanya-baca. Tidak ada unggahan, perubahan kode, migrasi, atau asesmen yang dipicu. Bukti data: snapshot `0ad8169a-d6c4-41b2-b7a9-99b7aa855958` (cut-off `2026-10-16`, generation 6) dan `a611e313-4425-4a95-b4d8-42e27b0e0f4c` (generation 5), proyek `SB Asli R4`; bukti kode dari commit `45c0120`.

## Ringkasan perilaku

| Domain | Dikelompokkan menurut | Dua dokumen, nilai sama | Dua dokumen, nilai beda | Tampil di Overview |
|---|---|---|---|---|
| Progres | `project::doc:<documentId>::<kind>` saat ≥2 dokumen melaporkan jenis ukur yang sama pada cut-off bertanggal sama | Dua baris terpisah (T1) | Dua baris terpisah; tidak dianggap konflik | Tabel "Perbandingan progres antar dokumen" (planned/actual/selisih per dokumen) |
| Anggaran (total proyek) | `scopeLevel="project"` + `scopeLabel=null`; **dokumen tidak ikut kunci** (`cost-evidence.ts:271-300`) | Satu EAC dipakai; dokumen kedua tidak terlihat di angka | `eac_conflicting` → gap "Reported estimates at completion conflict"; tidak dijumlahkan, tidak dipilih (`cost-evidence.ts:369-382`) | Satu kartu domain Anggaran: kondisi + headline/ringkasan; tidak ada rincian per dokumen |
| Anggaran (WBS) | Label WBS kanonik (hasil mapping reviewer), lintas dokumen (`wbs-comparison.ts:52-110`) | Satu finding per label WBS; observasi `actual_to_date`/`committed` kedua dokumen ikut digabung (`wbs-comparison.ts:93-100`) | EAC per label berbeda → gap `eac_conflicting` untuk label itu; jumlah WBS tidak dijumlahkan | Tidak dirender di Overview; hanya panel WBS di ruang Tinjauan Assurance (`wbs-comparison-panel.tsx:38`) |
| Jadwal / milestone | `scopeLevel` + label kanonik + WBS kanonik; bila scope tidak terbukti, kunci per observasi (`schedule-comparison.ts:60-89`) | Satu perbandingan; observasi kedua **dibuang diam-diam** bila keduanya punya tanggal (`schedule-comparison.ts:75-79`) | Sama: yang pertama bertanggal menang; tidak ada penanda konflik, tidak ada daftar nilai bersaing | Satu kartu domain Jadwal: delay terburuk (`schedule-comparison.ts:183`) atau teks gap; rincian per milestone hanya di panel Tinjauan (`schedule-progress-panel.tsx:157`) |
| Risiko | ID risiko sumber kanonik (atau mapping identitas diterima), lintas dokumen (`risk-comparison.ts:104-136`) | Satu item; snapshot kedua dibuang, tidak dihitung ganda di `items` | `conflicting=true` → `period_not_comparable`; tidak ada penggabungan (`risk-comparison.ts:132,283`) | Kartu Risiko: hitungan kritis/tinggi/tidak terkendali + jumlah perubahan; rincian item hanya di panel Tinjauan (`risk-snapshot-panel.tsx:106`) |

## Temuan penting (lintas dokumen)

1. **Hitungan risiko dihitung ganda.** `buildRiskAssessment` menghitung `openCriticalCount`/`openHighCount` dari snapshot mentah, bukan hasil `groupById` (`src/features/assurance/lib/analysis-pipeline.ts:797-805`). Risiko dengan ID sama yang muncul di dua dokumen akan menambah hitungan dua kali, meskipun perbandingan itemnya sudah digabung per ID. Test yang ada hanya memeriksa `items` (`tests/integration/ticket-05-risk-snapshots.test.mjs:397,409`), bukan hitungan kartu.
2. **Label minggu yang berbeda mematikan seluruh perbandingan risiko.** `groupCutoff` mengembalikan `"conflict"` bila snapshot satu role menyebut `asOfDate`/`periodLabel` lebih dari satu (`risk-comparison.ts:244-255`), lalu **semua** item menjadi `period_not_comparable` (`risk-comparison.ts:283`). Dua dokumen dengan W5 vs W4 menghapus seluruh klaim `new`/`increased`.
3. **EAC tidak difilter periode.** `selectReportedEac` hanya memakai `scopeLevel` + `scopeLabel` (`cost-evidence.ts:271-300`); tidak ada `asOf`/`periodLabel`. Dua dokumen dari minggu berbeda dengan nilai sama diterima sebagai satu EAC; nilai beda menjadi `eac_conflicting`.
4. **Milestone bertabrakan tanpa jejak audit.** Untuk scope yang terbukti (project/WBS), label sama dari dua dokumen masuk kunci yang sama dan yang pertama bertanggal menang (`schedule-comparison.ts:72-82`). Tidak ada `gap`/konflik yang mencatat observasi yang dibuang; angka "worst delay" (`schedule-comparison.ts:183`) bisa berasal dari satu dokumen saja tanpa keterangan.
5. **WBS menggabungkan dokumen tanpa menyebut asalnya.** `buildWbsBudgetFindings` menyatukan observasi semua dokumen per label WBS; sitasi baseline bisa berasal dari dokumen berbeda dari EAC (`wbs-comparison.ts:93`, `cost-evidence.ts:302-314`), dan `scopeItemsByCanonical` menyimpan dokumen "pertama yang menyebut nama" (`wbs-comparison.ts:140-160`).
6. **Coverage per dokumen hanya jadi catatan.** Bila satu dokumen satu role belum diproses penuh, `applyCoverageGaps` menambahkan kalimat "Note: …" tanpa menurunkan kondisi; kondisi hanya turun bila role tidak punya dokumen terproses sama sekali (`analysis-pipeline.ts:845-885`).

## Bukti data snapshot generation 6

- `wbs_budget_findings`: 0 — proyek ini belum punya baseline anggaran/WBS diterima, jadi jalur WBS tidak tereksekusi.
- `schedule_milestone_comparisons`: 85, **semuanya `scopeLevel="unknown"`** (44 berlabel `Finish`). Karena scope tidak terbukti, kunci per observasi dipakai (`schedule-comparison.ts:72-77`), sehingga tidak ada penggabungan lintas dokumen yang terjadi; hasilnya semua `more_evidence_required`.
- `risk_item_findings`: 2, dari dokumen berbeda dengan ID berbeda (`R-001` ← `03_Kontrol_Akses_...`, `R-002` ← `01_Alarm_Kebencanaan_...`) — bukan kasus ID sama.
- `progress_observations`: 69 (65 pada generation 5), dengan tiga cakupan dokumen baru; konflik hanya tersisa bila satu dokumen sendiri bertentangan.

## Rekomendasi (berperingkat, belum dikerjakan)

1. **Hitung risiko dari item terkelompok, bukan snapshot mentah** untuk `openCriticalCount`/`openHighCount`/`highRisksMissingControl` (`analysis-pipeline.ts:797-805`). Ini kesalahan angka langsung, bukan pilihan desain.
2. **Tambahkan penanda "dibuang" pada milestone yang bertabrakan** (kunci sama, observasi kedua bertanggal) sebagai gap bersitasi, bukan first-wins senyap (`schedule-comparison.ts:75-79`).
3. **Sertakan `documentId` pada kunci EAC/WBS** atau minimal laporkan konflik per dokumen, bukan sebagai satu `eac_conflicting` tanpa asal. Ini juga membuat angka sama dari dua minggu berbeda tidak otomatis diterima (`cost-evidence.ts:271-300`).
4. **Longgarkan `groupCutoff` risiko**: konflik periode pada satu dokumen sebaiknya menggagalkan item dokumen itu saja, bukan seluruh register lintas dokumen (`risk-comparison.ts:244-283`).
5. **Tampilkan rincian domain di Overview**: WBS findings dan milestone comparisons saat ini hanya tersimpan di metadata dan dapat dibaca di panel Tinjauan, tetapi tidak terlihat untuk asesmen otomatis (tidak ada review). Minimal tautan/rincian per dokumen seperti tabel progres.
6. Setelah (3) dan T1 stabil, pertimbangkan label eksplisit per dokumen untuk seluruh domain (opsi 2 yang saat ini diputuskan ditunda).

## Tidak diverifikasi

- Perilaku dengan baseline anggaran/WBS diterima dan dua dokumen ber-WBS sama: tidak ada data live; hanya dianalisis dari kode dan tes `ticket-02-wbs-comparison`.
- Jalur Tinjauan Assurance manual (bukan asesmen otomatis) masih memakai kunci cakupan progres lama di metadata review; T1 hanya berlaku untuk snapshot asesmen baru.
