# User flow PMO: evidence, overview, dan report

**Status: rancangan berdasarkan [plan perubahan](plan.md), bukan panduan fitur yang sudah tersedia.** Nama halaman, kontrol, hak akses terperinci, dan mekanisme pembaruan masih perlu desain dan verifikasi. Skenario berikut menjelaskan perilaku yang dituju; keputusan yang belum disepakati diberi label **terbuka**.

## Tujuan dan peran

PMO atau Project Manager (PM) mengunggah dokumen proyek dan melihat kondisi, perubahan, hambatan, serta laporan yang didukung bukti. PM tidak wajib membuat Tinjauan Assurance atau menjalankan analisis setiap periode. Reviewer berwenang tetap mengambil keputusan yang mengubah referensi atau menyelesaikan ambiguitas.

| Peran | Kegiatan dalam rancangan |
| --- | --- |
| PMO / pengunggah berwenang | Mengunggah dokumen, memantau pemrosesan, memeriksa gap, dan menyiapkan informasi proyek |
| PM / pembaca berwenang | Membuka overview, memilih tampilan periode, membaca sumber dan report |
| Reviewer proyek berwenang | Menyetujui baseline, menerima atau menolak mapping, menyelesaikan konflik, dan mengoreksi observasi sesuai haknya |
| Penyusun / reviewer report berwenang | Membuat draft, meninjau isi dan keterbatasan, lalu menyetujui distribusi sesuai kebijakan proyek |
| Sistem | Memproses dokumen; menyimpan observasi dan coverage; menghitung asesmen dari bukti yang memenuhi syarat; menampilkan status dan sumber |

Satu orang dapat memiliki beberapa peran jika diizinkan. Rincian role, izin, siapa yang berhak mengekspor, dan nama kontrol bukan keputusan dalam dokumen ini. Akses ke data dan tindakan harus sesuai keanggotaan proyek.

### Istilah

- **Periode / cut-off:** tanggal atau periode yang menjadi acuan satu perbandingan. Setiap observasi mempertahankan periode atau tanggal sumbernya.
- **Baseline:** referensi per domain, scope, dan tanggal efektif yang disetujui reviewer. Kandidat dari dokumen belum menjadi baseline aktif.
- **Snapshot:** hasil asesmen untuk periode dan versi input tertentu. Report yang dibuat dari snapshot mempertahankan referensi ke versi tersebut.
- **Gap:** data yang belum diproses, tidak tersedia, tidak jelas, bertentangan, atau tidak sebanding. Gap bukan nol dan bukan status aman.

## Peta alur utama

```mermaid
flowchart TD
    A[PMO memilih proyek dan mengunggah evidence] --> B[Sistem memproses dokumen]
    B --> C{Observasi valid tersedia?}
    C -->|Ya| D[Asesmen otomatis per domain yang memenuhi syarat]
    C -->|Parsial atau belum| E[Tampilkan status dan gap]
    D --> F[Overview per periode dan sumber]
    E --> F
    F --> G{Keputusan reviewer diperlukan?}
    G -->|Ya| H[Reviewer memeriksa dan mengambil keputusan]
    H --> D
    G -->|Tidak| I[PM membaca hasil dan riwayat]
    I --> J[Draft report dari snapshot terpilih]
    J --> K[Review sebelum distribusi]
    F --> L[Detail assurance opsional dan analisis terarah]
```

Asesmen otomatis hanya mengonsumsi observasi terpublikasi. Pemicu asesmen tidak memanggil LLM atau mencoba ulang ekstraksi; pemrosesan dan pemulihan dokumen berjalan terpisah. Satu domain yang memiliki gap tidak menahan domain lain yang didukung bukti.

## A. Mulai menggunakan sistem

### A1. Proyek baru, baseline dan laporan awal tersedia

**Pemicu:** PMO mulai menggunakan sistem sejak awal proyek.

1. PMO memilih atau membuat proyek sesuai izin yang berlaku.
2. PMO mengunggah dokumen yang tersedia, misalnya baseline jadwal/biaya dan laporan awal. Tidak ada template wajib; satu dokumen dapat memuat beberapa domain.
3. Sistem memproses dokumen dan memperlihatkan status serta informasi yang ditemukan. Nilai yang memenuhi syarat tampil dengan sumbernya; kandidat baseline ditandai sebagai kandidat.
4. Reviewer berwenang memeriksa kandidat baseline, scope, domain, tanggal efektif, dan sumber; reviewer menyetujui hanya yang sesuai.
5. Sistem menggunakan referensi yang disetujui untuk memperbarui perbandingan yang didukung. Overview menunjukkan bagian yang belum memiliki bukti atau pembanding.
6. PM membaca overview dan, bila diperlukan, membuat draft report dari snapshot yang dipilih.

**Hasil:** proyek mulai memiliki overview tanpa pembuatan tinjauan manual. Persetujuan satu domain tidak menyiratkan persetujuan baseline untuk domain lain.

### A2. Proyek baru tanpa baseline atau tanpa dokumen lengkap

1. PMO mengunggah evidence yang tersedia; baseline dapat disediakan kemudian.
2. Sistem menampilkan nilai yang jelas sebagai klaim bersumber dan menunjukkan bagian yang belum dapat dibandingkan.
3. Jika ada kandidat baseline, reviewer dapat memeriksanya ketika sumber dan otoritasnya memadai.
4. Saat baseline atau evidence relevan disetujui/dipublikasikan, sistem menghitung ulang bagian terdampak.

**Hasil:** overview parsial tetap bermanfaat. Sistem tidak mengasumsikan baseline, nilai nol, atau kondisi sehat hanya karena data belum tersedia.

## B. Upload rutin dan perubahan periode

### B1. Upload rutin setiap minggu atau periode pelaporan

**Pemicu:** PMO menerima laporan baru secara berkala; frekuensi proyek bisa mingguan, bulanan, atau lainnya.

1. PMO mengunggah dokumen periode baru ke proyek yang sama.
2. Sistem memproses isi dan mengaitkan setiap observasi dengan periode, scope, dan sumber yang dapat dibuktikan.
3. Jika observasi dan referensi relevan memenuhi syarat, sistem menghasilkan hasil baru secara otomatis. Bila periode tidak terbukti atau ada konflik, sistem menampilkan gap atau keputusan yang diperlukan.
4. PM membuka overview untuk melihat kondisi per domain, apa yang berubah, dan item yang memerlukan perhatian.
5. Reviewer hanya diminta mengambil keputusan jika memang diperlukan; tidak ada review massal per baris sebagai syarat umum.

**Hasil:** overview diperbarui tanpa menjalankan Tinjauan Assurance secara manual. Perubahan hanya dihitung untuk scope dan periode yang sebanding.

### B2. Laporan terlambat, tidak rutin, atau satu periode terlewat

1. PMO mengunggah laporan ketika tersedia, walaupun beberapa periode sebelumnya tidak memiliki laporan.
2. Sistem menggunakan periode yang terbukti pada masing-masing observasi dan menunjukkan periode yang hilang atau tidak sebanding.
3. Jika ada dua snapshot yang dapat dibandingkan, sistem dapat menunjukkan perubahan dengan tanggal keduanya. Sistem tidak menyatakan bahwa perubahan terjadi secara merata pada periode yang tidak dilaporkan.

**Hasil:** laporan terlambat tidak otomatis menjadi data untuk tanggal upload. Gap historis tetap terlihat.

### B3. Backfill: proyek sudah berjalan sebelum menggunakan sistem

**Pemicu:** PMO mulai memakai sistem di tengah proyek dan memiliki dokumen dari beberapa periode sebelumnya.

1. PMO mengunggah baseline dan arsip yang tersedia, misalnya laporan beberapa minggu dan MoM. Urutan upload tidak harus sama dengan urutan periode.
2. Sistem memproses setiap dokumen dan mengaitkan observasi dengan periode yang dapat dibuktikan. Dokumen dengan nama sama tidak otomatis dianggap identik jika isi atau periodenya berbeda.
3. Reviewer menyetujui baseline dan menyelesaikan konflik atau mapping yang memang diperlukan.
4. Sistem menghasilkan snapshot terpisah untuk periode yang didukung. Jika evidence periode lama memengaruhi perbandingan periode berikutnya, hasil terdampak diperbarui sebagai versi baru.
5. PM menavigasi periode yang tersedia dan melihat gap saat periode, scope, atau sumber tidak mencukupi. Perubahan antarperiode hanya muncul jika pembandingnya sah.

**Hasil:** riwayat dibangun dari evidence yang tersedia, bukan dari tanggal upload. **Usulan, belum final:** overview awal menampilkan snapshot terbaru yang terbukti dan berhasil dipublikasikan, dengan cut-off terlihat dan navigasi historis; interaksinya dengan periode yang dipilih PMO masih keputusan terbuka.

### B4. Dokumen lama datang setelah overview atau report sudah dibuat

1. PMO mengunggah dokumen yang periode sumbernya lebih lama dari snapshot terbaru.
2. Sistem menempatkan observasi pada periode yang terbukti, lalu menentukan hasil mana yang terdampak, termasuk kemungkinan perbandingan periode berikutnya.
3. Sistem memublikasikan versi baru jika perhitungan ulang berhasil; hasil sebelumnya ditandai sesuai status kemutakhirannya.
4. PM dapat melihat periode dan versi yang sedang dibaca. Draft/report lama tetap merujuk snapshot saat dibuat.

**Hasil:** backfill dapat memperbaiki riwayat tanpa diam-diam mengubah report historis.

### B5. File diunggah ulang atau memiliki nama yang sama

1. PMO mengunggah file lanjutan, koreksi, atau salinan file yang pernah diunggah.
2. Sistem membedakan konten, versi, periode, dan sumber; nama file saja bukan dasar menentukan dokumen atau periode yang sama.
3. Jika ada duplikasi atau hubungan versi yang tidak jelas, sistem menunjukkan informasi yang dapat dibandingkan dan meminta keputusan bila diperlukan. Kebijakan UI untuk salinan identik masih perlu ditetapkan.
4. Sistem tidak menimpa riwayat atau menggandakan temuan secara diam-diam.

**Hasil:** file bernama sama dengan isi/periode berbeda tetap dapat ditelusuri sebagai sumber yang berbeda.

### B6. Satu dokumen memuat banyak periode atau rencana mendatang

1. PMO mengunggah dokumen yang memuat actual beberapa periode dan rencana periode berikutnya.
2. Sistem mempertahankan konteks setiap nilai: scope, jenis nilai, periode/as-of, dan lokasi sumber.
3. Sistem memakai cut-off pelaporan yang terbukti dan menampilkan gap bila deklarasi atau konteks bertentangan. Rencana minggu depan tidak ditampilkan sebagai actual minggu ini.

**Hasil:** satu tanggal maksimum atau baris actual terakhir tidak dijadikan aturan universal untuk seluruh dokumen.

## C. Melengkapi dan menyelesaikan bukti

### C1. Satu dokumen memuat beberapa domain

1. PMO mengunggah dokumen tanpa harus memilih template untuk tiap domain.
2. Sistem dapat menemukan observasi biaya, progress, milestone, dan risiko dalam dokumen yang sama jika masing-masing memiliki bukti yang cukup.
3. Overview memperbarui domain yang memenuhi syarat dan menunjukkan gap pada bagian lain.

**Hasil:** label dokumen membantu interpretasi, tetapi tidak membatasi domain yang boleh diekstrak.

### C2. Dokumen hanya sebagian terbaca atau masih perlu review

1. Sistem menunjukkan bagian yang sudah diproses, warning, serta bagian yang belum diproses atau ambigu.
2. PMO atau reviewer memeriksa observasi yang jelas beserta kutipannya; observasi valid dapat dipakai sesuai hak dan kontrak tanpa menyatakan seluruh dokumen lengkap.
3. Reviewer menerima, menolak, atau mengoreksi observasi yang memang perlu keputusan. Nilai asli, kutipan, alasan, dan atribusi koreksi tetap tersimpan.
4. Sistem menghitung ulang hasil terdampak setelah keputusan dipublikasikan.

**Hasil:** bukti parsial menghasilkan manfaat parsial tanpa menutupi gap. Formula tanpa nilai yang dapat dibuktikan tidak ditebak atau direkonstruksi oleh model.

### C3. Periode, scope, atau satuan tidak terbukti

1. Sistem menunjukkan observasi dan alasan mengapa periode, scope, satuan, atau hubungan sumber tidak dapat dipastikan.
2. PMO menyediakan bukti tambahan atau reviewer mengoreksi informasi sesuai kewenangannya dan jejak keputusan yang berlaku.
3. Sampai ada dasar yang cukup, nilai dapat ditampilkan sebagai klaim bersumber jika aman, tetapi perbandingan atau tren yang bergantung padanya tetap berstatus belum dapat dinilai.

**Hasil:** masalah pada satu observasi tidak memblokir domain lain. Jika periode harus dipilih manusia, reviewer/PMO dapat melakukannya; alur persisnya masih keputusan desain.

### C4. Dua dokumen atau dua nilai bertentangan

1. Sistem menampilkan nilai yang bertentangan, sumber, scope, periode, dan alasan konflik.
2. Reviewer memeriksa otoritas sumber sesuai domain dan memutuskan atau meminta evidence tambahan.
3. Sistem menyimpan keputusan tanpa menghapus sumber asli dan menghasilkan versi hasil baru jika perbandingan terdampak.

**Hasil:** dokumen terbaru tidak otomatis menang; konflik yang belum diselesaikan tidak ditampilkan sebagai fakta pasti.

### C5. Nama paket, milestone, atau ID risiko berbeda

1. Sistem dapat menampilkan kandidat hubungan yang didukung sumber.
2. Reviewer menyetujui atau menolak mapping dalam scope proyek. Label milestone yang identik dan ID risiko yang persis sama dapat dicocokkan sesuai kontrak domain.
3. Sistem memakai mapping yang telah diterima untuk perbandingan yang relevan dan memperbarui hasil terdampak.

**Hasil:** nama mirip saja tidak menyebabkan penggabungan; mapping yang berlaku dapat digunakan kembali sesuai scope-nya.

### C6. Baseline perlu direvisi atau perubahan scope dilaporkan

1. PMO mengunggah dokumen perubahan, revisi rencana, atau sumber yang menjelaskan perubahan scope.
2. Sistem menampilkan status yang dinyatakan sumber dan kandidat perubahan/baseline beserta scope, tanggal, dan sumbernya.
3. Reviewer berwenang memeriksa serta menerima atau menolak kandidat pengganti.
4. Setelah penggantian disetujui, sistem memperbarui perbandingan yang terdampak dan menjaga jejak versi lama.

**Hasil:** dokumen yang lebih baru atau klaim perubahan yang disetujui di sumber tidak otomatis mengubah baseline aktif aplikasi.

## D. Menggunakan overview dan Tinjauan Assurance

### D1. Melihat kondisi proyek saat ini atau periode tertentu

1. PM membuka overview proyek dan melihat periode, status pembaruan, serta kondisi **Progress, Schedule, Budget, dan Risk secara terpisah**.
2. Overview menunjukkan nilai dan status yang didukung sumber, perubahan yang sebanding, hambatan, milestone/tindakan relevan, serta gap.
3. PM memilih atau menavigasi periode yang tersedia; periode yang ditampilkan selalu terlihat. Ketika data berubah, sistem membedakan hasil sebelumnya dari versi terbaru yang berhasil.
4. PM membuka detail suatu temuan untuk melihat kutipan, file, lokasi, periode, scope, aturan, dan koreksi jika tersedia.

**Hasil:** PM dapat menjawab apa yang diketahui dan apa yang membutuhkan perhatian tanpa melalui wizard assurance. Default tampilan terbaru masih usulan, bukan pengganti hak PMO memilih periode perbandingan.

### D2. Membandingkan progress, jadwal, dan biaya

- **Progress:** PM melihat planned/actual dan perubahan bila scope, periode, dan satuan sebanding. RAG sumber ditandai sebagai klaim sumber; status hitungan memerlukan aturan proyek yang disetujui. Sistem tidak menghitung progress total proyek dari persentase WBS.
- **Schedule:** PM membandingkan tanggal baseline dan forecast yang dilaporkan untuk milestone/work package yang sama. Persentase progress tidak otomatis menjadi forecast tanggal.
- **Budget:** PM melihat baseline, actual, committed, dan forecast total secara terpisah jika tersedia. Deviasi baseline terhadap forecast membutuhkan scope dan mata uang yang sebanding; permintaan pembelian tidak otomatis menjadi committed cost.
- **Risk:** PM melihat risiko dan perubahan bila identitas, skala, periode, dan coverage memenuhi kontrak. Ketiadaan risiko pada dokumen baru bukan bukti risiko sudah ditutup.

**Hasil:** setiap domain menunjukkan nilai, sumber, dan alasan jika perbandingan belum bisa dilakukan; tidak ada skor proyek gabungan yang dibuat sistem.

### D3. Membuka Tinjauan Assurance secara terarah

1. PM atau reviewer membuka detail assurance dari overview atau navigasi yang nantinya disepakati.
2. Pengguna memeriksa observasi, sumber, keputusan baseline/mapping, gap, dan riwayat asesmen.
3. Reviewer berwenang melakukan koreksi atau keputusan yang dibutuhkan. Pengguna berwenang tetap dapat menjalankan analisis manual terarah bila diperlukan.
4. Sistem mempertahankan sumber asli dan jejak keputusan; hasil yang terdampak diperbarui dengan versi yang dapat ditelusuri.

**Hasil:** kemampuan assurance tetap ada sebagai alat pemeriksaan mendalam, tetapi tidak menjadi langkah wajib sebelum PM melihat overview.

### D4. Melihat tindakan rapat, hambatan, dan deliverable

1. PM membuka item yang dilaporkan sumber, seperti action item MoM, PIC, target, hambatan, milestone, atau status submission deliverable.
2. Sistem membedakan tindakan yang benar-benar tercantum pada sumber dari saran sistem; jika PIC, target, atau status tidak tersedia, tampilkan tidak diketahui.
3. Tanggal relatif seperti “minggu depan” tetap ditampilkan sebagai teks sumber jika tanggal pastinya tidak dapat dibuktikan. Hubungan sebab-akibat atau dampak ke jadwal tidak disimpulkan tanpa sumber.

**Hasil:** PM mendapat konteks tindakan tanpa penugasan atau klaim yang dibuat-buat. Kontrak data tambahan untuk beberapa item ini masih keputusan terbuka.

## E. Report dan riwayat

### E1. Membuat draft report

1. PM/pengguna berwenang memilih periode dan snapshot yang ingin dilaporkan.
2. **Usulan sementara:** pengguna meminta pembuatan draft melalui satu tindakan; pembuatan otomatis masih keputusan terbuka.
3. Sistem membuat draft dari snapshot terpilih, termasuk kondisi per domain, perubahan yang didukung, temuan, tindakan bersumber, gap, dan referensi yang tersedia.
4. Draft menyimpan identitas versi snapshot dan sumber agar isinya dapat ditelusuri.

**Hasil:** angka dan keterbatasan draft konsisten dengan overview **untuk snapshot yang sama**, bukan harus selalu sama dengan overview terbaru setelah ada perubahan.

### E2. Mengedit, mereview, dan mendistribusikan report

1. Penyusun memeriksa isi dan keterbatasan. Koreksi editorial tidak mengubah evidence atau baseline.
2. Jika angka atau sumber salah, reviewer mengoreksi evidence melalui alur review; asesmen baru dapat menghasilkan snapshot dan draft/revisi baru.
3. Reviewer berwenang memeriksa report dan mengakui keterbatasan sebelum distribusi final sesuai kebijakan proyek.
4. Cara ekspor/format unduhan dan penanganan revisi draft masih keputusan produk; dokumen ini tidak mengasumsikan format atau hak ekspor baru sudah disetujui.

**Hasil:** laporan final tidak menyembunyikan gap dan tidak otomatis disetujui kembali setelah kontennya berubah. Perluasan report harus diselaraskan dengan batas output awal di `CONTEXT.md`.

### E3. Overview berubah setelah draft/report dibuat

1. Bukti baru, koreksi, perubahan baseline, atau backfill memicu asesmen baru untuk periode yang terdampak.
2. Overview menampilkan versi terbaru yang berhasil atau status bahwa pembaruan belum selesai, sesuai kebijakan freshness yang disepakati.
3. Draft/report yang sudah dibuat tetap terhubung ke snapshot asal. Pengguna dapat melihat bahwa ada versi lebih baru dan, jika desain mengizinkan, membuat revisi berdasarkan snapshot baru.

**Hasil:** pembaca tidak melihat isi report historis berubah diam-diam. Kebijakan refresh draft dan mekanisme revisinya masih terbuka.

## F. Gangguan, izin, dan pemulihan

### F1. Pemrosesan dokumen sedang berjalan, tertunda, atau gagal

1. PMO melihat status yang membedakan antrean, pemrosesan, tertunda, gagal, dan perlu review beserta alasan yang tersedia.
2. Sistem mempertahankan observasi valid yang sudah dipublikasikan dan menunjukkan coverage yang belum selesai. Overview tidak mengubah bagian yang belum diproses menjadi data tidak ada atau nol.
3. Jika kewenangan dan kebijakan recovery mengizinkan, PMO mengikuti tindakan yang ditawarkan untuk memperbaiki, mengganti, atau mencoba ulang pemrosesan dokumen. Penanganan kuota/rate limit mengikuti workflow dokumen, bukan loop retry asesmen.
4. Setelah data baru berhasil dipublikasikan, asesmen terdampak dapat diperbarui.

**Hasil:** PMO tahu apa yang dapat dilakukan dan dapat membedakan hasil lama dari pembaruan yang belum selesai. Detail retry bergantung pada pekerjaan ketahanan job yang masih berjalan.

### F2. Bukti atau keputusan berubah saat asesmen berjalan

1. PMO mengunggah sumber atau reviewer mengubah keputusan ketika asesmen sebelumnya masih berjalan.
2. Sistem menjaga kepemilikan proses dan versi input; hasil yang tidak lagi cocok tidak dipublikasikan sebagai yang terbaru.
3. Sistem memproses versi terbaru yang relevan tanpa kehilangan pembaruan terakhir. PM melihat status pembaruan atau kegagalannya.

**Hasil:** hasil tidak ganda atau tertimpa oleh proses lama; report yang dipin tetap merujuk versi asal.

### F3. Pengguna tidak memiliki hak untuk keputusan

1. PM dapat melihat data dan gap sesuai akses proyeknya.
2. Jika keputusan memerlukan reviewer berwenang, sistem menjelaskan kebutuhan tersebut dan membatasi tindakan sesuai role.
3. Reviewer yang berwenang mengambil keputusan; sistem memperbarui hasil yang terdampak.

**Hasil:** akses membaca tidak otomatis memberikan hak menyetujui baseline, mapping, atau report. Cara pemberitahuan atau penugasan reviewer masih perlu desain.

## Batas dan keputusan yang belum final

1. **Periode tampilan:** default snapshot terbaru terpublikasi dan navigasi riwayat masih usulan; hubungan dengan periode yang dipilih PMO dan fallback tanpa tanggal terbukti perlu diputuskan.
2. **Frekuensi pelaporan:** konfigurasi mingguan/bulanan per proyek atau sumber belum diputuskan dan tidak boleh dipaksakan dari fixture.
3. **Draft report:** otomatis atau satu tindakan, kebijakan refresh/revisi, format unduhan, dan hak distribusi masih perlu keputusan dan penyelarasan kontrak.
4. **Snapshot dan freshness:** identitas versi, invalidasi, coalescing, backfill, tampilan versi lama, dan migrasi perlu desain serta pengujian.
5. **Konten tambahan:** action item, readiness, deliverable, dan perubahan scope memerlukan penilaian kontrak/data; tidak semua jenis proyek akan memiliki semua bagian.
6. **Ownership pekerjaan:** sebelum implementasi yang tumpang tindih, integrator dan owner PMO harus menyepakati frontier tiket 04/05/06/07 serta handoff optimisasi LLM. Lihat [plan](plan.md#koordinasi-dengan-optimisasi-llm).

## Rujukan

- [Plan perubahan overview dan report](plan.md): tahapan, kandidat asesmen, kriteria penerimaan, dan batas integrasi.
- [CONTEXT.md](../../CONTEXT.md): kontrak domain, periode, baseline, dan evidence.
- [ADR baseline](../../docs/adr/0002-reviewer-approved-domain-baselines.md) dan [ADR mapping](../../docs/adr/0004-reviewer-approved-entity-mappings.md).
- [Rencana orkestrasi PMO](../pmo-health-orchestration/plan.md): pekerjaan yang sudah berjalan dan ketentuan verifikasi.
