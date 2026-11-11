# Laporan E2E live — local userflow

Tanggal: 2026-11-09 · Branch `development` · Project `E2E testing building smart` (`89ea311b-9216-47e9-97a5-02c29e7b9827`)

## Ringkasan status

| Area | Status | Hasil |
|---|---|---|
| OpenCode model access | PASS | Minimal Chat Completions request ke gateway yang dikonfigurasi, model `glm-5.3-flash`, HTTP 200 dan JSON sesuai. Key tidak dicetak; CLI `opencode` tidak terpasang, yang diuji adalah endpoint API langsung. |
| Pra-flight lokal | PASS | Supabase lokal dan P1–P3/P4b/P5/P6 tercatat hijau. Setelah otorisasi user, port 3000 diganti dari `next dev` ke `npm start → next start`; listener production terverifikasi HTTP 200. |
| F1 — ingress | PASS (allowed terminal-state criterion) | Four selected files were uploaded serially and reached terminal `needs_review`. This satisfies F1’s terminal requirement, not content validation. |
| F2 — parsing/metadata | PARTIAL / DATA GAP | Source review and metadata confirmation completed where supported: W4/MoM metadata is confirmed (actor unknown); HPS is `Procurement Request` / `Bukti Pendukung` with no date/period; KEGIATAN is `Schedule` / `Baseline Disetujui` / `2026-09-18` with no confirmed reporting period. No extracted fact was accepted; candidate-only and citation/validation warnings remain. |
| F3 — asesmen otomatis | FAIL / NOT REFRESHED | Generation-4 job was requeued after a snapshot foreign-key violation. The authorized `limit=1` POST returned `processed: 0`; only generation 2 exists and is stale. Dashboard still says `Pembaruan berjalan`. |
| F4 — overview | FAIL / DATA GAP | Overview is visible but stale: version 2, cutoff `2026-10-01`, 48 observations from 4 files. Budget/schedule/progress/risk cards expose gaps (0/19/29/0 observations). No W4→W5 chart or explicit empty-state explanation; W5 was excluded and W4 `12.5%` is missing. |
| F5–F7 | DEFERRED | Outside the minimum F1–F4 scope. |

**Recovery status:** The user explicitly requested agent takeover of existing TaskSpace ID `0`; it was claimed, with no replacement TaskSpace created. Original ID `1` remains unavailable. F2 metadata review and F4 overview inspection completed in the restored page. `needs_review` was treated as an allowed terminal outcome and did not stop the run. No individual facts/baseline were accepted, no manual Assurance Review was created, and no fixture/code was changed.
## Scope dan bukti run

Atas instruksi user, file yang dipilih hanya yang diperkirakan berkontribusi pada overview: W4 Weekly, MoM W4, Perhitungan HPS, dan KEGIATAN baseline. Pengajuan dikecualikan karena role cue ambigu dan dapat menghasilkan nilai biaya 0; W5 dikecualikan karena percobaan terdahulu terkena batas 32 extraction groups. Tidak ada fixture yang diubah, dipecah, atau diunggah ulang.

| Bukti | Oracle/rencana | Hasil pada project baru |
|---|---|---|
| W4 `01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx` | Actual 12,50%, cut-off 2026-10-09; planned/variance dari oracle | Submission `a5653867`, batch `e77d2160`, job `a419e868-c30c-4719-81e1-e6b1ef25bef3`; `needs_review`, attempt 1/3, 43 item. UI menunjukkan 240 hasil formula kosong dan 207 cached formula values dengan freshness tidak diketahui; ringkasan kosong; filter fakta `12.5` menghasilkan 0 baris. Saran awal periodenya `2026-09-01`; UI kemudian menunjukkan metadata terkonfirmasi `Progress Report` / `Periode Berjalan`, tanggal `2026-10-09`, periode `2026-10-01`. Agent tidak menyimpan metadata; actor/trigger tidak terverifikasi. [Screenshot status review](shot-f1-w4-needs-review-01.png). |
| MoM W4 `MoM_2026-10-09_Diskusi_Teknis.docx` | Sekitar 19 item; action items dengan PIC dan target | Submission `73188c12`, batch `befb9cab`, job `f58775d9-587e-4e6c-9dfc-d0956884d7b4`; `needs_review`, attempt 1/3, 22 item (8 risiko, 2 isu, 3 milestone, 5 keputusan, 4 tindakan). Warning persis: `Conflicting evidence groups disagreed on suggested_workstream; those metadata fields were left blank. The prioritized whole-document summary could not be validated; review the extracted evidence.` Ringkasan kosong. UI kini menunjukkan metadata terkonfirmasi `Meeting Minutes` / `Bukti Pendukung`, tanggal `2026-10-09`, periode `2026-10-01`; agent tidak menyimpannya dan actor/trigger tidak terverifikasi. Workstream kosong; item tidak disetujui. |
| Perhitungan HPS | Kolom HPS sebagai cue `approved_baseline` | Submission `6c43c356`, batch `cfe0615a`. Job awal `4ba30cc1-de76-4687-b86c-02f4f46d66c2` gagal attempt 2/3 (`worker_failed`, `socket hang up`, 0 item) saat server diganti. Retry `8456c98b-d5ba-48cd-b486-c1126401c6f8` selesai `needs_review` attempt 2/3; extraction run `9cec4f87-33ed-447a-b49d-68f7709fce06` berisi 95 item. Summary menyatakan tidak ada baseline approval; formula caches memiliki freshness tidak diketahui dan 2 interpretasi sheet candidate-only. Metadata kini dikonfirmasi `Procurement Request` / `Bukti Pendukung`; tanggal/periode/workstream kosong. Overview menunjukkan 0 observasi biaya. Tidak ada item diterima. [HPS review](shot-f1-r6-needs-review-02.png). |
| `KEGIATAN SMART BUILDING.xlsx` | Sekitar 85 item jadwal dan tiga milestone baseline | Submission `d7b862ca`, batch `0d45c556`, document `e22025dc-97dc-4789-9127-3174bfeb7334`, job `f1efed89-6215-4093-9da4-f14bddba63f6`; terminal `needs_review`, attempt 3/3, completed `2026-11-09T14:56:29.424210Z`. Extraction run `7fadbdb9-5632-41df-9fa5-362b3e85c112`: 182 facts (101 actions, 38 risks, 29 milestones, 9 decisions, 5 issues). Metadata kini dikonfirmasi `Schedule` / `Baseline Disetujui` / `2026-09-18`; periode `2026-09-01` tetap saran, tidak dikonfirmasi. UI summary/source menyebut baseline disetujui dan memperlihatkan M1/M7, tetapi candidate-only warning menyatakan sheet Milestones hanya header; konflik ini dibiarkan belum diterima. Warning juga mencakup 5 sheet candidate-only, atribusi tanggal milestone, dan unit persentase yang tidak terbukti. Tidak ada fakta diterima. |
| W5 dan Pengajuan | Ada di oracle lama | Tidak diuji pada scope run ini sesuai pilihan user. |

`needs_review` is an allowed terminal status, not a required result for every document and not a content pass. All four selected files reached it. The overview lists 48 observations: W4 10 progress, KEGIATAN 19 progress + 10 schedule, MoM 9 schedule, HPS 0. MoM schedule coverage is processed; W4/KEGIATAN coverage remains unprocessed by source-validation warnings. No extracted fact was accepted. W4 `12.5%` is missing, HPS has no cost observations, and KEGIATAN has unresolved candidate-only mappings. Generation 4 was not published; the visible generation-2 snapshot remains stale, and the W4→W5 comparison has no explicit empty-state explanation.

## Pertanyaan utama

1. **Dokumen diterima?** Ya pada level ingress: empat file pilihan mencapai terminal `needs_review`, yang diizinkan PLAN §3 F1. Status ini bukan bukti semua dokumen harus berakhir `needs_review` dan bukan kelulusan isi.
2. **Ekstraksi per domain?** Parsial. UI menampilkan 48 observasi: Jadwal 19 dari 2 sumber, Progres 29 dari 2 sumber, Anggaran/Risiko 0. W4 tidak menghasilkan `12.5%`, MoM summary tidak tervalidasi, HPS menghasilkan 0 observasi biaya, dan coverage W4/KEGIATAN masih unprocessed. Fakta individual tidak diterima.
3. **Overview muncul?** Ya, sesudah semua upload: overview otomatis cutoff `2026-10-01`, version 2, 48 observasi/4 dokumen, 0 reviewer-excluded, tanpa Tinjauan Assurance. Namun input berubah sejak publikasi dan snapshot tetap stale; tidak ada snapshot generation 4.
4. **Asesmen otomatis diterima sebagai default?** Belum. UI menamai v2 sebagai asesmen otomatis dan tidak ada tinjauan manual, tetapi job generation 4 gagal menerbitkan snapshot; POST yang diizinkan menghasilkan `processed: 0` dan requeue.

## Failure ledger

Baris berikut menginventarisasi 21 catatan di `failures.json`: 16 entri legacy, `P4-01`, `F1-R6-01/02`, dan dua kegagalan current run `F3-01` / `F4-01`.
| ID | Status ledger | Hasil ringkas |
|---|---|---|
| F1-01 | STALE | Upload KEGIATAN lama gagal: `Could not save this evidence file. Try again.` |
| F1-02 | STALE | Upload W4 lama gagal dengan pesan save yang sama. |
| F1-03 | STALE | Upload MoM lama gagal dengan pesan save yang sama. |
| F1-04 | STALE | Upload Perhitungan lama gagal dengan pesan save yang sama. |
| F1-05 | STALE | Batch lama `4b67097c` menandai Pengajuan gagal. |
| F1-R2-01 | STALE | HTTP 500 pertama pada `upload/prepare`; asosiasi file setelah refresh tidak pasti. |
| F1-R2-02 | STALE | HTTP 500 kedua pada `upload/prepare`; asosiasi file setelah refresh tidak pasti. |
| F1-R2-03 | STALE | Status upload transient berbeda dari status batch tersimpan. |
| F1-R2-04 | STALE | Upload W5 lama tertahan `Mengunggah file...`; request/batch baru tidak terlihat. |
| F1-R3-01 | STALE | W5 batch `0b682fce`: `worker_failed`, `405 - "Method Not Allowed"`, 0 item. |
| F1-R3-02 | STALE | MoM batch `1f8fcca5`: `worker_failed`, `405 - "Method Not Allowed"`, 0 item. |
| F1-R3-03 | STALE | KEGIATAN batch `1f8fcca5`: `worker_failed`, `405 - "Method Not Allowed"`, 0 item. |
| F1-R4-01 | CURRENT | W5: `document_extraction_limit_exceeded`, 0 item. |
| F1-R4-02 | CURRENT | MoM retry lama: `worker_failed`, `socket hang up`, 0 item. |
| F1-R4-03 | CURRENT | KEGIATAN retry lama: `worker_failed`, `408 - ""`, 0 item. |
| F1-R5-01 | CURRENT | Pengajuan lama: `retry_limit_exceeded`, 0 item. |
| P4-01 | STALE | Port 3000 sebelumnya menjalankan `next dev`; kini diganti `next start`. [Screenshot](shot-p4-01.png). |
| F1-R6-01 | STALE | Job HPS awal gagal `worker_failed`, `socket hang up`; retry kemudian terminal `needs_review`. [Screenshot](shot-f1-r6-01.png). |
| F1-R6-02 | STALE | Status lease/worker DB sementara mismatch; retry auto-reclaimed dan terminal `needs_review` attempt 2/3 dengan 95 fakta. [HPS review](shot-f1-r6-needs-review-02.png). |
| F3-01 | CURRENT | Assessment generation 4 requeued after the snapshot foreign-key violation; no fresh snapshot. [Screenshot](shot-f3-post-requeue-01.png) |
| F4-01 | CURRENT | No W4→W5 chart or explicit empty-state explanation in overview. [Screenshot](shot-f4-overview-bottom-01.png) |

F1-R6-01/02 are historical HPS events whose terminal status was eventually reached. F3-01/F4-01 are current: the only published snapshot remains stale generation 2, the allowed POST returned `processed: 0`, and the overview has no W4→W5 chart explanation. Older F1-R4/F1-R5 and P4 records remain unchanged; no prior failure entry was deleted.

## Rekomendasi

- Investigate the `assurance_assessment_snapshots_superseded_by_fkey` publication failure before another assessment POST; then let the queued generation finish and verify a fresh snapshot in the UI.
- Keep unverified extracted facts unaccepted. Resolve the KEGIATAN candidate-only source conflict before baseline acceptance.
- W5 comparison remains out of this run’s scope; F5–F7 remain deferred. No application code or fixture was changed.