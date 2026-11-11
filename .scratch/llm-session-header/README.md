# Tiket: session header untuk provider openai-compatible

Type: bug (operational P1)
Status: resolved
Dibuat: 2026-11-08

## Masalah (terverifikasi live)

Gateway `opencode.ai/inference/go/openai/v1` (model `XASS_CLOUD_LLM_MODEL=glm-5.3-flash`) kini menolak request tanpa header `x-opencode-session`:

```json
{"error":{"type":"MissingSessionID","message":"Request is missing x-opencode-session and cannot be routed efficiently."}}
```

17/17 request worker-shaped (kode provider sendiri, bukan test harness) mendapat 400. Dampak: jalur live LLM aplikasi (proses dokumen → ekstraksi model) broken terhadap gateway ini — menghambat Final userflow test hari ini. Bukti lengkap: `.scratch/testing-package/report/final-report.md` + ledger `.scratch/testing-package/live/live-run/`.

## Perubahan

`configuredModelProvider()` (document-extraction.ts): pada cabang `openai-compatible` SAJA, tambahkan header `x-opencode-session: <uuid>` — satu UUID per panggilan provider (sekali per ekstraksi dokumen, jadi semua request satu dokumen berbagi sesi routing). Branch `groq`/`gemini`/`ollama*` tidak disentuh.

## Acceptance criteria

- [ ] Header terkirim pada cabang openai-compatible (tes integrasi: fetch mock menangkap header; terbukti merah saat rule dimatikan)
- [ ] Suite penuh hijau + `tsc --noEmit`
- [ ] Smoke live 1 request via jalur worker → 200 (bukti di ledger, tanpa print key)
- [ ] Tidak ada perubahan payload/semantik lain

## Di luar lingkup

Rotasi multi-key Gemini (milik paket testing live, level wrapper); 500 transien gateway (ditangani semantik retry + checkpoint yang sudah ada).
