# Task: implement three test modules for the XAssurance core testing package

You are working in the repo /Users/iweng/Documents/GitHub/DevXassurance. Read these first:
- `.scratch/testing-package/README.md` — the package spec and BINDING RULES
- `.scratch/testing-package/helpers.mjs` — the shared contract (defineTest, createSimulator, withMockProvider, memoryGroupStore, corpora)
- `.scratch/testing-package/tests/t1-cost.mjs` — the REFERENCE implementation (copy its structure and rigor)
- `.scratch/testing-package/runner.mjs` — how modules are executed

## Create exactly three files

### 1. `.scratch/testing-package/tests/t2-risk-mom.mjs` (id: `T2-risk-mom`)
Prove the risk + action chain on meeting-minutes evidence:
- Documents: `DOKUMEN ASLI/All Minutes of Meeting Smart Building.docx` AND the MoM fixture(s) under `demo-evidence-fixtures/smart-building-itb/` (find them with ctx.corpus.FIXTURE_CORPUS, filter .docx).
- Chain: ctx.parse → extractDocumentGroups with `createSimulator({ riskRules: [...], actionRules: [...] })`. The rules' `textCue` regexes must be discovered from the document's own parsed text at runtime (scan chunk texts for risk-like wording, e.g. /risiko|risk|hambatan|kendala|terlambat|delay/i for risks and /tindakan|action|pic|pic:|tugas|akan|akan dilakukan/i for actions) — pick actual lines and cite them (see how t1 scans for cues). The simulator's risk/action shapes are in helpers.mjs.
- Assert (ctx.add): (a) ≥1 validated risk snapshot published per MoM document with source_id resolving to a parsed reference; (b) ≥1 action published; (c) honesty: an observation citing a NON-existent source_id or fabricated wording is excluded (record the validator's refusal string as evidence).
- Field-ownership reminder: risk_snapshots and cost_observations belong to the DOMAIN task; facts/alerts/actions... actions belong to the ANALYSIS task output (read `GROUP_TASK_OWNED_BY` in worker/src/services/document-extraction.ts to confirm which task owns actions before wiring the simulator rules!).

### 2. `.scratch/testing-package/tests/t3-baseline.mjs` (id: `T3-baseline`)
Prove the baseline ROLE is extractable and preserved on worker level:
- Use `DOKUMEN ASLI/Perhitungan dari Spesifikasi Teknis ... .xlsx` (has HPS = approved-baseline cue) exactly like t1 does, with measure `approved_baseline`.
- Assert: (a) approved_baseline observations publish (reuse t1's approach — HPS column rule); (b) at least one published observation whose `measure` distinguishes it for reviewer baseline selection; (c) honesty: a value claiming measure `actual_to_date` with NO actual-role wording nearby is refused with `measure does not match its cited source` (second chain run with a deliberately wrong measure on a doc without actual cues — reuse Pengajuan).
- Also assert honestly in a `blocked` result with fixable:"env": full baseline ACCEPTANCE (cost_baselines table + comparison RAG) is an app/DB decision, out of offline scope — record it as an explicitly blocked step so the report shows the boundary.

### 3. `.scratch/testing-package/tests/t5-flow.mjs` (id: `T5-flow`)
Prove the automatic multi-document flow (worker level, no manual review step):
- One project store, three documents of DIFFERENT domains run through the full chain in sequence: the W4 weekly workbook from `demo-evidence-fixtures/smart-building-itb/sessions/2026-10-09_w4/` (progress/milestone — do NOT script progress; the deterministic pass derives it — just run the chain with an empty simulator and assert deterministic progress rows > 0 appear in the extraction), the MoM docx (risk/action via t2-style rules), and a cost workbook (t1-style HPS rule).
- Assert: (a) the merged observation set spans ≥3 domains (progress + risk/action + cost) from one project; (b) every published observation's source_id resolves to a reference of ITS OWN document (cross-document citation must be refused — prove by a negative: reuse one doc's source id in another doc's extraction and record the refusal); (c) the cache store reused nothing on first pass (all groups fresh) and document this.
- Read `tests/integration/phase6-document-parser.test.mjs` / `evidence-provenance.test.mjs` if you need exact extraction invocation shapes.

## Hard rules
1. Never loosen validators, worker code, prompts, or expected values to make tests pass. If something cannot pass honestly, record it as `blocked` with fixable and evidence.
2. Prompt references are flat `{ source_id, chunk_index, source_location, text }` — parse `text` ("Label: value | ..."); values may carry `[number format: ...]` / `[formula cache: ...]` annotations (helpers.mjs `numericValueOf` handles the numeric prefix).
3. cost_observations/risk_snapshots → domain task response; facts/alerts/actions → analysis task response (verify against GROUP_TASK_OWNED_BY).
4. No network, no .env reads, no database. No changes to worker/src or src/ — tests only.
5. Run `node .scratch/testing-package/runner.mjs --only=T2-risk-mom,T3-baseline,T5-flow` and iterate until all three are green (or honestly blocked with evidence). The two existing findings recorded as blocked (T1.2b, T4.2b) are expected — leave them.

## Deliverable
The three files, all green in the runner, plus a one-paragraph summary of what each proves and any honest findings you recorded.
