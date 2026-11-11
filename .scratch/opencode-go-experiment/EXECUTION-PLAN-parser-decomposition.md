# Eksekusi dekomposisi document-parser.ts — pendekatan Edit tool (bukan script)

**Prinsip**: Edit tool langsung pada TypeScript, cluster per cluster, verifikasi tsc setiap langkah. Bukan python surgery.

## Persiapan
- Branch: `refactor/parser-decomposition` (sudah ada, base = development `5787f7b`)
- Enabler: recursive compiler di worker-modules.mjs sudah ter-push (menangani import multi-file otomatis)

## Urutan cluster (dari yang paling kecil dependency-nya)

### Langkah 1 — types.ts (paling kecil, paling aman)
1. Baca document-parser.ts baris 267–353 (exported types + ParseResult)
2. `Write` → `worker/src/services/document-parser/types.ts` dengan isi + `export` keyword
3. `Edit` document-parser.ts: hapus blok, tambah `export type { ... } from "./document-parser/types";`
4. `tsc --noEmit` → harus hijau

### Langkah 2 — common.ts
1. Pindahkan: parseXml (2309), childElements, elementText, normalizeText (2369), hasExpectedFileSignature (2333), columnNumber (1206), columnLetters (1211), excelSerialToIsoDate (1222), isPercentNumberFormat (1393), percentFormattedDisplayValue (1409), classifyFormulaCache (1335), loadOfficePackage (37), OfficePackageError (27), execFileAsync (265)
2. Import header: `import { DOMParser } from "@xmldom/xmldom"; import JSZip from "jszip";` + node:path/fs/child_process sesuai kebutuhan
3. document-parser.ts: hapus + import dari ./document-parser/common
4. `tsc --noEmit` → hijau

### Langkah 3 — chunking.ts
1. Pindahkan: chunkSourceBlocks (2000) → mergeSourceLocations (2285) + cues (WEEK_HEADER_LABEL dll., 383–390) + MAX_CHUNK_* (368–376)
2. Import: types (SourceBlock, ParsedChunk), common
3. `tsc` → hijau

### Langkah 4 — per-format readers (bisa bertahap)
- `xlsx.ts`: parseXlsxDocument (645–1156) + readSharedStrings + readWorkbookNumberFormats + readWorkbookSheets + readWorkbookCell + diagnoseTableAmbiguity + AmbiguityReason (645–1557)
- `pdf.ts`: parsePdfDocument (78–264) + PdfPageEntry
- `docx.ts`: parseDocxDocument (512–644)
- `pptx.ts`: parsePptxDocument (1558–1666) + presentationSlidePaths
- `image.ts`: parseImageDocument (1702–1756) + recognizeImages (1812)
- `text-csv.ts`: parseTextDocument (452–511) + paragraphBlocks + csvBlocks + isHeadingText
- `ocr.ts`: renderPdfPageWithGhostscript (1757) + OCR constants (21–25) + OcrRun/OcrPayload/OcrError/readOcrPayload/isMissingExecutable (1795–1920)

### Langkah 5 — verifikasi akhir
- `node --test tests/integration/*.test.mjs` → 413/413
- Sweep dua korpus (offline)
- `PARSER_VERSION` tetap `/22` (murni pemindahan)

### Setelah parser selesai
- document-extraction.ts decomposition (urutan tercatat di todo sesi sebelumnya)

## Kesalahan yang DIHINDARI (dari python surgery attempt)
- Jangan pakai python line-surgery — regex/brace/encoding menambah lapisan kesalahan
- Jangan lupa: `export` keyword pada setiap deklarasi yang dipindah
- Jangan lupa: import `type` untuk yang dipakai sebagai type saja
- Verifikasi tsc SETIAP langkah — jangan batch semua baru cek
- Import node:path vs node:url — join dari path, fileURLToPath/pathToFileURL dari url (jangan tertukar)
