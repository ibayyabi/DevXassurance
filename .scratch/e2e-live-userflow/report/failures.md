# Kegagalan E2E

- **Attempt 1 — STALE.** The user reports the infrastructure issue was fixed before retest. These four original errors and screenshots are retained as historical evidence; they do not describe the current run.

| ID | Dokumen | Hasil | Bukti |
|---|---|---|---|
| F1-01 | `KEGIATAN SMART BUILDING.xlsx` | `Unggahan gagal` — `Could not save this evidence file. Try again.` | [Screenshot](shot-f1-01.png) |
| F1-02 | W4 `01_Alarm_Kebencanaan_Subcontractor_Weekly.xlsx` | `Unggahan gagal` — `Could not save this evidence file. Try again.` | [Screenshot](shot-f1-02.png) |
| F1-03 | `MoM_2026-10-09_Diskusi_Teknis.docx` | `Unggahan gagal` — `Could not save this evidence file. Try again.` | [Screenshot](shot-f1-03.png) |
| F1-04 | `Perhitungan dari Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx` | `Unggahan gagal` — `Could not save this evidence file. Try again.` | [Screenshot](shot-f1-04.png) |

Attempt 1 hypothesis was `infra` (root cause unverified at that time). Marked **STALE** by user instruction after the infra correction; keep the original records for audit.

## Attempt 1 — late observation (STALE)

- After the server restart, original batch `4b67097c` later showed `Pengajuan Pembelian Hardware 2 Oktober 2026_bahasan meeting 16oct.xlsx — failed`. This is stale attempt-1 state, not a new retry. [Screenshot](shot-f1-05-stale.png)

## Attempt 2 — F1 rerun (STALE after user-reported DB-lock and production-mode fixes)

| ID | Event | Exact observation | Evidence |
|---|---|---|---|
| F1-R2-01 | First HTTP 500 during five-file batch `390f9347` | `upload/prepare` returned HTTP 500; transient UI marked `KEGIATAN SMART BUILDING.xlsx` as `Unggahan gagal` with `Could not save this evidence file. Try again.` | [Screenshot](shot-f1-rerun-01.png) |
| F1-R2-02 | Second HTTP 500 during batch `390f9347` | `upload/prepare` returned HTTP 500; transient UI marked `MoM_2026-10-09_Diskusi_Teknis.docx` with the same exact error. File association is uncertain after refresh. | [Screenshot](shot-f1-rerun-03.png) |
| F1-R2-03 | Transient/persisted status mismatch | Before refresh, KEGIATAN and MoM appeared failed; persisted batch `390f9347` instead listed W4 Weekly and Perhitungan as `failed`. | [Transient](shot-f1-rerun-current.png) · [Persisted](shot-f1-rerun-persisted.png) |
| F1-R2-04 | Separate W5 upload stalled | After submit, the button remained `Mengunggah file...` for >21 s; no matching upload request or new batch appeared. No retry was issued. | [Screenshot](shot-f1-w5-stalled.png) |

Two HTTP 500 responses occurred in attempt 2. This incomplete run is retained as **STALE** after the user-reported migration `202611080001` and production-mode deployment; do not treat it as the current result. Attempt 3 follows.

## Attempt 3 — production rerun (pre-fix; later superseded)

- Submitted the five initial files through the UI; all five `upload/prepare` and all five `upload` requests returned HTTP 200. Submitted W5 separately; its `prepare` and `upload` requests also returned HTTP 200. The upload UI initially showed all six as `Dalam antrean`. [Initial five](shot-f1-r3-01-ingress-first-five.png) · [W5](shot-f1-r3-02-ingress-w5.png) · [Processing start](shot-f1-r3-03-processing-start.png)
- New batch `0b682fce` (W5) and batch `1f8fcca5` (MoM W4, KEGIATAN) each reached `failed`. Each showed `Status job: failed. Percobaan 1 dari 3.`, `Kode: worker_failed`, and the exact processing error `405 - "Method Not Allowed"`; no extracted items were stored.

| ID | Dokumen / batch | Exact result | Evidence |
|---|---|---|---|
| F1-R3-01 | W5 Weekly · `0b682fce` | `Gagal`; `worker_failed`; `405 - "Method Not Allowed"`; 0 items | [Screenshot](shot-f1-r3-04-w5-worker-failed.png) |
| F1-R3-02 | MoM W4 · `1f8fcca5` | `Gagal`; `worker_failed`; `405 - "Method Not Allowed"`; 0 items | [Screenshot](shot-f1-r3-05-mom-worker-failed.png) |
| F1-R3-03 | KEGIATAN baseline · `1f8fcca5` | `Gagal`; `worker_failed`; `405 - "Method Not Allowed"`; 0 items | [Screenshot](shot-f1-r3-06-kegiatan-worker-failed.png) |

- The same worker failure occurred three times; the stop condition was reached at that time, and no retry occurred within Attempt 3. The user later reported a worker fix; post-fix verification is recorded in Attempt 4 below. No HTTP 500 occurred, so no `debugCode` was available. [Failure list](shot-f1-r3-07-failure-list.png)
- The other planned files still point to older history: W4 appears in batches `63bae2ed` (`uploaded`) and `390f9347` (`failed`); Perhitungan in `390f9347` (`failed`); Pengajuan in `4b67097c` (`failed`). No distinct Attempt 3 batch for these three was visible, so their current processing result is unverified. The historical failure rows remain stale as recorded above.
- F1 is **FAIL / incomplete**. F2–F7 remain **BLOCKED**. No review, assessment, overview, baseline acceptance, draft report, or manual review was run.

## Attempt 4 — retries after the reported worker fix

- Retried W5 (`75ff53f1`, batch `0b682fce`), MoM W4 (`8fb92936`, batch `1f8fcca5`), and KEGIATAN (`8fb92936`, batch `1f8fcca5`) once each through the document UI.
- W5 ended `Gagal`, attempt 1 of 3, code `document_extraction_limit_exceeded`, with 0 extracted items. Exact UI text: `The document exceeds the 32-group extraction limit (about 320,000 source characters). The original file is retained; split it into smaller evidence files and retry.` [Screenshot](shot-f1-r4-01-w5-limit.png)
- MoM W4 and KEGIATAN first showed `queued`; later in-page detail reads showed both `Gagal`, attempt 1/3, with 0 extracted items. MoM: code `worker_failed`, exact error `socket hang up`. KEGIATAN: code `worker_failed`, exact error `408 - ""`. [MoM screenshot](shot-f1-r4-04-mom-worker-failed.png) · [KEGIATAN screenshot](shot-f1-r4-05-kegiatan-worker-failed.png)
- **System action — n8n status:** the executions UI filter for `X-Assurance - Supabase Document Processing` returned `No executions`; the general list showed polling execution `7675` still running for 8m52 and automatic-assessment errors. No execution was stopped or changed. The queue cause is unverified. [Screenshot](shot-f1-r4-03-n8n-no-processing.png)
- The three Attempt 3 `405 - "Method Not Allowed"` entries are now historical/stale after the user-reported fix; this post-fix run did not repeat that error. No upload HTTP 500 occurred, so no `debugCode` was available.
- F1 remains **FAIL / incomplete**: W5, MoM W4, and KEGIATAN ended in failure; Pengajuan’s new retry is still processing with an active lease and 0 items at last read; Perhitungan retains its prior failure. F2–F7 remain **BLOCKED**; no downstream action was run.

## Attempt 5 — Pengajuan terminal outcome

- Pengajuan submission `751e616b`, batch `4b67097c`: UI now shows `failed`, attempt 3/3, code `retry_limit_exceeded`, 0 extracted items; exact message `Document analysis failed after the maximum number of attempts.`
- n8n polling execution `7792` separately failed at `Build Publish Payload` with `The document worker returned an invalid fact citation.` The link to Pengajuan is unconfirmed.
- No screenshot was saved for this UI observation. Browse is now paired-offline, so this record has a screenshot gap; do not treat it as complete evidence.

## Attempt 8 — P4 runtime mode failure

- **P4-01 — STALE (resolved).** At discovery, `curl -I http://127.0.0.1:3000` returned HTTP 200, but PID `4832` owned port 3000 and its parent PID `4831` ran `node .../next dev` (ancestor PID `4801`: `npm run dev`). [Screenshot](shot-p4-01.png)
- The mismatch was discovered after three selected uploads had started on this listener: W4 and MoM reached `needs_review`; HPS was processing at attempt 1/3. No next upload, review approval, metadata save, or assessment followed.
- The user later authorized replacing `next dev` with `npm start`; the development service was stopped and the production listener verified. Historical P4 evidence remains above; the runtime mismatch no longer applies.

## Attempt 8 — HPS failure during authorized server replacement

- **F1-R6-01 — STALE; recovered by the retry.** HPS submission `6c43c356`, batch `cfe0615a`, original job `4ba30cc1-de76-4687-b86c-02f4f46d66c2`: `failed`, attempt 2/3, `worker_failed`, exact error `socket hang up`, 0 extracted items. The later retry reached `needs_review` on attempt 2/3; original failure remains historical and its root cause unverified. [Screenshot](shot-f1-r6-01.png)
- The failure timestamp is `2026-11-09T11:25:49.438202Z`, during the authorized switch from the existing `next dev` service to production `next start`. **Inference:** the worker connection was interrupted by stopping the dev server; the exact worker/execution mapping remains unconfirmed.
- UI retry created new job `8456c98b-d5ba-48cd-b486-c1126401c6f8`; it showed `processing`, attempt 1/3, no error, 0 items, with lease through `12:24:33 UTC` at the 11:54 DB read. Port 3000 had been verified as `npm start → next start` after replacement. The later DB/service mismatch is recorded as F1-R6-02. No mass retry or next-file upload was run. [Retry UI](shot-f1-r6-retry-processing-01.png)
- **F1-R6-02 — STALE; interim in-progress mismatch resolved.** After the first lease expired, the same retry job advanced to attempt 2 without agent action and completed `needs_review` at `2026-11-09T12:48:40.144932Z`, attempt 2/3, no error code. DB observed at 13:41:16 UTC: document `needs_review`, extraction run `9cec4f87-33ed-447a-b49d-68f7709fce06`, 95 facts; UI shows 95 items and a summary. Review warnings include candidate-only sheet interpretations, invalid citations, and numeric mismatches. The `processing_error` field is 1,000 characters and ends at `Source chunks 3-3: alerts[0`; no item was accepted. Earlier service exit `143`/HTTP 200 and worker-log/DB mismatch remain in `exec-log.md`; the cause is unverified. [HPS review](shot-f1-r6-needs-review-02.png)
## Current run — F3/F4 after all selected uploads

| ID | Phase | Exact observation | Evidence |
|---|---|---|---|
| F3-01 | F3 automatic assessment | The sole available queued job was generation 4 for cutoff `2026-10-01`. The authorized `limit=1` POST returned HTTP 200 with `ok=true`, `processed=0`, `failed=0`, and outcome `requeued` / `retry_scheduled`. DB at `16:09:24 UTC`: attempt 4, still queued, exact error `insert or update on table "assurance_assessment_snapshots" violates foreign key constraint "assurance_assessment_snapshots_superseded_by_fkey"`; generation 2 remains the only published snapshot and is stale. | [Stale assessment](shot-f3-post-requeue-01.png) |
| F4-01 | F4 overview | After all four files, the dashboard showed stale version 2 and 48 published observations, but no W4→W5 chart or explicit empty-state explanation. The page contains no W4/W5, expected values, or comparison/chart text; W5 was excluded and W4 `12.5%` was not extracted. | [Overview](shot-f4-overview-bottom-01.png) |

- F3’s `ok: true` does not pass: `processed: 0` and the generation-4 job was requeued after the snapshot foreign-key error. No further POST was made.
- `needs_review` is an allowed terminal status, not a failure by itself. No extracted fact was accepted; no manual Assurance Review was created.

## Current original-document run — 2026-11-09

| ID | Phase | Exact observation | Evidence |
|---|---|---|---|
| S1-ORIG-01 | S1 · KEGIATAN baseline | At 17:59:08 UTC the job ended `failed`, attempt 3/3, `retry_limit_exceeded`, with zero observations. Groups 1–2 failed milestone-date citation attribution; groups 3–5 recorded repeated provider request-failed/timeout errors. No later file or manual retry was run. | [Terminal status](shot-original-s1-keegiatan-failed-01.png) |

- UI and DB confirm the terminal failure. Root cause is unconfirmed; the earlier `needs_review` rule does not apply. The Overview's empty state is explicit. No facts were manually accepted.
## Attempt 2 — original-document rerun — 2026-11-10

| ID | Event | Exact observation | Evidence |
|---|---|---|---|
| S1-ORIG-R2-01 | S1 · KEGIATAN baseline | `needs_review` terminal at `2026-11-10T04:44:00.863276Z` (`1h01m52.138s` after submission), attempt 2/3; 31 groups (5 complete, 26 failed), 112 group attempts, 93 observations. Exceeded the previously recorded 45-minute target; not a permanent job failure. | [Execution log](exec-log.md) |
| S2-ORIG-R2-01 | S2 · W5 weekly progress | The source W5 values are present, but none of the three documents has a `progress` observation with `measure_kind=actual` or `planned`; the groups covering source chunk 22 failed after two attempts with numeric/source mismatch and `result IS NULL`. No manual acceptance. | [Execution log](exec-log.md) |
| S4-ORIG-R2-01 | S4 · Overview | W5 generation 4 is partial; the UI shows explicit coverage gaps but no project-health verdict or three-subsystem W5 comparison. Expanded details expose raw English validator traces. | [Overview screenshot](shot-original-r2-overview.png) |
- For S1, group retries were automatic and match known B4 behavior; warning groups remained `failed` with `result IS NULL`. No manual retry or validator change. B4 is a confirmed contributor, not proven to be the sole cause of the elapsed time.

