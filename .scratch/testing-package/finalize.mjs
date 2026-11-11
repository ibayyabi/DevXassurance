#!/usr/bin/env node
// Aggregates the offline package report and the live-phase summary into the
// final testing report (report/final-report.md) with the coverage matrix,
// findings, and honest boundaries.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const report = JSON.parse(readFileSync(join(HERE, "report/report.json"), "utf8"));
const livePath = join(HERE, "live/live-run/live-run-summary.json");
const live = existsSync(livePath) ? JSON.parse(readFileSync(livePath, "utf8")) : null;
const healing = existsSync(join(HERE, "report/healing-log.md"))
  ? readFileSync(join(HERE, "report/healing-log.md"), "utf8")
  : "";

const lines = [];
lines.push("# Laporan Testing Inti XAssurance — T0–T5");
lines.push("");
lines.push(`Tanggal: ${report.finishedAt} · Fase offline: **${report.counts.pass} pass / ${report.counts.fail} fail / ${report.counts.blocked} blocked** · ${report.allPassed ? "OFFLINE HIJAU" : "OFFLINE BELUM HIJAU"}`);
lines.push("");
lines.push("## Matriks cakupan (domain × lapisan)");
lines.push("");
const matrix = new Map();
for (const result of report.results) {
  const key = `${result.domain} × ${result.layer}`;
  const bucket = matrix.get(key) ?? { pass: 0, fail: 0, blocked: 0 };
  bucket[result.status] += 1;
  matrix.set(key, bucket);
}
lines.push("| domain × lapisan | pass | fail | blocked |");
lines.push("|---|---|---|---|");
for (const [key, bucket] of [...matrix.entries()].sort()) {
  lines.push(`| ${key} | ${bucket.pass} | ${bucket.fail} | ${bucket.blocked} |`);
}
lines.push("");
lines.push("## Fase live (bukti kualitas model nyata)");
lines.push("");
if (live) {
  lines.push(`- Dokumen: \`${live.document}\``);
  lines.push(`- Model: \`${live.provider}/${live.model}\` · ${live.requests} request · ${live.inputTokens} input / ${live.outputTokens} output token · stop: \`${live.stopReason}\``);
  lines.push(`- Ekstraksi selesai: ${live.extractionOk} · cost terbit: **${live.costPublished.length}** · progress: ${live.progressCount} · milestone: ${live.milestoneCount} · peringatan kualitas: ${live.qualityWarnings.length}`);
  if (live.costPublished.length) {
    lines.push("- Sampel cost terbit (model nyata, tanpa simulator):");
    for (const row of live.costPublished.slice(0, 5)) {
      lines.push(`  - \`${row.value}\` → normalized ${row.normalized ?? "null"} ${row.currency ?? ""} · ${row.measure} · ${row.scope} · \`${row.sourceId}\``);
    }
  }
  if (live.groupFailures?.length) {
    lines.push(`- Kegagalan grup: ${live.groupFailures.length} (fail-closed, gap jujur — bukan fabrikasi)`);
  }
} else {
  lines.push("_Fase live belum dijalankan atau belum menghasilkan summary._");
}
lines.push("");
lines.push("## Temuan (blocked = butuh keputusan produk, tidak di-patch diam-diam)");
lines.push("");
for (const result of report.results.filter((entry) => entry.status === "blocked")) {
  lines.push(`- **${result.id}** [${result.fixable}] — ${result.expected}`);
  lines.push(`  - ${String(result.actual).slice(0, 400)}`);
}
lines.push("");
if (healing.trim()) {
  lines.push("## Log self-healing");
  lines.push("");
  lines.push("```");
  lines.push(healing.slice(0, 3000));
  lines.push("```");
}
lines.push("");
lines.push("## Batas jujur laporan ini");
lines.push("");
lines.push("- Lapisan aplikasi (overview/DB/acceptance baseline) tidak diliputi fase offline — lihat T3.4 blocked dan `live/constraints.md`.");
lines.push("- Bukti kualitas model terbatas pada dokumen yang di-live-kan (korpus uji = Smart Building). Generalisasi ke proyek baru tetap ranah pilot.");
lines.push("- Mock provider offline membuktikan RANTAI (parser→validasi→publish), bukan kualitas model.");
lines.push("");
writeFileSync(join(HERE, "report/final-report.md"), lines.join("\n"));
console.log("final report written:", join(HERE, "report/final-report.md"));
