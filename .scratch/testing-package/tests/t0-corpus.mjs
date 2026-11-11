// T0 — corpus inventory: every fixture and real document parses; no layout
// drift false positives anywhere; every format class is covered or explicitly
// blocked (e.g. scanned PDFs needing local OCR assets).
import { defineTest } from "../helpers.mjs";

const OCR_ERROR_CODES = new Set(["ocr_model_unavailable", "ocr_no_text"]);

export default defineTest({
  id: "T0-corpus",
  async run(ctx) {
    const { parseDocumentBuffer } = ctx.modules;

    const parseCorpus = async (name, corpus) => {
      const parsed = [];
      for (const file of corpus) {
        const result = await parseDocumentBuffer(file.relative.split("/").pop(), ctx.corpus.readDocument(file.path));
        parsed.push({ file, result });
      }
      const ok = parsed.filter((entry) => entry.result.ok);
      const ocrBlocked = parsed.filter((entry) => !entry.result.ok && OCR_ERROR_CODES.has(entry.result.errorCode));
      const failed = parsed.filter((entry) => !entry.result.ok && !OCR_ERROR_CODES.has(entry.result.errorCode));
      ctx.add({
        id: `${name}.parse-ok`,
        test: "T0-corpus",
        domain: "core",
        layer: "parse",
        doc: `${ok.length}/${parsed.length} documents`,
        status: failed.length === 0 ? "pass" : "fail",
        fixable: failed.length ? "parser" : "test",
        expected: `all ${parsed.length} documents parse (OCR-blocked ones may be blocked)`,
        actual: failed.length
          ? failed.map((entry) => `${entry.file.relative}: ${entry.result.errorCode}: ${entry.result.errorMessage}`).join("; ").slice(0, 900)
          : `${ok.length} parsed, ${ocrBlocked.length} OCR-blocked`,
        details: { ok: ok.length, ocrBlocked: ocrBlocked.length, failed: failed.length },
      });
      for (const entry of ocrBlocked) {
        ctx.add({
          id: `${name}.ocr-blocked:${entry.file.relative.split("/").pop()}`,
          test: "T0-corpus",
          domain: "core",
          layer: "parse",
          doc: entry.file.relative,
          status: "blocked",
          fixable: "env",
          expected: "local OCR assets (.venv-ocr) to parse scanned documents",
          actual: `parse refused with ${entry.result.errorCode}`,
        });
      }
      return { ok, failed };
    };

    const fixtures = await parseCorpus("T0.1-fixture", ctx.corpus.FIXTURE_CORPUS);
    const real = await parseCorpus("T0.2-real", ctx.corpus.REAL_CORPUS);

    // Layout-drift guard: warnings are allowed only on rows VERIFIED as
    // genuinely drifted (each entry: file → human-readable reason). Anything
    // else is a false positive and fails.
    const verifiedGenuine = new Map([
      [
        "DOKUMEN ASLI/Spesifikasi Teknis Smart Building Pemetaan Kegiatan dan Prioritas Pembelian Barang.xlsx",
        "row 16: SUM formula stuffed into the 'Link Referensi' text column plus a scientific-notation total — genuine human drift",
      ],
    ]);
    const driftHits = new Map();
    for (const entry of [...fixtures.ok, ...real.ok]) {
      for (const warning of entry.result.parserMetadata.warnings ?? []) {
        if (String(warning).includes("(layout_drift)")) {
          driftHits.set(entry.file.relative, String(warning));
        }
      }
    }
    const unexplained = [...driftHits.keys()].filter((file) => !verifiedGenuine.has(file));
    ctx.add({
      id: "T0.3-drift-only-verified",
      test: "T0-corpus",
      domain: "core",
      layer: "parse",
      doc: "all corpora",
      status: unexplained.length === 0 ? "pass" : "fail",
      fixable: "parser",
      expected: `layout_drift warnings only on verified-genuine rows (${[...verifiedGenuine.keys()].map((file) => file.split("/").pop()).join(", ")})`,
      actual: driftHits.size === 0
        ? "no drift warnings"
        : unexplained.length
          ? `UNEXPLAINED flags (suspected false positives): ${unexplained.join(", ")}`
          : `${driftHits.size} flag(s), all verified genuine: ${[...driftHits.keys()].map((file) => file.split("/").pop()).join(", ")}`,
      details: { warnings: Object.fromEntries(driftHits) },
    });

    // Format coverage: every office format class has at least one parsed real
    // document, or is explicitly OCR-blocked.
    const byExt = new Map();
    for (const entry of real.ok) {
      const ext = entry.file.relative.slice(entry.file.relative.lastIndexOf(".") + 1).toLowerCase();
      byExt.set(ext, (byExt.get(ext) ?? 0) + 1);
    }
    const formats = ["xlsx", "docx", "pdf", "pptx"];
    const missing = formats.filter((ext) => !byExt.has(ext));
    ctx.add({
      id: "T0.4-format-coverage",
      test: "T0-corpus",
      domain: "core",
      layer: "parse",
      doc: "DOKUMEN ASLI",
      status: missing.length === 0 ? "pass" : "blocked",
      fixable: "env",
      expected: `formats parsed: ${formats.join(", ")}`,
      actual: `parsed: ${[...byExt.entries()].map(([ext, count]) => `${ext}=${count}`).join(", ")}${missing.length ? `; missing: ${missing.join(", ")}` : ""}`,
      details: { byExt: Object.fromEntries(byExt) },
    });

    // Parser generality: the 12-subsystem weekly family parses end to end.
    const generality = await parseCorpus("T0.5-generality", ctx.corpus.GENERATIONALITY_CORPUS);
    ctx.add({
      id: "T0.5-generality",
      test: "T0-corpus",
      domain: "core",
      layer: "parse",
      doc: "Pemantau Project/*",
      status: generality.failed.length === 0 && generality.ok.length >= 12 ? "pass" : "fail",
      fixable: generality.failed.length ? "parser" : "test",
      expected: `all ${ctx.corpus.GENERATIONALITY_CORPUS.length} subsystem weekly workbooks parse`,
      actual: `${generality.ok.length} parsed, ${generality.failed.length} failed`,
    });
  },
});
