# Temporary Development Shortcuts (Local Testing Only)

Daftar ini mencatat shortcut sementara yang ditambahkan khusus untuk mempercepat testing lokal Smart Building ITB agar **tidak lupa ditinjau/dinonaktifkan sebelum deployment produksi (Supabase)**:

## 1. Auto-Confirm Role & Tanggal Cut-Off Otomatis (Opsi B)
- **Lokasi**: `devAutoConfirmDocumentMetadata` di [`src/app/api/workers/parse-document/route.ts`](../src/app/api/workers/parse-document/route.ts)
- **Aktifkan hanya jika**: `XASS_DEV_AUTO_CONFIRM_METADATA=1`
- **Perilaku sementara**:
  - Jika reviewer belum mengonfirmasi `confirmed_evidence_role` / `confirmed_reporting_period`, worker mengisi keduanya otomatis setelah ekstraksi (`reportingCutoffs` pada `PM Summary`, klasifikasi/pola nama file untuk `baseline`/`current`/`supporting`, dan anchor `YYYY-01-01` agar seluruh dokumen `baseline` tetap aktif bersama).
  - Kolom yang sudah dikonfirmasi manual tidak pernah ditimpa.
- **Tindakan sebelum produksi**:
  - Pastikan `XASS_DEV_AUTO_CONFIRM_METADATA` **tidak disetel** (atau bernilai selain `1`) di environment produksi / Supabase.
  - Ganti ke konfirmasi eksplisit oleh reviewer (atau opsi set peran + cut-off sekali per batch upload di UI bulk/ZIP).

## 2. Ambang Default RAG Sistem (kontrak, bukan approval)
- **Lokasi**: `src/features/assurance/lib/progress-rag-defaults.ts` (satu sumber ambang) dan [`src/features/dashboard/components/automatic-progress-comparison.tsx`](../src/features/dashboard/components/automatic-progress-comparison.tsx) (label pratinjau Ringkasan).
- **Perilaku**: Backend, snapshot yang dibaca Laporan, dan pratinjau Ringkasan memakai kontrak PMO yang sama: varians ≥ −5 pp hijau, −10 pp ≤ varians < −5 pp kuning, varians < −10 pp merah.
- **Bukan approval**: Default hanya berlaku saat tidak ada aturan aktif proyek. `progress_rag_rule` pada snapshot tetap `null` dan tidak ada field `approved_by`/`approved_at` yang diisi; UI memberi label `Ambang default PMO`. Aturan proyek yang disetujui selalu menang.
- **Bukti hilang**: Pasangan planned/actual yang tidak terbukti, periode tidak cocok, atau nilai hilang tetap `Belum dinilai` dengan alasan celah — bukan hijau dan bukan 0%.
- **Tindakan untuk tata kelola penuh PMO**: Panel persetujuan rule RAG di halaman **Jaminan Mutu** ([`progress-rag-rule-panel.tsx`](../src/features/assurance/components/progress-rag-rule-panel.tsx)) tetap aktif; begitu aturan disetujui, ambang proyek menggantikan default.

## 3. Pengolahan Antrean 100% Lokal Tanpa n8n
- **Lokasi**: [`tools/run-local-pipeline.mjs`](../tools/run-local-pipeline.mjs)
- **Perilaku**: Mengklaim job antrean `parse_document` dari PostgreSQL/PostgREST lokal, memanggil `/api/workers/parse-document`, memublikasikan via `complete_document_job`, lalu memanggil `/api/internal/assurance/assessment` tanpa membutuhkan workflow n8n terpisah.
- **Tindakan sebelum produksi**: Produksi menggunakan workflow n8n / scheduler terkelola dengan secret produksi di Supabase.

## 4. Shortcut Iterasi Cepat Ekstraksi Grup (`MAX_GROUP_ATTEMPTS=1` & `REUSE_PARTIAL_CACHE=1`)
- **Lokasi**: [`worker/src/services/document-extraction.ts`](../worker/src/services/document-extraction.ts)
- **Aktifkan hanya jika**: `XASS_EXTRACTION_MAX_GROUP_ATTEMPTS=1` dan/atau `XASS_EXTRACTION_REUSE_PARTIAL_CACHE=1`
- **Perilaku sementara**:
  - `XASS_EXTRACTION_MAX_GROUP_ATTEMPTS=1` membatasi koreksi ulang per grup agar warning non-fatal pada `facts` tidak menggandakan jumlah panggilan LLM.
  - `XASS_EXTRACTION_REUSE_PARTIAL_CACHE=1` mengizinkan retry job memakai ulang grup `completed` yang sudah tervalidasi meski masih membawa `blockingQualityWarnings`.
- **Tindakan sebelum produksi**: Hapus/unset kedua variabel ini di environment produksi agar retry koreksi (`2` percobaan) dan re-ekstraksi grup ber-warning tetap berjalan ketat (fail-closed).

## 5. Inventaris konfigurasi `XASS_*`

Biarkan konfigurasi berikut tidak disetel di produksi kecuali sudah diuji dengan penyedia dan kontrak ekstraksi yang dipakai.

| Variabel | Nilai dan dampak |
| --- | --- |
| `XASS_DEV_AUTO_CONFIRM_METADATA` | `1` mengisi metadata konfirmasi yang kosong; hanya untuk uji lokal. |
| `XASS_EXTRACTION_MAX_GROUP_ATTEMPTS` | Bawaan `2`; `1` untuk iterasi lokal. Cabang peringatan pada klasifikasi masih membandingkan dengan batas tetap `2`, sehingga satu percobaan bisa menghasilkan saran kosong. |
| `XASS_EXTRACTION_REUSE_PARTIAL_CACHE` | `1` memakai ulang hasil grup yang membawa peringatan pemblokiran; bawaan tidak. |
| `XASS_EXTRACTION_MAX_FACTS` | Bilangan bulat positif, bawaan `50` fakta per grup. Dipakai oleh instruksi model dan validator. |
| `XASS_EXTRACTION_MAX_ALERTS` | Bilangan bulat positif, bawaan `20` peringatan per grup. |
| `XASS_EXTRACTION_MAX_ACTIONS` | Bilangan bulat positif, bawaan `20` tindakan per grup. |
| `XASS_EXTRACTION_DISABLE_SHEET_INTERPRETATION` | `1` atau `true` melewati interpretasi lembar kerja; dapat mengurangi cakupan buku kerja ambigu. |
| `XASS_LLM_SKIP_WARNING_RETRY` | `1` atau `true` melewati percobaan ulang yang dipicu peringatan ekstraksi grup; tidak memvalidasi keluaran yang melanggar kontrak. |
| `XASS_LLM_DISABLE_RESPONSE_FORMAT` | `1` menghilangkan `response_format` bila biasanya dikirim. Validator lokal tetap berlaku. |
| `XASS_LLM_REASONING_EFFORT` | Nilai nonkosong mengatur `reasoning_effort` untuk penyedia yang mendukungnya; tanpa nilai, bidang tidak dikirim. |
| `XASS_LLM_DISABLE_THINKING` | `1` atau `true` menonaktifkan *thinking* pada permintaan OpenAI-compatible. |
| `XASS_LLM_CACHE_PROMPT` | `1` atau `true` meminta penyedia OpenAI-compatible memakai cache prompt; bukan cache hasil ekstraksi. |

## 6. Penolakan `facts` pada PDF Standar Teknis

`06-1 Paparan Permen BGC - Standar Teknis (1).pdf`, chunk 30–34, gagal dengan `facts must be an array with at most 50 entries`. `validateGroupExtraction` memberi pesan yang sama jika `facts` hilang, bukan array, atau berisi lebih dari 50 entri. Pesan itu sendiri tidak membuktikan bahwa model mengirim entri ke-51. Batas sudah ada pada prompt, tetapi model tidak selalu mematuhinya.

Pertahankan batas `50` dan validasi. Periksa tipe dan panjang `facts` pada keluaran yang ditolak tanpa mencatat isi sensitif. Jika array terlalu panjang, pecah grup menjadi unit sumber lebih kecil atau ulangi ekstraksi dengan instruksi tentang fakta relevan yang bersitasi. Jika bentuknya salah, koreksi bentuk respons. Validasi ulang dan periksa cakupan; jangan memotong diam-diam, menaikkan batas global, atau menandai grup gagal sebagai lengkap. Uji offline dengan 50 dan 51 fakta serta `facts` bukan array sebelum memproses ulang dokumen.
