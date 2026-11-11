# Riset: Command Code GOAT sebagai pengganti OpenCode Go

Tanggal: 2026-11-09

## Kesimpulan

**Bisa secara teknis.** Command Code Provider API menyediakan OpenAI Chat Completions yang cocok dengan jalur `openai-compatible` di worker ini. GOAT memiliki akses API. Pergantian bukan config-only yang aman saat ini: `configuredModelProvider()` menambahkan `x-opencode-session` ke setiap provider `openai-compatible`, sementara kontrak Command Code tidak mendokumentasikan header itu. Gate header OpenCode hanya untuk OpenCode sebelum cutover; jangan menganggap Command Code pasti menerima atau mengabaikan header yang tidak didokumentasikan.

## Header dan protokol

- **Wajib:** `Authorization: Bearer <CMD_API_KEY>` dan `Content-Type: application/json` — keduanya ada di contoh resmi Command Code.
- **`x-opencode-session`:** diwajibkan OpenCode Go sebagai ID sesi stabil per percakapan ([OpenCode Go docs](https://opencode.ai/docs/console/go.md)). Bukan header yang disebut sebagai bagian dari kontrak Command Code. Dokumen Command Code tidak menyatakan bagaimana header tak dikenal diperlakukan; sebaiknya jangan kirim header ini ke Command Code.
- **`x-cmd-zdr: 1`:** opsional, untuk memaksa Zero Data Retention (ZDR), bukan header sesi/routing dan bukan syarat akses GOAT. Bila model tidak memiliki upstream ZDR, request gagal `422 cmd_zdr_no_providers`; ZDR juga dapat mengubah upstream dan biaya. Aktifkan hanya jika kebijakan privasi aplikasi mengharuskannya. [Provider API](https://commandcode.ai/docs/provider#zero-data-retention-zdr), [ZDR](https://commandcode.ai/docs/resources/zdr).
- Endpoint resmi: `https://api.commandcode.ai/provider/v1/chat/completions`; API memakai OpenAI Chat Completions schema ([Provider API](https://commandcode.ai/docs/provider#endpoints)). Implementasi worker saat ini sudah membentuk URL tersebut dari base URL dengan menambahkan `/chat/completions`, menggunakan Bearer auth, mengirim `stream: false`, `temperature: 0`, `response_format: { type: "json_object" }`, dan membaca `choices[0].message.content` (`worker/src/services/document-extraction.ts`, sekitar baris 2978–3008 dan 3026–3097).

## Model dan konfigurasi

Live catalog Command Code saat riset mencantumkan ID `z-ai/glm-5.3-flash`, dengan `supported_endpoints: ["/chat/completions"]` ([catalog API](https://api.commandcode.ai/provider/v1/models)). Jadi jangan menyalin ID OpenCode `glm-5.3-flash` apa adanya; gunakan ID katalog Command Code dan periksa ulang katalog saat deploy.

Konfigurasi target:

```env
XASS_LLM_PROVIDER=openai-compatible
XASS_CLOUD_LLM_BASE_URL=https://api.commandcode.ai/provider/v1
XASS_CLOUD_LLM_API_KEY=<API key Command Code dari Studio>
XASS_CLOUD_LLM_MODEL=z-ai/glm-5.3-flash
```

Contoh resmi mengirim API key sebagai Bearer token dan menyatakan API key dibuat di Studio. GOAT termasuk paket yang memiliki API access; penggunaan API ditagihkan ke kredit/batas GOAT. Paket Go saja yang tidak memiliki API access. [Provider API](https://commandcode.ai/docs/provider#quickstart), [GOAT plan](https://commandcode.ai/docs/plans/goat).

## Perubahan minimum dan risiko tersisa

1. Pertahankan adapter OpenAI-compatible; tidak perlu SDK atau format protokol baru.
2. Batasi `x-opencode-session` ke request OpenCode. Saat ini header itu berada di cabang generic `openai-compatible` (`worker/src/services/document-extraction.ts:2978–3007`), sehingga sekadar mengganti env masih membawa header OpenCode ke endpoint baru. Untuk Command Code tanpa ZDR, header yang dikirim cukup Bearer auth dan Content-Type.
3. Jalankan satu smoke request melalui worker setelah konfigurasi: dokumentasi menyatakan format Chat Completions, tetapi tidak secara khusus mengonfirmasi penerimaan `response_format: { type: "json_object" }` oleh model terpilih. Belum ada request terautentikasi ke Command Code dalam riset ini.
4. GOAT adalah paket berkuota kredit; periksa akses model, kuota, wilayah, dan penggunaan di akun. Model Claude, misalnya, hanya mendukung `/messages` dan tidak cocok dengan endpoint Chat Completions yang dipakai jalur ini.

## Sumber

- [Command Code Provider API](https://commandcode.ai/docs/provider)
- [Command Code GOAT plan](https://commandcode.ai/docs/plans/goat)
- [Command Code Zero Data Retention](https://commandcode.ai/docs/resources/zdr)
- [Command Code live model catalog](https://api.commandcode.ai/provider/v1/models)
- [OpenCode Go](https://opencode.ai/docs/console/go.md)
- Implementasi repo: `worker/src/services/document-extraction.ts`; konfigurasi env generik: `.env.example:46–49`; catatan kontrak OpenCode di `.scratch/llm-session-header/README.md`.
