# PLAN v2 — E2E Live Userflow: perbandingan & outlook antar dokumen

Diperbarui: 2026-11-09 · Branch `development` · Pengganti `PLAN.v1.md` (disimpan untuk audit).

## 0. Tujuan

**Setiap file yang diunggah harus menambah informasi yang terlihat di Overview.** Overview harus mampu menampilkan, dari perbedaan dokumen ke dokumen:

1. **Status kesehatan** per domain (Anggaran, Jadwal, Progres, Risiko) dan satu verdict proyek.
2. **Perbandingan**: baseline vs aktual (biaya, jadwal), dan periode vs periode (progres, risiko).
3. **Outlook**: milestone berikutnya, keterlambatan terhadap baseline, risiko baru/ditutup/naik.

Jumlah file boleh bertambah selama tiap penambahan punya asersi yang jelas (§4, §6).

### 0.1 Mengapa v1 diganti (hasil kurasi 2026-11-09)

| Kelemahan v1 | Dampak |
|---|---|
| F4 menuntut kartu kesehatan, tetapi status baru ada setelah baseline diterima (F5, deferred) dan variance butuh W5 (dikecualikan) | Run minimum dijamin menghasilkan layar penuh gap |
| "DATA GAP = nilai, bukan kegagalan"; gap dengan alasan = PASS | Layar tanpa informasi tetap lulus |
| Oracle tidak dijadikan asersi per bukti (12,50%, 11,45%, 9 risiko, M3–M7, 1,31 M) | Tidak ada yang mengukur "isi berguna" |
| Tidak ada kriteria keterbacaan UI | String validator mentah di layar dinilai PASS |
| Langkah reviewer tidak dirinci | Tidak ada metadata terkonfirmasi → tidak ada snapshot (akar utama run lama) |
| Penerimaan item `needs_review` tidak diatur | Risiko/aksi MoM tidak pernah sampai overview |
| Tidak ada skenario ketahanan | Satu bug sitasi menghabiskan 8 percobaan |

## 1. Hasil: tiga tingkat

| Tingkat | Arti | Contoh |
|---|---|---|
| **USEFUL** | Overview menampilkan nilai/perbandingan bersumber yang cocok oracle atau dapat ditelusuri ke sumber | Progres SB01 12,5% vs planned 11,45%, Green |
| **HONEST-GAP** | Sistem menyatakan tidak ada bukti, dengan alasan satu kalimat berbahasa manusia, dan menunjuk tindakan yang membuka gap | "Baseline anggaran belum diterima — buka Tinjauan Assurance" |
| **FAIL** | Angka salah, fabrikasi, kosong tanpa alasan, alasan berupa string internal, atau status saling bertentangan | `milestones[0] was excluded because…` di kartu |

**Run lulus hanya bila** (G1–G6, §7). HONEST-GAP boleh ada, tetapi tidak boleh menjadi hasil dominan: pada Wave akhir minimal **3 dari 4 domain USEFUL**.

## 2. Aturan mengikat

1. **GUI-first** lewat Ego Browser (`ego-browser skill` dahulu; satu TaskSpace). Database penuh lokal (`127.0.0.1:54321`); dilarang `supabase db push` atau apa pun yang menarget cloud. Proyek lama `c9e49191-…` dan `89ea311b-…` (riwayat E2E) tidak dihapus; proyek baru dibuat per run bila perlu data bersih.
2. **Perbaikan diizinkan setelah akar masalah terbukti** (bukan tebakan): kutip bukti (query DB, eksekusi n8n, log), perbaiki di satu titik pusat, jalankan test terkait, catat di `failures.md` sebagai `FIXED`. **Dilarang**: mengubah oracle, melonggarkan validator numerik/sitasi, mengisi angka manual, bulk-accept tanpa verifikasi sumber.
3. **Stop**: HTTP 429/quota; app down; kegagalan identik 2×. Jangan retry sebelum akar masalah berubah.
4. **Job tanpa pembaruan >30 menit**: cek `n8n.execution_entity` dan jangan tunggu lease habis. Pelajaran: eksekusi n8n bisa mati (`error`) sementara job tetap `processing`.
5. Upload **serial** (satu file, tunggu terminal). Dua slot LLM paralel dipakai satu job.
6. Rahasia/password tidak dicetak, disimpan, atau ditangkap screenshot. Login: `ibayganteng@gmail.com`, password hanya lewat UI/handoff.
7. Worktree kotor dipertahankan; tanpa `reset`/`clean`/`checkout`. Server harus `next start` (bukan `next dev`) — verifikasi lewat `lsof` + `ps`, bukan hanya HTTP 200.

## 3. Pra-flight

| # | Cek | Expected |
|---|---|---|
| P1 | Branch/HEAD/worktree dicatat | tercatat |
| P2 | `.env.local`: `XASS_EXTRACTION_MAX_GROUP_CHARACTERS`, `XASS_EXTRACTION_MAX_GROUPS` (≥64), `XASS_ASSESSMENT_SECRET`, `XASS_LLM_*` (hanya presence) | hijau |
| P3 | `node --test tests/integration/*.test.mjs`; catat jumlah gagal. Per 2026-11-09: **6 gagal sebelum perubahan apa pun** (3 di `ticket-04-progress-measure-kind`) — selidiki sebelum Wave A | angka gagal terdokumentasi |
| P4 | `:3000` dilayani `next start` (`lsof`+`ps`); build terbaru setelah perubahan source | hijau |
| P4b | Supabase lokal healthy; REST 200 dari host dan n8n | hijau |
| P5 | n8n: Polling + Automatic Assessment active; Compose config valid; tidak ada DB webhook lain | hijau |
| P6 | API model: satu request minimal ke gateway terkonfigurasi → 200 | hijau |
| P7 | n8n: tidak ada eksekusi `running` >30 menit, dan eksekusi `error` 2 jam terakhir dijelaskan | hijau |
| P8 | Proyek uji dibuat via UI; ID dicatat | hijau |

## 4. Paket bukti bertahap

Semua file ada di `demo-evidence-fixtures/smart-building-itb/`. Setiap wave diunggah serial, dikonfirmasi (§5), lalu overview diperiksa **sebelum** wave berikutnya.

| Wave | File | Tujuan | Menambah apa di overview |
|---|---|---|---|
| **A — baseline** | `00_baseline/KEGIATAN SMART BUILDING.xlsx` | Baseline jadwal (±85 item, milestone M3–M7) | Jadwal: baseline |
| | `00_baseline/Spesifikasi Teknis….xlsx` | Cost baseline hardware **1.309.670.793** | Anggaran: baseline |
| | `00_baseline/Perhitungan dari Spesifikasi….xlsx` | HPS, rincian pembagian | Anggaran: rincian |
| | `00_baseline/Pengajuan Pembelian Hardware….xlsx` | Committed cost **1.375.170.793** | Anggaran: perbandingan (turunan: +65.500.000, ≈ +5,0%) |
| **B — W4** | `sessions/2026-10-09_w4/MoM_2026-10-09_Diskusi_Teknis.docx` | Keputusan, risiko, aksi | Risiko, aksi, outlook |
| | `…/01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx` | Progres on-track | Progres: aktual 12,50% vs planned 11,45% |
| | `…/02_Kamera_Pengawasan…`, `…/10_Ventilasi…`, `…/11_Pengelolaan_Utilitas…` | Komponen kritis (kontras dengan SB01) | Verdict beda per komponen |
| **C — W5** | `sessions/2026-10-16_w5/MoM_2026-10-16_Diskusi_Teknis.docx` + file SB01 (nama sama dengan W4) + SB02/SB10/SB11 W5 | Perbandingan periode W4→W5 | Delta progres: SB01 +7,9 pp aktual, variance +2,27 pp, Green |
| **D — W6/W7** (opsional) | `sessions/2026-10-23_w6/`, `sessions/2026-10-30_w7/` | Risiko baru/ditutup/naik, checkpoint 60% | Outlook risiko dan milestone |
| **E — S5 negative** | `DOKUMEN ASLI/Pemantau Project/2. KAMERA PENGAWAS/02_Kamera_Pengawasan_Subcontractor_Weekly.xlsx` | Original weekly template with no `Actual %` values in its 16 reporting rows | Verify no fabricated W5 actual; preserve the missing actual as a gap. |

Penambahan file di luar tabel (mis. 12 komponen penuh, MoM lain di `mom/`) dipersilakan; tambahkan barisnya di sini dengan kolom "menambah apa di overview" **sebelum** unggah. Waktu per file XLSX besar ±15–25 menit; sesi penuh 12 file ≈ 3+ jam.

### 4.1 Skenario minimal (M) — hemat token

Tujuan: overview muncul dengan perbandingan antar dokumen memakai panggilan LLM sesedikit mungkin. Biaya terukur (jumlah percobaan group per file, tiap percobaan = 2 panggilan model): KEGIATAN 117, SB01 W4 50, MoM W4 3, HPS 183 (akumulasi retry). Karena itu:

| Urutan | File | Peran | Alasan |
|---|---|---|---|
| 1 | `00_baseline/KEGIATAN SMART BUILDING.xlsx` | Baseline | Satu-satunya baseline jadwal; membuka Jadwal |
| 2 | `sessions/2026-10-09_w4/01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx` | Current, cut-off 2026-10-09 | Progres W4 |
| 3 | `sessions/2026-10-09_w4/MoM_2026-10-09_Diskusi_Teknis.docx` | Supporting, 2026-10-09 | Murah (3 group); risiko, keputusan, aksi |
| 4 | `sessions/2026-10-16_w5/01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx` | Current, cut-off 2026-10-16 | Perbandingan periode W4→W5 |

**Dikecualikan dari M:** Perhitungan/HPS (183 percobaan, hasil 0 observasi biaya), Pengajuan, Spesifikasi, SB02–SB12, W6/W7, MoM W5. Akibatnya **Anggaran tetap HONEST-GAP** pada run M; gate G4 untuk run M adalah ≥2 dari 4 domain USEFUL (Jadwal, Progres) ditambah perbandingan W4→W5 tampil atau blocker tercatat. Tambahkan Spesifikasi (62 KB, cost baseline 1.309.670.793) bila anggaran ingin dicoba.

Hentikan run M bila SB01 W5 tidak mencapai terminal dalam 45 menit; jangan lanjut ke file berikutnya.

## 5. Langkah reviewer (wajib; sumber gate asesmen otomatis)

Asesmen otomatis hanya berjalan bila periode dan peran dikonfirmasi lewat accordion **"Metadata dokumen dan detail pembacaan" → "Periksa metadata"**. Isi per file (tidak mengikuti saran sistem bila bertentangan dengan tanggal dokumen):

| File | Jenis | Peran | Tanggal dokumen | Periode |
|---|---|---|---|---|
| KEGIATAN | Schedule | Baseline | 2026-09-18 | 2026-09 |
| Spesifikasi Teknis | Approved Baseline | Baseline | 2026-09-18 | 2026-09 |
| Perhitungan (HPS) | Approved Baseline | Baseline | 2026-09-18 | 2026-09 |
| Pengajuan | Procurement Request | Current | 2026-10-02 | 2026-10 |
| W4 weekly SBxx | Progress Report | Current | 2026-10-09 | **2026-10-09** (tanggal penuh, B1 sudah diperbaiki) |
| MoM W4 | Meeting Minutes | Supporting | 2026-10-09 | 2026-10-09 |
| W5 weekly SBxx / MoM W5 | idem | idem | 2026-10-16 | 2026-10-16 |

Field "Periode" kini berupa **input tanggal** (cut-off), bukan bulan. Isi dengan tanggal cut-off laporan (`Cut-off Date` di sheet Weekly Report). Baseline boleh diisi tanggal persetujuan (2026-09-18).

Setelah konfirmasi: periksa baris `assurance_assessment_jobs` (queued → succeeded) dan `assurance_assessment_snapshots`. Item `needs_review` diterima **satu per satu hanya bila kutipan sumbernya cocok**; catat jumlah diterima/ditolak. Baseline diterima di Tinjauan Assurance oleh reviewer (alur F5 lama).

## 6. Skenario dan asersi

Setiap asersi diberi hasil USEFUL / HONEST-GAP / FAIL (§1).

### S1 — Ingress dan ketahanan (tiap file)
- Status terminal `Selesai`/`needs_review` dalam ≤45 menit; tidak ada eksekusi n8n `error` untuk job tersebut; tidak ada `invalid fact citation`.
- Bila `document_extraction_limit_exceeded`: catat sebagai batas input; naikkan `XASS_EXTRACTION_MAX_GROUPS` hanya dengan persetujuan user.
- Retry memakai hasil group yang tersimpan (ukur: panggilan LLM retry < panggilan percobaan pertama) — saat ini group ber-warning disimpan `failed` dan dihitung ulang (**gap diketahui**, §8-B4).

### S2 — Fidelitas ekstraksi terhadap oracle
| Bukti | Expected (oracle) |
|---|---|
| W4 SB01 | planned **11,45%**, actual **12,50%**, variance +1,05 pp, RAG Green; WBS % `[1.0, 0.8125, 0, …]`; milestone berikut "1.2 Dokumen desain teknis disetujui — 16-Okt-2026" |
| W5 SB01 | planned **18,13%**, actual **20,40%**, variance +2,27 pp, Green |
| W6 / W7 SB01 | actual 28,3% / 38,1%; planned 27,07% / 36,7% |
| Rollup W4 | rata-rata aktual 9,63%; on-track SB01/04/05/06/08/09/12; perlu perhatian SB02/03/07; kritis SB10/11 (sistem tidak boleh membuat skor gabungan tanpa menandai sumber) |
| Spesifikasi | hardware total 1.309.670.793 |
| KEGIATAN | milestone M3 31-Okt (60%), M4 30-Nov, M5 4-Des, M6 18-Des, M7 31-Des |
| Risiko W4 (12 file) | 9 terbuka; baru: R-SB03-001, SB05-001, SB07-001, SB08-001, SB09-001/002, SB10-001, SB11-001, SB12-001 |

Angka yang tidak terbaca (mis. 12,50% bila cache formula W4 tidak tersedia) = **FAIL ekstraksi** dengan sebab dicatat, bukan HONEST-GAP, karena oracle menyatakannya tersedia di sel literal `Weekly Report!D7`.

### S3 — Gate metadata dan snapshot
Setelah §5: snapshot untuk cut-off yang benar terbit; tidak ada snapshot untuk dokumen tanpa periode terkonfirmasi; perubahan metadata memicu job baru.

### S4 — Verdict Overview (tanpa membuat Tinjauan Assurance manual)
Satu verdict proyek dan satu status + satu angka per domain terlihat tanpa scroll.

### S5 — Perbandingan baseline vs aktual
- Anggaran: baseline 1.309.670.793 vs committed 1.375.170.793 → selisih dan persen tampil.
- Jadwal: tanggal baseline vs prakiraan, hari keterlambatan; checkpoint 60% (31 Okt) tidak tercapai merata pada W7 → temuan jadwal.
- Progres: planned vs actual dengan RAG sesuai aturan (variance ≤ −10% Red; −10% < v ≤ −5% Amber; selain itu Green).

### S6 — Perbandingan antar periode (W4 → W5 → W6 → W7)
Delta aktual, delta variance, perubahan RAG per komponen; dokumen bernama sama tidak menimpa dan tidak dianggap duplikat. B1 sudah diperbaiki: tiap cut-off tanggal menjadi snapshot terpisah. Yang masih harus dibuktikan di run: apakah overview benar-benar menampilkan delta antar snapshot (W4→W5). Bila snapshot terpisah ada tetapi overview tidak menampilkan delta, catat sebagai **FAIL (gap tampilan)**, bukan HONEST-GAP.

### S7 — Perubahan risiko lintas sesi
W6: baru R-SB02-003, R-SB10-002. W7: ditutup R-SB01-002, SB03-001, SB04-002, SB05-001, SB09-002, SB11-002; rating naik Medium→High R-SB02-001. Total terbuka: W4 9, W5 28, W6 30, W7 24.

### S8 — Outlook
Milestone berikut per komponen, hitungan hari terhadap baseline, daftar komponen kritis. Tanpa data forecast eksplisit: HONEST-GAP satu kalimat.

### S9 — Keterbacaan UI (kriteria terukur)
| Kriteria | Ambang |
|---|---|
| Verdict proyek terlihat di viewport pertama | ya |
| String internal di tampilan utama (regex `\[\d+\]`, `was excluded because`, `assurance_observations\.`, `Source chunks`) | 0 kemunculan |
| Teks terpotong di tengah kata | 0 |
| Dua panel menilai domain yang sama dengan label berbeda | 0 |
| Kata tampil di 2 viewport pertama (usulan ambang, sesuaikan setelah baseline diukur) | ≤ 400 |
| Setiap grafik kosong menjelaskan sebab dan langkah pembuka | ya |
| Detail teknis/diagnostik | dilipat, bukan tampilan utama |

### S10 — Draft report dan konsistensi manual (retensi dari v1)
Draft report satu klik dari overview: isi sesuai snapshot, gap jujur, tiap angka tertelusur. Satu Tinjauan Assurance manual W4 (cut-off 2026-10-09) harus konsisten dengan snapshot otomatis (12,50%); selisih tanpa penjelasan = FAIL.

## 7. Gate lulus run

| Gate | Syarat |
|---|---|
| G1 | S1 untuk semua file di wave yang dijalankan |
| G2 | S2: semua angka oracle yang berlaku tampil benar; tidak ada angka salah |
| G3 | S3: snapshot terbit untuk setiap cut-off terkonfirmasi |
| G4 | S4+S5: minimal 3 dari 4 domain USEFUL pada wave terakhir |
| G5 | S6 (jika Wave C dijalankan): delta antar periode tampil di overview, atau gap tampilannya tercatat dengan bukti snapshot per cut-off |
| G6 | S9: seluruh kriteria keterbacaan terpenuhi |

## 8. Blocker produk yang diketahui (putuskan sebelum Wave C)

| ID | Temuan | Bukti | Dampak |
|---|---|---|---|
| **B1 — FIXED 2026-11-09** | Periode pelaporan dulu dinormalkan ke tanggal 1 bulan dan input form `type="month"`. Kini tanggal penuh dipertahankan (`parseOptionalReportingPeriod`), form `type="date"`, label periode menampilkan hari | Terverifikasi live: W4 → cut-off `2026-10-09` terpisah dari `2026-10-01`, asesmen `succeeded`. Test `phase-6-evidence-metadata` diperluas | S6/S7 kini mungkin. **Belum terverifikasi:** apakah overview menampilkan delta progres antar snapshot (W4→W5) |
| **B8 — FIXED 2026-11-09** | Menilai ulang cut-off yang sudah punya snapshot gagal 5× dengan `violates foreign key constraint "assurance_assessment_snapshots_superseded_by_fkey"` | Penyebab: `superseded_by = snapshot_id` ditulis sebelum snapshot baru di-INSERT. Migrasi `202611090001_snapshot_supersede_fk_deferred.sql` (FK deferrable). Terverifikasi: gen 1 ter-supersede, gen 2 terbit | Tanpa ini setiap perubahan metadata pada cut-off yang sudah dinilai gagal |
| B2 | Halaman Trends adalah placeholder "Sedang Dikembangkan" | `src/app/app/projects/[projectId]/trends/page.tsx` | Tidak ada tampilan tren multi-periode khusus; perbandingan hanya lewat overview/assurance |
| B3 | W4 XLSX: cache formula tidak tersedia → 16 dari 33 group gagal; 12,50% tidak terbaca | DB `document_extraction_groups`; log E2E | S2 W4 FAIL sampai ada keputusan penanganan cache formula |
| B4 | Group dengan warning disimpan `failed` tanpa hasil sehingga retry menghitung ulang semuanya | `document-extraction.ts` (`status: partial ? "failed" : "completed"`) | Retry ≈ 20 menit penuh |
| B5 | HPS: 0 observasi biaya; interpretasi sheet masih "candidate-only" dan butuh konfirmasi reviewer | `documents.processing_error` | Anggaran 0 sumber |
| B6 | Ringkasan dokumen sering gagal validasi (MoM, W4) | exec-log | Ringkasan kosong di UI |
| B7 | 6 test integrasi gagal pada HEAD yang kotor | P3 | Regresi tak terdiagnosis |

Sudah diperbaiki (2026-11-09): `excerpt` sitasi kini di-trim sehingga node n8n "Build Publish Payload" tidak menolak dokumen karena spasi di ujung chunk (`worker/src/services/document-extraction.ts`, `allowedSourceCitations`). Belum di-commit; belum ada test regresi khusus.

## 9. Pencatatan

Kegagalan ke `report/failures.md` + `failures.json`:

```json
{ "id": "S6-01", "phase": "S6", "step": "...", "expected": "...", "actual": "...",
  "refusalString": "<persis>", "screenshot": "report/shot-….png", "timestamp": "ISO",
  "hypothesis": "model | parser | validator | app | env | infra",
  "rootCauseConfirmed": false, "severity": "high|medium|low", "status": "OPEN|FIXED|WONTFIX" }
```

Satu kejadian = satu entri; bedakan hipotesis dari akar terkonfirmasi; screenshot tiap kegagalan; keberhasilan ringkas ke `report/exec-log.md`.

**Deliverable akhir** `report/final-e2e-report.md`: tabel gate G1–G6; oracle vs aktual per bukti; jumlah USEFUL / HONEST-GAP / FAIL per skenario; daftar kegagalan; keputusan atas (1) dokumen diterima? (2) ekstraksi per domain? (3) overview berguna dan terbaca? (4) perbandingan/outlook antar dokumen tampil? (5) alur otomatis layak sebagai default? — plus rekomendasi.

## 10. Catatan Ego Browser

- URL: `/app/projects/<id>/{dashboard,documents,assurance}`.
- Form metadata ada di `<details>` dengan `<summary>` "Periksa metadata". Dialog dokumen merender form untuk semua dokumen; kunci form lewat `input[name=documentId]`.
- Halaman tidak auto-refresh; muat ulang untuk melihat status job terbaru. Ref snapshot bergeser setelah render ulang; ambil snapshot baru sebelum klik.
- Setelah aksi, baca ulang URL/snapshot dan verifikasi status di DB (read-only) sebelum lanjut.
