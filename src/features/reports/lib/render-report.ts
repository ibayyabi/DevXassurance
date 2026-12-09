import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import PDFDocument from "pdfkit";

import { localizeReportPeriod } from "@/features/reports/lib/snapshot";
import { reportTypeLabels, type ReportType } from "@/features/reports/lib/constants";

export type RenderReportInput = {
  projectName: string;
  reportType: ReportType;
  reportingPeriod: string;
  generatedAt: Date;
  sections: Record<string, string>;
  evidenceCounts: Record<string, number>;
};

const sectionLabels: Record<string, string> = {
  project_health: "Kondisi Proyek",
  key_findings: "Temuan Utama",
  critical_risks: "Risiko Kritis & Register Risiko",
  recommended_actions: "Tindakan & Rekomendasi",
};

const countLabels: Record<string, string> = {
  snapshot_documents: "Dokumen snapshot",
  assessed_domains: "Domain dinilai",
  evidence_gaps: "Kesenjangan bukti",
  critical_conditions: "Kondisi kritis",
  actions: "Tindakan tercatat",
  confirmed_findings: "Temuan terkonfirmasi",
};

const APPENDIX_TITLE = "Lampiran Ringkasan Bukti";

const sectionOrder = Object.keys(sectionLabels);

function orderedSections(sections: RenderReportInput["sections"]) {
  // JSONB does not preserve the form's section order.
  const rank = (key: string) => {
    const index = sectionOrder.indexOf(key);
    return index === -1 ? sectionOrder.length : index;
  };
  return Object.entries(sections).sort(([a], [b]) => rank(a) - rank(b));
}

// Export renderers cannot read browser CSS variables, so these values mirror
// the global foundation tokens in src/app/globals.css.
const reportColors = {
  text: "#17243B",
  textMuted: "#506078",
  accent: "#1D5BD7",
  border: "#D9E1EC",
} as const;

/** Reads as a local, human date rather than an ISO timestamp. */
function generatedLabel(value: Date) {
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  }).format(value);
}

function metadataLines(input: RenderReportInput) {
  return [
    ["Proyek", input.projectName],
    ["Jenis laporan", reportTypeLabels[input.reportType]],
    ["Periode pelaporan", localizeReportPeriod(input.reportingPeriod) ?? input.reportingPeriod],
    ["Dibuat pada", generatedLabel(input.generatedAt)],
  ] as const;
}

function appendixRows(evidenceCounts: Record<string, number>) {
  return Object.entries(evidenceCounts).map(
    ([key, value]) => [countLabels[key] ?? titleCase(key), value] as const,
  );
}

export async function renderReportPdf(input: RenderReportInput): Promise<Buffer> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  const document = new PDFDocument({ margin: 52, size: "A4" });
  const chunks: Buffer[] = [];
  const left = document.page.margins.left;
  const right = document.page.width - document.page.margins.right;

  document.on("data", (chunk: Buffer) => chunks.push(chunk));
  document.on("end", () => resolve(Buffer.concat(chunks)));
  document.on("error", reject);

  document
    .fontSize(19)
    .fillColor(reportColors.text)
    .text("Laporan Pemantauan & Jaminan Mutu Proyek", { continued: false });
  document.moveDown(0.35);
  document
    .strokeColor(reportColors.accent)
    .lineWidth(2)
    .moveTo(left, document.y)
    .lineTo(right, document.y)
    .stroke();
  document.moveDown(0.7);

  document.fontSize(10.5);
  for (const [label, value] of metadataLines(input)) {
    document.fillColor(reportColors.textMuted).text(`${label}: `, { continued: true });
    document.fillColor(reportColors.text).text(value);
  }

  document.moveDown(1.1);
  orderedSections(input.sections).forEach(([key, value]) => {
    document.fontSize(13).fillColor(reportColors.text).text(sectionLabels[key] ?? titleCase(key));
    document.moveDown(0.15);
    document
      .strokeColor(reportColors.border)
      .lineWidth(0.75)
      .moveTo(left, document.y)
      .lineTo(right, document.y)
      .stroke();
    document.moveDown(0.35);
    document.fontSize(10.5).fillColor(reportColors.textMuted).text(cleanReportText(value), {
      lineGap: 3,
    });
    document.moveDown(0.9);
  });

  document.addPage();
  document.fontSize(15).fillColor(reportColors.text).text(APPENDIX_TITLE);
  document.moveDown(0.2);
  document
    .strokeColor(reportColors.accent)
    .lineWidth(2)
    .moveTo(left, document.y)
    .lineTo(right, document.y)
    .stroke();
  document.moveDown(0.7);

  for (const [label, value] of appendixRows(input.evidenceCounts)) {
    const rowTop = document.y;
    const halfWidth = (right - left) / 2;
    document.fontSize(10.5).fillColor(reportColors.textMuted).text(label, left, rowTop, {
      width: halfWidth,
    });
    document
      .fontSize(10.5)
      .fillColor(reportColors.text)
      .text(String(value), left + halfWidth, rowTop, { width: halfWidth, align: "right" });
    document.moveDown(0.35);
    document
      .strokeColor(reportColors.border)
      .lineWidth(0.75)
      .moveTo(left, document.y)
      .lineTo(right, document.y)
      .stroke();
    document.moveDown(0.35);
  }

  document.end();
  return promise;
}

export async function renderReportDocx(input: RenderReportInput): Promise<Buffer> {
  const children: (Paragraph | Table)[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun({ text: "Laporan Pemantauan & Jaminan Mutu Proyek", color: reportColors.text })],
      border: { bottom: { style: "single", size: 12, color: reportColors.accent, space: 6 } },
      spacing: { after: 240 },
    }),
    ...metadataLines(input).map(
      ([label, value]) =>
        new Paragraph({
          children: [
            new TextRun({ text: `${label}: `, color: reportColors.textMuted }),
            new TextRun({ text: value, color: reportColors.text }),
          ],
          spacing: { after: 80 },
        }),
    ),
    new Paragraph({ text: "" }),
  ];

  // The document structure reads in the same foundation tokens as the app
  // without restyling every run.
  orderedSections(input.sections).forEach(([key, value]) => {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        children: [new TextRun({ text: sectionLabels[key] ?? titleCase(key), color: reportColors.text })],
        border: { bottom: { style: "single", size: 4, color: reportColors.border, space: 4 } },
        spacing: { before: 240, after: 120 },
      }),
      ...paragraphsFromText(value),
      new Paragraph({ text: "" }),
    );
  });

  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_2,
      children: [new TextRun({ text: APPENDIX_TITLE, color: reportColors.text })],
      border: { bottom: { style: "single", size: 4, color: reportColors.border, space: 4 } },
      spacing: { before: 240, after: 120 },
    }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: {
        top: { style: "single", size: 4, color: reportColors.border },
        bottom: { style: "single", size: 4, color: reportColors.border },
        left: { style: "single", size: 4, color: reportColors.border },
        right: { style: "single", size: 4, color: reportColors.border },
        insideHorizontal: { style: "single", size: 4, color: reportColors.border },
        insideVertical: { style: "single", size: 4, color: reportColors.border },
      },
      rows: [
        new TableRow({
          tableHeader: true,
          children: ["Ringkasan bukti", "Jumlah"].map(
            (heading) =>
              new TableCell({
                shading: { fill: reportColors.accent },
                children: [
                  new Paragraph({
                    children: [new TextRun({ text: heading, bold: true, color: "#FFFFFF" })],
                  }),
                ],
              }),
          ),
        }),
        ...appendixRows(input.evidenceCounts).map(
          ([label, value]) =>
            new TableRow({
              children: [
                new TableCell({ children: [new Paragraph(label)] }),
                new TableCell({
                  children: [new Paragraph({ children: [new TextRun(String(value))], alignment: "right" })],
                }),
              ],
            }),
        ),
      ],
    }),
  );

  const document = new Document({
    sections: [{ children }],
  });

  return Buffer.from(await Packer.toBuffer(document));
}

function paragraphsFromText(value: string) {
  return cleanReportText(value)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(
      (line) =>
        new Paragraph({
          children: [new TextRun({ text: line, color: reportColors.textMuted })],
          spacing: { after: 120 },
        }),
    );
}

function cleanReportText(value: string) {
  return value.trim() || "Belum ada isi yang didukung bukti pada snapshot ini.";
}

function titleCase(value: string) {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
