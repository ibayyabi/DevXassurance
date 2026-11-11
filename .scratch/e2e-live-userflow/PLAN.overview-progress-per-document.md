# Plan — Overview menampilkan progres W5 per dokumen (opsi 1) — untuk agent eksekutor

Branch: kerjakan di branch aktif `development` (satu branch, tanpa branch baru). Jangan commit/push kecuali user minta.
Tujuan: E2E gate S4 lulus. Overview cut-off 2026-10-16 menampilkan planned/actual/selisih W5 untuk SB01, SB02, SB03 (SB01 18.13/20.4, SB02 14.25/6, SB03 17.25/8) dan tidak lagi memperlihatkan teks validator Inggris mentah.

## Akar masalah (sudah terbukti, jangan diulang)
- Data W5 sudah tersimpan benar (S2 lulus) dan masuk `assurance_assessment_snapshots.metadata.results.progress_observations` (snapshot a611e313…, gen 5): 65 observasi.
- `progressScopeKey` (`src/features/assurance/lib/schedule-comparison.ts:273-300`) memberi kunci `project::<kind>` untuk SEMUA progres berlingkup `project`, tanpa memandang dokumen. SB01–SB03 sama-sama melapor W5 tingkat total dengan nilai beda → `hasConflictingPercentages` → gap `conflicting_observations` → current = null → angka dibuang.
- `buildProgressComputedStatuses` (baris ~595-710) memakai kunci `project::<tanggal>` yang sama.
- `AutomaticSnapshotOverview` (`src/features/dashboard/components/automatic-snapshot-overview.tsx`) hanya merender findings budget/schedule/risk dan `gap.reason`/`explanation` mentah (baris ~103-105, 123-127). Tidak ada tampilan progres. `overview-sections.tsx:287-292` juga merender teks mentah; `overview-sections.tsx:411` menampilkan "Belum ada progres yang dilaporkan" saat daftar scope kosong.
- Konsep "subsistem" belum ada di domain (tidak ada di `src` maupun `CONTEXT.md`). Jangan menambahkannya sekarang (itu opsi 2).

## Aturan keras
1. Jangan ubah `DOKUMEN ASLI/`, jangan longgarkan validator ekstraksi, jangan ubah nilai oracle.
2. Jangan edit `.env.local`. Tidak ada `supabase db push`/akses cloud. Migrasi hanya bila benar-benar perlu (rencana ini tidak membutuhkannya).
3. Satu run suite pada satu waktu: `node --test tests/integration/*.test.mjs` (jangan paralel). Baseline 425/425; hasil akhir harus lulus semua.
4. Setelah ubah kode: `graphify update .`. Pakai `graphify query` sebelum grep/baca sumber.
5. Konflik sungguhan tetap konflik (lihat pengaman di T1). Kesenjangan tetap kesenjangan; jangan ubah gap menjadi nol/sehat.
6. Tidak ada klaim kesehatan proyek tanpa aturan RAG yang disetujui; tampilkan selisih angka saja (planned vs actual, titik persen) dan label "status belum dinilai" bila `progress_rag_rule` kosong.

## T1 — Kunci cakupan per dokumen (mesin)
File: `src/features/assurance/lib/schedule-comparison.ts`.
- Tambah pembantu `projectDocumentSplit(observations, cutoffDate)`: pemecahan berlaku HANYA bila pada cut-off yang sama ada ≥2 dokumen berbeda (`sourceRef.documentId`) dengan observasi berlingkup `project` dan jenis ukur yang sama. Bila hanya 1 dokumen, perilaku lama dipertahankan (dua nilai bertentangan dalam satu dokumen tetap `conflicting_observations`).
- Saat memecah: `progressScopeKey` mengembalikan `key: project::doc:<documentId>::<kind>` dan `label: sourceRef.documentTitle` (fallback: `Dokumen <8 hex pertama id>`). `scopeLevel` tetap `"project"`.
- Terapkan hal yang sama pada `buildProgressComputedStatuses` (kunci `scopeKey`), dengan label sama.
- Jangan ubah `scopeLevel` menjadi nilai baru (tipe dipakai di banyak tempat, DB, dan UI).
- Pastikan `buildProgressComparison` dan `buildProgressComputedStatuses` menerima informasi pemecahan secara konsisten (hitung sekali di `analysis-pipeline.ts` sekitar baris 338-343 bila perlu, jangan duplikasi logika).
- `shortcut:` komentar: label cakupan = judul dokumen; upgrade ke label subsistem eksplisit (opsi 2).

Tes (tambahkan di `tests/integration/ticket-03-schedule-comparison.test.mjs` atau tes baru):
- Tiga dokumen, masing-masing project/planned+actual W5, cut-off 2026-10-16 → tiga hasil `scopeLabel` berbeda, `current` terisi, tanpa gap `conflicting_observations`.
- Satu dokumen dengan dua nilai project bertentangan → tetap `conflicting_observations` (pengaman).
- Dua dokumen dengan nilai SAMA persis pada project tetap berperilaku aman (tidak crash; tidak ada klaim ganda).
- Tes lama untuk progres (`ticket-03-*`, `partial-evidence-review`) tetap lulus tanpa diubah; bila ada yang harus diubah, jelaskan alasannya di laporan.

## T2 — Muat progres ke snapshot dan Overview
- Cek bahwa `publication.schedule.progress` / `progressComputedStatuses` yang tersimpan di metadata sudah memakai kunci baru (hasil T1 otomatis). Tidak perlu migrasi: snapshot lama tetap seperti adanya; snapshot baru dihitung ulang oleh job asesmen.
- `src/features/dashboard/lib/queries.ts` (`AutomaticSnapshotState`) dan komponen di `src/features/dashboard/components/`: tambahkan data tabel progres ke state bila belum tersedia (planned, actual, selisih titik persen, label dokumen, periode, tanggal `as_of`, tautan sitasi sel). Ambil dari `metadata.results.progress_observations` + `progress_computed_statuses` snapshot terpilih. Jangan query ulang tabel observasi.

## T3 — Panel perbandingan progres di Overview
- Di `automatic-snapshot-overview.tsx` tambahkan bagian "Perbandingan progres antar dokumen" (komponen kecil sendiri, mis. `automatic-progress-comparison.tsx`).
- Satu baris per dokumen/cakupan: label, periode (mis. W5), tanggal (16 Okt 2026), Planned %, Actual %, selisih (pp) dengan tanda +/−, urut dari selisih paling negatif. Tanpa ikon sehat/hijau bila `progress_rag_rule` kosong; tampilkan "Status belum dinilai (aturan RAG belum disetujui)".
- Bila ada dokumen berlingkup project pada cut-off tapi planned atau actual tidak lengkap, tampilkan baris dengan "—" dan alasan singkat Indonesia, bukan nol.
- Aksesibel: tabel dengan `<caption>`, header kolom, tanpa warna sebagai satu-satunya penanda. Responsif sampai lebar ponsel.
- Hapus/ubah teks "Belum ada progres yang dilaporkan" agar tidak muncul saat tabel punya baris.

## T4 — Teks gap Inggris menjadi Indonesia
- Buat satu pemetaan kecil `gapReasonLabel(reason)` (Indonesia) di `src/features/dashboard/lib/` untuk alasan yang dikenal: `baseline_not_accepted`, `conflicting_observations`, `current_cutoff_mismatch`, `current_cutoff_unknown`, kalimat validator "candidate-only ambiguous worksheet interpretation", "A formula result in this source group is unavailable…", dll. Alasan tak dikenal → "Kesenjangan bukti (rincian teknis tersedia saat dibuka)".
- Terapkan di `automatic-snapshot-overview.tsx` (findings explanation dan evidenceGaps) dan `overview-sections.tsx:281-292`. Kelompokkan: tampilkan hitungan per jenis alasan per dokumen ("14 grup: lembar kerja ambigu") dan sembunyikan daftar "Source chunks N-M" panjang di dalam `<details>` rincian teknis.
- Teks mentah asli tetap tersedia di rincian (untuk audit), tidak dihapus dari data.

## T5 — Verifikasi (urut)
1. `node --test tests/integration/*.test.mjs` → semua lulus (jalankan sekali, tanpa proses lain).
2. `npm run build` (atau perintah build proyek) → exit 0. Restart `next start`.
3. Picu hitung ulang asesmen cut-off 2026-10-16 untuk proyek E2E (lewat jalur yang ada, mis. ubah/pulihkan periode seperti S7 atau job asesmen; jangan insert manual ke DB). Hasilkan snapshot generasi baru.
4. Periksa DB: `progress_observations`/`progress_computed_statuses` pada snapshot baru memuat tiga cakupan dokumen tanpa `conflicting_observations`.
5. Periksa Overview (UI nyata, bukan hanya DB): teks halaman memuat 18.13, 20.4, 14.25, 6, 17.25, 8 (atau format %-nya), label tiga dokumen, tanpa "Source chunks" mentah di permukaan. Ambil screenshot ke `.scratch/e2e-live-userflow/report/shot-original-r5-overview.png`.
6. Tulis `final-e2e-report-original-r5.md`: S1–S7, bukti DB + UI, durasi, hasil suite.
7. `graphify update .`.

## T3b — Nama tampilan (tambahan, kecil)
- Label cakupan di tabel progres dibersihkan hanya saat TAMPIL (tidak disimpan): buang awalan angka+garis bawah, ekstensi, dan kata "Weekly"/"Subcontractor"; garis bawah → spasi. Mis. `02_Kamera_Pengawas_Subcontractor_Weekly.xlsx` → "Kamera Pengawas". Bila hasil kosong, pakai judul asli. Satu fungsi kecil + satu tes.

## T6 — Selidiki budget/risk/schedule dengan dua dokumen lengkap (hanya baca + lapor, TANPA ubah kode)
Pertanyaan: bila dua dokumen sama-sama memuat budget, risk, dan plan/milestone untuk minggu yang sama, apa yang dilakukan mesin dan Overview?
- Gunakan fixture/tes yang sudah ada atau data snapshot a611e313… (jangan unggah apa pun ke proyek E2E). Telusuri `schedule-comparison.ts` (`groupByCanonical`, label milestone yang bertabrakan seperti "Finish" ×N), builder budget/WBS, dan risk (`pmo_risk_observations_v2`, `prior_risk_snapshot`).
- Untuk tiap domain jawab: dikelompokkan menurut apa (file, cakupan, label)? Apakah dua dokumen digabung, dijumlahkan, atau dianggap konflik? Apa yang tampil di Overview?
- Keluaran: `.scratch/e2e-live-userflow/report/T6-cross-document-domains.md` berisi tabel domain × perilaku, bukti `file:baris`, dan daftar rekomendasi perbaikan berperingkat. Jangan memperbaiki apa pun; keputusan perbaikan ada pada user.

## Di luar lingkup
- Konsep subsistem eksplisit (opsi 2): migrasi, UI konfirmasi, label subsistem. DIPUTUSKAN dilupakan untuk saat ini; label = judul dokumen yang dibersihkan (T3b).
- Rollup WBS menjadi total proyek; verdict kesehatan proyek tanpa aturan RAG yang disetujui.
- Perbaikan B2 `/trends`, B4 recompute grup bergaris peringatan, B5 biaya HPS 0, B6 ringkasan eksekutif tidak valid, KEGIATAN yang lama.
- Pengaturan model/concurrency (sudah dikerjakan: `glm-5.3-flash`, `XASS_PROVIDER_CONCURRENCY=4` disetel user di `.env.local`).

## Laporan akhir (agent eksekutor)
5–8 baris, Bahasa Indonesia: apa yang diubah (file), hasil tes (jumlah), bukti DB dan UI untuk keenam angka, status gate S4, dan yang tidak sempat diverifikasi (mis. perilaku KEGIATAN, snapshot lama yang tidak dihitung ulang).
