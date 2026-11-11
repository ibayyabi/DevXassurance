# Free/local LLM replacement research

**Retrieved:** 2026-11-03  
**Scope:** primary model cards, first-party Ollama pages/docs, and first-party provider API/pricing docs. This is a capability and integration assessment, not a quality benchmark; no unrun model is claimed to match GPT OSS 120B.

## 1. System fit and non-negotiables

X-Assurance sends Indonesian/English project evidence to both the Next.js actions and the worker. The worker bounds one document at **32 groups / 96 parser chunks / ~320,000 source characters** and requires source-grounded citations, strict object-shaped JSON, and visible failure for malformed or unsupported output. Extraction calls use **temperature 0**. Local Ollama keeps evidence on the machine; hosted APIs receive prompts and source text.

The existing integration already has provider branches for `ollama`, `ollama_cloud`, `openai-compatible`, `gemini`, and `groq`. Local calls use Ollama `/api/chat`; Gemini uses `generateContent` with `responseMimeType: application/json`; OpenAI-compatible branches use `response_format: { type: "json_object" }` (see [`src/lib/ai/ollama.ts`](../../src/lib/ai/ollama.ts) and [`worker/src/services/document-extraction.ts`](../../worker/src/services/document-extraction.ts)).

**Important implementation caveat:** the worker's local Ollama request currently does **not** send Ollama's `format` field; it only includes `format: "json"` for `ollama_cloud`. Therefore local model rows below mean “compatible with the existing chat protocol and prompt,” not guaranteed schema enforcement in the worker. Ollama's own docs show local structured JSON/schema via `format`, but also explicitly say Ollama Cloud currently does not support structured outputs. The application must retain its existing strict validation and smoke test; an eventual source patch should add local `format` if hard schema enforcement is required. This note does not modify application source.

## 2. Candidate table

| Candidate (exact ID/runtime) | Local/hosted; official size or limits | Context | JSON/API compatibility | License / free caveat | Fit verdict |
|---|---|---|---|---|---|
| **Mistral Small 3.1** — `mistral-small3.1:24b` in Ollama | Local, free model weights. Official Ollama artifact is **15 GB**, 24B Q4_K_M; `ollama run mistral-small3.1:24b`. [Ollama page](https://ollama.com/library/mistral-small3.1:24b) | Model card: **128K** context. Ollama's shipped model params show `num_ctx: 4096`, so set the Ollama server context explicitly for this workload. [Mistral model card](https://huggingface.co/mistralai/Mistral-Small-3.1-24B-Instruct-2503), [Ollama context settings](https://docs.ollama.com/context-length) | Mistral's official card lists **native function calling and JSON outputting**; Ollama `/api/chat` is the existing local protocol. Ollama supports JSON/schema through `format` (but worker currently omits it locally). [Mistral card](https://huggingface.co/mistralai/Mistral-Small-3.1-24B-Instruct-2503), [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs) | **Apache 2.0**. Free to run locally; hardware/latency are the cost. [Mistral card](https://huggingface.co/mistralai/Mistral-Small-3.1-24B-Instruct-2503) | **Best conservative local primary.** Explicit Indonesian support, long context, JSON capability, no reasoning-block requirement, and a smaller official Ollama artifact than 32B alternatives. Must validate extraction at temp 0 and raise context above Ollama's 4K shipped default. |
| **Qwen3 32B** — `qwen3:32b` in Ollama | Local, free/open weights. Official Ollama artifact is **20 GB**, 32.8B Q4_K_M; [Ollama page](https://ollama.com/library/qwen3:32b) | **32,768 native; 131,072 with YaRN**. [Official Qwen card](https://huggingface.co/Qwen/Qwen3-32B) | Ollama local chat and `format` JSON/schema are compatible. Qwen3 has a hard non-thinking switch in its model card, but the existing worker does not send an API `think:false` option; default reasoning can emit `<think>…</think>`. Use a no-thinking prompt only if the smoke test proves it stable, or add an explicit source-level control later. [Qwen card](https://huggingface.co/Qwen/Qwen3-32B), [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs) | **Apache 2.0**; free local weights. [Qwen card](https://huggingface.co/Qwen/Qwen3-32B) | **Strong local fallback**, especially for multilingual evidence and instruction following, but less conservative for this temp-0/JSON path because the card recommends non-greedy sampling for thinking mode and the worker cannot currently disable thinking through env alone. |
| **Gemma 3 27B** — `gemma3:27b` in Ollama | Local, free/open weights. Official Ollama artifact is **17 GB** plus **858 MB** projector; [Ollama page](https://ollama.com/library/gemma3:27b) | **128K** for 27B. [Google Gemma 3 model card](https://ai.google.dev/gemma/docs/core/model_card_3) | Ollama local `/api/chat` and generic `format` JSON/schema are compatible; strict enforcement still needs the worker's missing local `format` field fixed. [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs) | Open weights, but **Gemma Terms of Use**, not Apache/MIT; review Google's usage/prohibited-use terms before redistribution or commercial deployment. [Gemma terms](https://ai.google.dev/gemma/terms), [Gemma card](https://ai.google.dev/gemma/docs/core/model_card_3) | **Good local fallback** when 128K context or multimodal input matters. Terms are less permissive than Apache/MIT, and the worker has the same local JSON-enforcement caveat. |
| **DeepSeek-R1 Distill Qwen 32B** — Ollama alias `deepseek-r1:32b` | Local, free/open weights. Official Ollama artifact is **20 GB**, 32.8B Q4_K_M; [Ollama page](https://ollama.com/library/deepseek-r1:32b) | Distilled 32B runtime is intended for **32,768** max sequence length in the official serving example. [DeepSeek model card](https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-32B) | Ollama chat works, but DeepSeek's official recommendations target temperature **0.5–0.7**, avoid a system prompt, and reasoning output uses `<think>` blocks. That conflicts with this repository's temp-0 system prompt and strict JSON extraction; generic Ollama JSON formatting is not enough to remove that behavioral risk. [DeepSeek card](https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-32B), [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs) | **MIT** weights/code (with the card's note about Qwen/Llama base licenses). Free locally. [DeepSeek card](https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-32B) | **Not recommended for the first cut.** Useful reasoning model, but its own operating guidance conflicts with deterministic extraction and can contaminate JSON with reasoning text. |
| **Gemini 3.8 Flash** — `gemini-3.8-flash` via existing Gemini branch | Hosted Google AI Studio/API; free tier provides free input/output tokens but limited model access and project-specific quotas. Google says free-tier content is used to improve products; paid tier says it is not. [Pricing](https://ai.google.dev/gemini-api/docs/pricing), [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) | **1,048,576 input / 65,536 output tokens**. [Model page](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash) | Model page lists **structured outputs supported**; the repository's existing Gemini request already sends `responseMimeType: "application/json"` and parses `candidates[0].content.parts[0].text`. [Model page](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash), [structured output API](https://ai.google.dev/gemini-api/docs/structured-output) | Free hosted API is not privacy-preserving: source text leaves the machine and free-tier content may be used to improve Google products. RPM/TPM/RPD are per-project and vary by model/account; Google does not promise a universal fixed quota. [Pricing](https://ai.google.dev/gemini-api/docs/pricing), [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) | **Best hosted fallback** and the least source change for strict JSON. Use only approved/non-sensitive development evidence unless policy permits hosted processing. |
| **OpenRouter Free Router** — `openrouter/free` via OpenAI-compatible API | Hosted, free-only routing. The `:free` variant and `openrouter/free` router expose free models, but the selected upstream model and availability can change. [Free variant](https://openrouter.ai/docs/guides/routing/model-variants/free) | Router/model-dependent; inspect the Models API before pinning a model. | OpenAI-compatible chat endpoint; this repository's generic branch sends `response_format: { type: "json_object" }`, but upstream support varies. | Free-model limits are **20 RPM** and **50 RPD** for accounts with fewer than 10 purchased credits; paid fallbacks can incur charges. [Limits](https://openrouter.ai/docs/api_reference/limits) | **Experimental cloud fallback only.** Useful for testing, not a stable production provider for this evidence pipeline. |

### Why Ollama Cloud is not the recommendation

The repository currently documents `gpt-oss:20b` through Ollama Cloud, but Ollama's first-party structured-output page says **“Ollama's cloud currently does not support structured outputs.”** Since this workload treats malformed JSON/citations as a visible extraction failure, swapping only `OLLAMA_CLOUD_MODEL` does not make cloud structured extraction dependable. [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)

## 3. Ranked shortlist

1. **Gemini 3.8 Flash hosted (`gemini-3.8-flash`) — recommended cloud primary.** The existing Gemini path already requests JSON, the model supports structured outputs, and it has a 1M-token input limit. Free input/output is available, but quotas are project-specific and free-tier content may be used to improve Google products. Do not send sensitive evidence until that policy is accepted.
2. **OpenRouter Free Router (`openrouter/free`) — experimental cloud fallback.** It is compatible with the existing generic OpenAI-compatible path, but upstream model selection, JSON support, availability, and free quotas are variable. Never configure paid fallbacks if zero cost is mandatory.
3. **Mistral Small 3.1 24B local (`mistral-small3.1:24b`) — privacy fallback, not current deployment primary.** It is Apache-licensed, explicitly supports Indonesian and JSON output, and fits in a 15 GB Q4 Ollama artifact. The worker still needs a smoke test because local `format` is not currently sent.
4. **Qwen3 32B local (`qwen3:32b`) — secondary privacy fallback.** It supports multilingual evidence, but default reasoning may emit `<think>` blocks and must be tested with the exact prompt and tag.
5. **DeepSeek-R1 Distill Qwen 32B — evaluation-only candidate** until a dedicated reasoning-output handling path exists. Gemma 3 27B remains an alternate local option, but its terms require separate review.


No ranking above claims benchmark superiority; it reflects fit to this repository's integration constraints.

## 4. Exact environment changes

### Local privacy fallback (Mistral)

In the Next.js environment (and the worker process environment if they are launched separately):

```env
XASS_LLM_PROVIDER=ollama
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=mistral-small3.1:24b
XASS_LLM_TIMEOUT_MS=120000
```

Prepare Ollama and set context before starting/restarting the Ollama service:

```bash
ollama pull mistral-small3.1:24b
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
```

On macOS when Ollama runs as the app, set `OLLAMA_CONTEXT_LENGTH=32768` in the Ollama launch environment and restart it; verify the effective context with `ollama ps`. Ollama documents VRAM-dependent defaults and warns that larger context consumes more memory. [Context settings](https://docs.ollama.com/context-length)

### Local fallback (Qwen3)

```env
XASS_LLM_PROVIDER=ollama
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=qwen3:32b
XASS_LLM_TIMEOUT_MS=120000
```

```bash
ollama pull qwen3:32b
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
```

Do not set `XASS_LLM_PROVIDER=ollama_cloud` for this strict-JSON fallback. `OLLAMA_CLOUD_MODEL` alone changes the model but does not resolve the documented cloud structured-output limitation.

### Recommended cloud path (Gemini)

```env
XASS_LLM_PROVIDER=gemini
GEMINI_API_KEY=<server-only Google AI Studio key>
GEMINI_MODEL=gemini-3.8-flash
XASS_LLM_TIMEOUT_MS=120000
```

Keep the key in server/worker environment only, never `NEXT_PUBLIC_*`, workflow JSON, logs, or browser code. Hosted requests include prompt and source text.
### Experimental free cloud path (OpenRouter)

```env
XASS_LLM_PROVIDER=openai-compatible
XASS_CLOUD_LLM_BASE_URL=https://openrouter.ai/api/v1
XASS_CLOUD_LLM_API_KEY=<server-only-openrouter-key>
XASS_CLOUD_LLM_MODEL=openrouter/free
XASS_LLM_TIMEOUT_MS=120000
```

Use only if 20 RPM / 50 RPD is acceptable and every fallback model remains free. Pin a concrete `:free` model after checking the Models API if output behavior must be reproducible.


## 5. Risks and minimal validation plan

### Risks

- **Schema enforcement:** local worker requests currently rely on the prompt, because `format` is omitted for `ollama`; strict parsing/citation checks remain mandatory. The root Next.js Ollama action does send `format: "json"`, so the two paths are not equivalent.
- **Context actually allocated:** model-card context is not the same as Ollama's active context. Ollama ships model defaults at 4K in the inspected Mistral tag and documents VRAM-dependent defaults; set and verify 32K rather than assuming 128K.
- **Hardware/latency:** 15–20 GB artifacts are download sizes, not a guarantee of available RAM/VRAM or throughput. Keep `XASS_LLM_TIMEOUT_MS` and measure on the target machine.
- **Language and citation fidelity:** official multilingual claims do not prove Indonesian project-evidence accuracy. Validate exact source excerpts, source IDs, dates, cost values, and “insufficient evidence” behavior.
- **Hosted privacy/quota:** Gemini free tier is hosted, may use content to improve products, and has project/account-specific RPM/TPM/RPD. A 429 must remain a retryable visible provider failure as the worker already handles.
- **License/terms:** Apache/MIT are not the same as Gemma Terms; record the chosen model and retain its license/terms with deployment records.
- **Qwen/DeepSeek reasoning output:** `<think>` content and their recommended nonzero sampling settings are potential conflicts with JSON-only temperature-0 extraction.

### Minimal existing-path validation (do not add a new harness)

1. Set the Gemini environment block first and run the existing live provider smoke path with approved synthetic evidence only: `npm run test:e2e:live`. Do not use production evidence in a hosted run.
2. Confirm strict extraction succeeds, then inspect that every emitted fact, summary, and cost observation cites an exact source ID/excerpt and malformed output remains a visible failure.
3. Repeat with a bilingual Indonesian/English fixture, a long bounded source group near the normal limit, an empty/insufficient-evidence case, and a cost/date/citation case. Compare parsed fields to the fixture; do not infer quality from latency alone.
4. Record the active AI Studio RPM/TPM/RPD limits because Google says they vary by project/model; safely exercise a quota/429 path if the provider account permits it.
5. If OpenRouter is evaluated, pin a concrete `:free` model, verify it supports JSON object output, and confirm the account cannot fall back to a paid model.
6. Keep local Mistral/Qwen as a privacy fallback. If either fails JSON strictness despite the prompt, stop rollout rather than weakening validation; the smallest follow-up source fix is to include Ollama's documented `format: "json"` (or schema) in the worker's local request.

## Sources used

- [Mistral Small 3.1 official model card](https://huggingface.co/mistralai/Mistral-Small-3.1-24B-Instruct-2503)
- [Qwen3-32B official model card](https://huggingface.co/Qwen/Qwen3-32B)
- [DeepSeek-R1 Distill Qwen 32B official model card](https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-32B)
- [Gemma 3 official model card](https://ai.google.dev/gemma/docs/core/model_card_3)
- [Gemma Terms of Use](https://ai.google.dev/gemma/terms)
- [Ollama Mistral Small 3.1 page](https://ollama.com/library/mistral-small3.1:24b)
- [Ollama Qwen3 32B page](https://ollama.com/library/qwen3:32b)
- [Ollama Gemma 3 27B page](https://ollama.com/library/gemma3:27b)
- [Ollama DeepSeek-R1 32B page](https://ollama.com/library/deepseek-r1:32b)
- [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)
- [Ollama context length](https://docs.ollama.com/context-length)
- [Gemini 3.8 Flash model page](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash)
- [Gemini structured outputs](https://ai.google.dev/gemini-api/docs/structured-output)
- [Gemini pricing/free tier](https://ai.google.dev/gemini-api/docs/pricing)
- [Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)
- [OpenRouter free variant](https://openrouter.ai/docs/guides/routing/model-variants/free)
- [OpenRouter limits](https://openrouter.ai/docs/api_reference/limits)
