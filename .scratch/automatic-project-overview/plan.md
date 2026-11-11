# Rencana overview proyek dan report berbasis evidence

**Status:** draf diskusi untuk ditinjau, belum merupakan spesifikasi atau izin implementasi. Rencana ini merangkum arah produk, usulan teknis, dependensi, dan keputusan yang masih terbuka. Tidak ada perubahan kode, migrasi, deployment, atau panggilan model yang diizinkan hanya karena dokumen ini dibuat.

## Tujuan

Project Manager (PM) dapat memahami kondisi proyek, perubahan antarperiode, hambatan, dan tindakan yang diperlukan setelah dokumen diproses, tanpa wajib membuat atau menjalankan Tinjauan Assurance secara manual. Overview dan draft report menggunakan hasil asesmen yang sama dan menyatakan batas bukti secara jelas.

Arah yang disarankan adalah memakai kembali mesin assurance sebagai kemampuan internal. Tinjauan mendalam tetap tersedia untuk memeriksa sumber, mengambil keputusan, dan menelusuri riwayat; identitas internal, nama layar, serta cara mengaksesnya ditetapkan saat desain disepakati. Menyembunyikan langkah manual tidak berarti menghapus persetujuan baseline atau menghilangkan jejak audit.

## Latar dan kondisi saat ini

- Sistem menerima dokumen dengan format beragam. Kontrak evidence menjelaskan struktur output, bukan template dokumen input. Observasi yang jelas dan terlacak dapat digunakan tanpa memeriksa setiap baris; baseline, mapping ambigu, dan konflik tetap membutuhkan keputusan reviewer. Lihat [CONTEXT.md](../../CONTEXT.md) dan [PRD evidence](../../planning-artifacts/product-recovery/evidence-normalization-and-baseline-prd.md).
- Tinjauan assurance saat ini mengelompokkan bukti menurut periode, merekam keputusan dan versi sumber, lalu menghitung temuan Budget, Schedule, dan Risk. Manfaatnya ialah perbandingan yang dapat ditelusuri serta pembedaan antara bukti yang tersedia, belum diketahui, dan bertentangan.
- Pengguna membuat tinjauan, memilih dokumen baseline dan periode berjalan, lalu menjalankan analisis. Overview aktif membaca hasil tinjauan; pembuatan report juga memerlukan review. Lihat [aksi assurance](../../src/features/assurance/actions/assurance-actions.ts), [halaman dashboard](../../src/app/app/projects/[projectId]/dashboard/page.tsx), dan [aksi report](../../src/features/reports/actions/report-actions.ts).
- Ada mekanisme untuk menandai hasil usang setelah referensi berubah. Mekanisme ini bukan perhitungan ulang otomatis. [Invalidasi referensi](../../supabase/migrations/202611020004_assurance_reference_atomicity.sql) dan [batas freshness yang masih ditangguhkan](../../implementation-artifacts/xassurance-guided-inline-uiux-aligned/issues/06-overview-periode-freshness.md) harus diperiksa lagi saat implementasi.
- Biaya perubahan diperkirakan menengah–tinggi pada orkestrasi dan integritas karena pemilihan evidence, periode, hasil, dan report terkait dengan review. Estimasi jumlah file, durasi, dan kebutuhan migrasi belum dibuat. Penghapusan menyeluruh model review akan berdampak lebih besar daripada otomatisasi di atas kemampuan yang ada.
- Status tracker yang dibaca: [03 resolved](../pmo-health-orchestration/issues/03-partial-evidence-review.md), [04 claimed](../pmo-health-orchestration/issues/04-progress-cutoff.md), [05 claimed](../pmo-health-orchestration/issues/05-risk-snapshots.md) dengan checklist bertanda selesai tetapi pengujian tiket belum dijalankan, [06 ready-for-agent](../pmo-health-orchestration/issues/06-overview-navigation.md) dengan blocker 04 dan 05, dan [07 claimed](../pmo-health-orchestration/issues/07-job-recovery.md). Label 06 bukan bukti blocker sudah selesai. Periksa ulang saat mulai; jangan mengubah status tiket dari dokumen ini.
- [Laporan eksperimen ekstraksi](../opencode-go-experiment/report-final-testing.md) melaporkan `READY WITH HUMAN REVIEW` hanya untuk progress/milestone deterministic-first pada workbook mingguan ITB, bukan sign-off cost, risk, baseline, MoM, atau E2E produksi. Source saat diperiksa memakai extraction schema `/42`, bukan `/41`; pastikan kembali versi saat handoff. Laporan mencatat penghematan sekitar 36% panggilan grup pada sampel mingguan, bukan jaminan seluruh proyek.
- Estimasi lama sekitar 50 request/workbook dan 10,4 juta token/korpus adalah proyeksi ekstraksi, bukan ukuran effort engineering atau biaya uang. Lampiran 7 laporan yang sama mengoreksi estimasi: workbook yang diteliti sekitar 240 ribu token dan estimasi keluarga mingguan perlu peninjauan ulang; satu run live workbook penuh belum selesai. Tidak ada estimasi durasi atau biaya implementasi fitur ini.
- Analisis pada jalur [runAssuranceAnalysis](../../src/features/assurance/actions/assurance-actions.ts) menggunakan observasi, evaluator, dan RPC tanpa panggilan LLM yang terlihat pada jalur tersebut. Deterministik tidak otomatis berarti murah, idempoten, atau bebas race; reuse snapshot, fencing, dan perilaku saat konkurensi harus dibuktikan.

## Alur pengguna yang diusulkan

```mermaid
flowchart LR
    A[PM mengunggah dokumen] --> B[Pemrosesan dan validasi evidence]
    B --> C[Observasi dan coverage tersimpan]
    C --> D{Periode dan referensi cukup jelas?}
    D -->|Ya| E[Asesmen otomatis per domain]
    D -->|Tidak| F[Keputusan atau gap per domain]
    F --> G[Overview parsial dan status]
    E --> G
    F -->|Setelah keputusan| E
    G --> H[Draft report dan detail sumber]
```

1. PM mengunggah dokumen seperti biasa dan melihat status pemrosesannya.
2. Setelah observasi tersedia, sistem memperbarui bagian overview yang didukung evidence dan periode yang sah. Data yang jelas tetap dapat ditampilkan saat domain lain belum lengkap.
3. Jika keputusan manusia diperlukan, tampilkan tindakan spesifik, misalnya menyetujui kandidat baseline atau menentukan apakah dua milestone merujuk pada peristiwa yang sama. Tampilkan konflik dan sumber terkait.
4. PM membuka overview untuk melihat kondisi domain, perubahan, hambatan, milestone, tindakan, dan gap. PM tidak perlu membuat review atau menekan tombol analisis sebagai langkah wajib.
5. PM dapat membuka detail assurance untuk memeriksa evidence, koreksi, keputusan, riwayat, dan menjalankan analisis manual yang terarah. Reviewer berwenang tetap menyetujui baseline dan mapping yang memerlukan persetujuan.
6. Draft report memakai snapshot asesmen yang sama dengan overview. Report final tetap melalui review manusia sebelum distribusi.

Usulan default tampilan: cut-off terbaru yang terbukti dan memiliki snapshot berhasil dipublikasikan, terlihat eksplisit dan dapat diganti untuk melihat riwayat. Default ini hanya pilihan tampilan, bukan izin mencampur periode atau mengesampingkan periode yang dipilih PMO pada `CONTEXT.md`. Perubahan kebijakan periode perlu keputusan produk/domain. Jika periode tidak terbukti, masukkan evidence ke antrean keputusan atau tampilkan sebagai gap; jangan menahan domain lain. Jangan menyimpulkan cut-off dari tanggal upload atau nama file. Proses gagal, output parsial, bukti lama, serta konflik harus terlihat; data yang tidak diketahui bukan nol atau kondisi aman.

### Kandidat asesmen otomatis

Kandidat per domain dan cut-off hanya layak jika observasi terpublikasi, project dan versi sumber cocok, lokasi dan makna terbukti, periode/as-of serta scope dapat ditentukan, coverage diketahui, dan tidak ada konflik otoritas yang belum diselesaikan. Perbandingan tambahan memerlukan baseline yang disetujui dan efektif, atau snapshot sebelumnya yang sebanding sesuai jenis perbandingan, serta mapping dan aturan proyek yang relevan. Dokumen `needs_review` boleh menyumbang observasi valid parsial sesuai kontrak; jangan menganggap domain lengkap karena satu observasi valid. Jika syarat satu klaim/perbandingan gagal, tampilkan nilai yang aman sebagai klaim bersumber dan catat gap atau keputusan spesifik, tanpa memblokir domain lain. Aturan ini usulan yang perlu diselaraskan dengan ADR dan perilaku server aktual sebelum implementasi.

Satu dokumen dapat berisi banyak tanggal dan periode. Periode setiap observasi harus terikat pada konteks sumbernya; rencana minggu depan bukan actual minggu ini. Utamakan cut-off pelaporan eksplisit yang dapat dibuktikan, pertahankan tanggal observasi masing-masing, dan tandai konflik/ambiguitas. “Baris actual terakhir” adalah hipotesis untuk diperiksa pada fixture, bukan aturan umum: actual bisa terlambat, kosong, nol sah, diurutkan berbeda, atau tidak sesuai pernyataan cut-off dokumen. Jangan gunakan tanggal maksimum atau metadata dokumen untuk mengganti konteks baris.

## Overview dan report yang lebih informatif

Overview menjawab pertanyaan cepat PM; report memuat konteks, rincian, dan sumber untuk komunikasi serta arsip. Konten berikut merupakan target desain, bukan klaim bahwa semua data sudah diekstrak atau tersimpan.

| Informasi | Overview | Report atau detail | Prasyarat |
| --- | --- | --- | --- |
| Kondisi domain | Progress, Schedule, Budget, Risk secara terpisah | Nilai, metode, dan sumber | Aturan domain yang berlaku; jangan buat skor proyek gabungan |
| Perubahan antarperiode | Perubahan utama sejak periode sebelumnya | Perbandingan lengkap dengan dua periode | Scope, identitas, satuan, dan coverage yang sebanding |
| Progress paket kerja | Rencana, aktual, selisih, dan perubahan untuk paket relevan | Rincian paket/WBS dan sumber | Progress eksplisit; status hitungan memakai aturan proyek yang disetujui |
| Hambatan dan dukungan | Item yang membutuhkan perhatian | Deskripsi, scope, pemilik, target, mitigasi, dan sumber | Tampilkan relasi dan penyebab hanya jika didukung sumber |
| Tindakan rapat | Tindakan yang membutuhkan perhatian | Daftar action item, PIC, target asli, dan status yang dilaporkan | Bedakan tugas dalam MoM dari rekomendasi sistem; tanggal atau status tidak diketahui tetap tidak diketahui |
| Milestone dan deliverable | Milestone berikutnya | Baseline, forecast, bukti submission/approval | Identitas peristiwa dan peran tanggal terbukti |
| Risiko | Risiko terbuka yang relevan | ID, rating asli, owner, mitigasi, dan perubahan | Perbandingan lintas waktu memakai ID sama atau mapping disetujui serta coverage memadai |
| Biaya | Posisi dan gap yang relevan | Baseline, actual, committed, dan forecast total terpisah | Baseline dan forecast harus sebanding; permintaan pembelian bukan komitmen otomatis |
| Scope dan perubahan | Kandidat perubahan yang memerlukan perhatian | Status perubahan dan sumber | Klaim dokumen tidak otomatis mengubah baseline |
| Kesiapan/prasyarat | Tampilkan hanya bila relevan dan tersedia | Rincian checklist atau prasyarat yang dinyatakan sumber | Jangan buat checklist spesifik industri sebagai kewajiban semua proyek |
| Keandalan evidence | Periode, waktu asesmen, status proses, dan alasan gap | Coverage per domain, konflik, versi, dan sumber | Freshness dibuktikan dari hubungan input–hasil, bukan jumlah file atau waktu upload |

### Contoh dari fixture, bukan aturan produk

[Fixture Smart Building](../../demo-evidence-fixtures/smart-building-itb/README.md) menyediakan baseline, laporan berkala, risk log, action items MoM, milestone, dan evidence/handover. Contoh yang diperiksa: laporan Alarm W4/W5 mencatat nilai harapan progress 12,50% dan 20,40%; workbook juga memiliki top issue dan milestone berikutnya. MoM memuat action item, PIC, dan target. Ini menunjukkan informasi yang berpotensi berguna bagi PM, bukan bukti bahwa semua informasi tersebut sudah lolos ekstraksi aplikasi. [Expected results](../../demo-evidence-fixtures/smart-building-itb/expected-results.json) adalah oracle pengujian, bukan dokumen input produksi.

Desain harus bekerja untuk nama proyek, jumlah paket, label, format, dan kombinasi sumber yang berbeda. Jangan hard-code nama sheet, nama file, ID `SB`, jumlah komponen, nilai fixture, ambang fixture, atau aturan proyek fixture. Nilai formula yang tidak dapat dibuktikan tetap gap; cache formula bukan jaminan freshness.

## Aturan keselamatan domain

Kontrak terperinci tetap berada di [CONTEXT.md](../../CONTEXT.md) dan [ADR baseline](../../docs/adr/0002-reviewer-approved-domain-baselines.md) serta [ADR mapping](../../docs/adr/0004-reviewer-approved-entity-mappings.md). Khusus rencana ini:

- Baseline aktif memerlukan persetujuan reviewer berwenang per domain, scope, dan tanggal efektif. Dokumen baru, judul “approved”, atau forecast baru tidak otomatis menggantinya.
- Identitas milestone, WBS, dan risiko yang berbeda memerlukan mapping yang diterima sesuai kontrak; nama mirip tidak membuktikan identitas.
- Jangan mencampur evidence lintas cut-off tanpa dasar; baseline yang disetujui dan snapshot periode sebelumnya memiliki peran berbeda.
- Progress yang dilaporkan sumber ditampilkan terpisah dari status hitungan. Status hitungan memerlukan aturan proyek yang disetujui dan berversi. Jangan menghitung progress total proyek dari persentase WBS.
- Risiko baru/meningkat/ditutup dan tren memerlukan data periode sebelumnya yang sebanding; tidak adanya observasi bukan bukti penutupan.
- Baseline biaya, actual, committed, dan forecast total adalah ukuran berbeda. Hitung deviasi hanya dari pasangan baseline–forecast dengan scope dan mata uang sebanding.
- Jangan membangun critical path, tanggal forecast, dampak kausal, penugasan, atau persetujuan yang tidak didukung sumber.
- Report harus merujuk snapshot overview yang dipilih saat report dibuat; report historis mempertahankan sumber dan snapshot asalnya.
- Asesmen otomatis hanya mengonsumsi observasi dan coverage yang sudah dipublikasikan; pemicunya tidak memanggil LLM, mengantrekan ekstraksi, atau mencoba ulang grup ambigu. Recovery ekstraksi tetap tanggung jawab workflow dokumen dan tiket 07.
- Snapshot berhasil dipublikasikan tidak diubah diam-diam. Evidence baru, backfill, koreksi, keputusan, atau perubahan referensi yang relevan dapat menghasilkan versi asesmen baru untuk cut-off terdampak dan cut-off lanjutan yang bergantung padanya. Gabungkan pemicu yang berdekatan bila aman, tanpa kehilangan update terakhir; terapkan fencing dan tandai versi sebelumnya usang bila sesuai. Mekanisme dan semantik final masih perlu desain.
- Report dan draft dipin ke versi snapshot saat dibuat; overview dapat berpindah ke versi baru dengan penanda perubahan. Kesetaraan overview–report berarti snapshot yang sama saat report dibuat atau dipilih, bukan angka selamanya sama dengan overview terbaru.

## Koordinasi dengan optimisasi LLM

Agent lain sedang mengoptimalkan pemanggilan LLM. Rencana ini mulai dari **observasi, coverage, provenance, dan versi yang sudah dipublikasikan**, bukan dari cara model dipanggil.

| Area | Batas kerja |
| --- | --- |
| Prompt, batching, jumlah request, model/provider | Milik pekerjaan optimisasi LLM; rencana ini tidak mengubahnya |
| Parser, worker ekstraksi, validasi dan penyimpanan observasi | Area bersama; jangan diedit paralel tanpa owner dan handoff |
| Pemilihan evidence, periode, asesmen dan freshness | Fokus rencana ini, setelah kontrak input stabil |
| Overview, report, dan interaksi reviewer | Bertumpang tindih dengan tiket PMO 06 dan pekerjaan 04/07; jangan mulai implementasi sebelum satu integration owner menetapkan batas dan frontier |

**Gerbang ownership:** integrator dan owner PMO menyepakati apakah rencana ini memperluas, menunggu, atau menggantikan bagian tiket 06; tetapkan hubungan 04 dan 07, blocker sebenarnya, serta satu owner per file. Tiket 06 berstatus ready tetapi 04/05 masih claimed, sehingga jangan menganggapnya otomatis dapat dikerjakan. Sampai kesepakatan tersebut ada, jangan mulai perubahan overview yang tumpang tindih.

**Gerbang integrasi LLM:** konsumsi [laporan dan lampiran yang sudah tersedia](../opencode-go-experiment/report-final-testing.md) serta [bukti live terisolasi](../pmo-health-orchestration/live-provider-proof.md), lalu minta hanya handoff lanjutan atau detail yang belum tercatat. Integrator memverifikasi file, kontrak output, coverage, provenance, versi, urutan publikasi, status job, migrasi, dan bukti terhadap kode dan worktree aktual. Bukti dari worktree lain bukan bukti sudah terintegrasi atau ter-deploy. Jika perubahan masih berlangsung, batasi pekerjaan pada perencanaan atau area yang disepakati tidak tumpang tindih.

Lihat [rencana PMO yang ada](../pmo-health-orchestration/plan.md), terutama pekerjaan progress, risk, overview, dan ketahanan job. Jangan menduplikasi atau diam-diam menutup tiket terkait. Jangan ubah provider, model, fallback, atau anggaran request sebagai bagian rencana ini. Pengujian provider live memerlukan izin eksplisit terpisah sesuai rencana PMO; migrasi hosted dan deployment juga memerlukan izin terpisah.

## Tahapan yang diusulkan

1. **Sinkronisasi dan kontrak.** Selesaikan gerbang ownership 04/06/07, gunakan handoff LLM yang ada dan verifikasi terhadap kode/worktree aktual. Ukur perilaku cut-off offline tanpa provider untuk 48 workbook mingguan fixture: bandingkan deklarasi, baris planned/actual dan tanggal observasi dengan oracle independen, catat mismatch, kosong, nol dan konflik; periksa secara terpisah apakah presisi dan provenance bertahan sampai metadata/penyimpanan. Ini pengujian kompatibilitas fixture, bukan kebijakan global atau bukti kualitas produksi. Catat hasil dan blocker sebelum memilih algoritme.
2. **Aturan pemilihan evidence dan periode.** Rancang pemilihan berdasarkan baseline yang disetujui, scope, periode, versi, coverage, dan otoritas sumber. Tentukan apakah proyek membutuhkan aturan pelaporan mingguan atau lebih umum; jangan mewajibkan setup mingguan bagi semua proyek. Kandidat ambigu menghasilkan keputusan atau gap. Selesai ketika contoh konflik, bukti parsial, planned mendatang, periode berbeda, dan baseline belum disetujui ditangani tanpa tebakan.
   Untuk demonstrasi satu subsistem, kombinasi dua baseline, dua laporan berurutan, dan satu MoM adalah kandidat skenario fixture, bukan jumlah file minimum yang menjamin semua domain siap. Verifikasi coverage, approval, EAC, identitas risiko, dan cut-off; nilai aktual dapat membutuhkan lebih banyak atau lebih sedikit sumber. Dua cut-off diperlukan untuk delta dua periode; tren memerlukan jumlah dan kesinambungan data sesuai tampilan yang disepakati.
3. **Asesmen otomatis dan integritas.** Gunakan kembali perhitungan dan penyimpanan yang sesuai; pisahkan pemicu otomatis dari aksi yang saat ini memerlukan `FormData` dan identitas reviewer. Picu ulang setelah evidence yang relevan dipublikasikan atau keputusan referensi berubah. Pertahankan otorisasi, versioning, claim/fencing, invalidasi, dan perlindungan terhadap hasil lama atau duplikat. Selesai ketika alur otomatis teruji tanpa melemahkan aturan domain.
4. **Overview PM dan detail assurance.** Tampilkan kondisi per domain, perubahan, kebutuhan tindakan, periode, dan gap. Jadikan pemeriksaan mendalam dan keputusan reviewer dapat diakses tanpa mewajibkannya bagi semua PM. Selesai ketika PM dapat memahami kondisi dan mengambil tindakan yang diminta melalui UI.
5. **Draft report dan riwayat.** Konsumsi snapshot yang sama dengan overview, tampilkan batas data, pertahankan referensi snapshot historis, dan jaga review sebelum distribusi. Selesai ketika report baru konsisten dengan overview dan report lama tidak berubah akibat evidence baru.
6. **Integrasi dan verifikasi.** Integrator menggabungkan perubahan setelah handoff; jalankan pemeriksaan deterministik dan smoke test pada alur aplikasi yang relevan. Uji provider live hanya dengan izin terpisah. Selesai ketika skenario penerimaan di bawah terbukti dan keterbatasan yang tersisa dicatat.

Tahap-tahap ini merupakan pembagian rencana, bukan tiket yang sudah disetujui. Ikuti [workflow proyek](../../docs/agents/README.md) untuk spesifikasi dan persetujuan tiket sebelum implementasi.

## Kriteria penerimaan

| Skenario | Hasil yang diharapkan |
| --- | --- |
| Dokumen dan referensi yang diperlukan valid | Setelah pemrosesan berhasil, overview memperbarui domain yang didukung tanpa pembuatan review atau klik analisis manual |
| Satu domain lengkap, domain lain tidak | Hasil domain yang didukung tetap terlihat; domain lain menunjukkan alasan gap |
| Periode tidak pasti atau sumber konflik | Sistem meminta keputusan yang relevan; tidak memilih tanggal upload atau sumber terbaru secara diam-diam |
| Baseline/mapping belum disetujui | Kandidat dan sumber terlihat; perbandingan yang membutuhkan keputusan tetap tertahan |
| Dokumen parsial, job gagal, atau coverage belum diproses | Status dan data parsial yang valid terlihat; tidak ada nol, hijau, atau klaim ketiadaan risiko palsu |
| Referensi berubah atau dua proses bersamaan | Hasil usang/duplikat tidak dipublikasikan sebagai hasil terbaru; status kegagalan dan pemulihan dapat dipahami |
| Dua periode dan scope sebanding | Progress/risk yang memenuhi kontrak dibandingkan dengan kedua sumber dan periodenya |
| Periode, scope, ID, skala, atau satuan tidak sebanding | Sistem menjelaskan gap dan tidak menghasilkan delta atau tren palsu |
| Draft dan overview memakai snapshot sama | Angka, domain, periode, dan batas data konsisten |
| Evidence baru masuk setelah report dibuat | Report historis mempertahankan snapshot dan sumber semula; perubahan tidak menyetujui ulang laporan secara otomatis |
| Sumber tanpa struktur fixture | Perilaku sama berlaku berdasarkan evidence yang tersedia, tanpa ketergantungan nama file, sheet, atau nilai fixture |
| Backfill W4–W7 dan unggah tidak berurutan | Periode terbukti dipertahankan terpisah; snapshot terdampak dan dependensi dihitung ulang dengan aman; default tampilan terbaru yang berhasil dipublikasikan jika kebijakan disetujui |
| Satu file memuat actual dan rencana masa depan | Observasi masing-masing mempertahankan periode dan peran; rencana masa depan tidak menjadi actual cut-off kini |
| Dokumen tanpa periode terbukti | Gap atau antrean keputusan terlihat; domain lain yang didukung tetap tampil |
| Trigger asesmen dan recovery dokumen | Hitung ulang asesmen tidak memanggil model atau memicu retry ekstraksi; recovery dokumen mengikuti kebijakan job terpisah |
| Dua pembaruan dalam cut-off yang sama | Versi baru tersedia tanpa menimpa snapshot yang dipin pada draft/report atau kehilangan pembaruan terakhir |
| Pengukuran beban keputusan | Catat jumlah keputusan manusia per proyek/periode beserta jenis dan waktu penyelesaian; bandingkan dengan baseline terukur, tanpa menjanjikan angka kecil sebelum data tersedia |

Verifikasi UI harus mencakup tampilan aktual, interaksi keyboard, status loading/gagal/gap, dan akses sumber; evaluasi keluhan accordion bersarang dan label `WBS null` dari handoff E2E. Native select bukan kegagalan aksesibilitas dengan sendirinya: pilih kontrol berdasarkan kebutuhan pengguna dan verifikasi, bukan kemampuan satu alat otomasi. Uji deterministik tidak membuktikan kualitas model atau kesiapan environment hosted.

## Keputusan terbuka sebelum spesifikasi

0. **Ownership dan blocker PMO:** koordinasikan cakupan tiket 04, 06, dan 07 serta status frontier dengan integrator; prasyarat perubahan implementasi yang tumpang tindih.
1. **Periode aktif:** usulkan snapshot terbaru terpublikasi sebagai default tampilan dengan navigasi historis; putuskan interaksi dengan periode pilihan PMO dan fallback saat tidak ada periode terbukti. Jangan anggap usulan ini sudah mengubah `CONTEXT.md`.
2. **Draft report:** otomatis atau satu tombol? Usulan: tombol buat draft yang dipin ke snapshot terpilih. Tentukan kebijakan refresh eksplisit untuk draft versus report final serta implikasinya pada kontrak/ADR; `CONTEXT.md` saat ini membatasi output assurance awal dan tidak otomatis mengizinkan perluasan report.
3. **Permukaan detail assurance:** nama, navigasi, dan batas antara tampilan PM dan reviewer. Pertahankan hak reviewer, riwayat, dan analisis manual terarah.
4. **Freshness dan snapshot internal:** rancang identitas versi immutable, invalidasi, coalescing, backfill, dampak snapshot sebelumnya, status dan migrasi. Tentukan apakah report diperbarui melalui pembuatan revisi baru; jangan mengasumsikan snapshot hanya dihitung ulang saat referensi berubah.
5. **Aturan pelaporan proyek:** tentukan apakah frekuensi/hari pelaporan perlu dikonfigurasi per proyek atau sumber dan bagaimana membuktikannya; template mingguan bukan bukti aturan global.
6. **Kesiapan dan action items:** informasi mana yang perlu kontrak data baru, dan mana yang dapat ditampilkan sebagai klaim bersumber tanpa membangun modul pelacakan baru.
7. **Kondisi overall:** komponen overview saat ini menampilkan kondisi gabungan, sedangkan `CONTEXT.md` meminta domain terpisah tanpa skor gabungan. Selaraskan perilaku dan aturan domain sebelum cutover.

## Referensi

- [CONTEXT.md](../../CONTEXT.md): istilah dan batas domain.
- [PRD evidence dan baseline](../../planning-artifacts/product-recovery/evidence-normalization-and-baseline-prd.md): tujuan, approval, dan snapshot bersama Overview/Report.
- [Rencana orkestrasi PMO](../pmo-health-orchestration/plan.md): pekerjaan berjalan, kontrak, dan batas pengujian provider.
- [Fixture Smart Building](../../demo-evidence-fixtures/smart-building-itb/README.md): contoh dokumen proyek dan oracle fixture.
- [Catatan uji sebelumnya](../e2e-computer-use-testing/HANDOFF.md): contoh gap ekstraksi progress dan biaya pada sesi terdahulu; bukan hasil pengujian ulang saat dokumen ini dibuat.
