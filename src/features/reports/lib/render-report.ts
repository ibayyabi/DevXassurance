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
  project_health: "Project Condition",
  key_findings: "Key Findings",
  critical_risks: "Critical Risks",
  recommended_actions: "Recommended Actions",
};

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
  text: "#151515",
  textMuted: "#666662",
} as const;

export async function renderReportPdf(input: RenderReportInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ margin: 52, size: "A4" });
    const chunks: Buffer[] = [];

    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);

    document
      .fontSize(18)
      .fillColor(reportColors.text)
      .text("Project Assurance Report", { continued: false });
    document.moveDown(0.4);
    document.fontSize(11).fillColor(reportColors.textMuted);
    document.text(`Project: ${input.projectName}`);
    document.text(`Report type: ${reportTypeLabels[input.reportType]}`);
    document.text(`Reporting period: ${input.reportingPeriod}`);
    document.text(`Generated: ${input.generatedAt.toLocaleString("en-GB")}`);

    document.moveDown(1);
    orderedSections(input.sections).forEach(([key, value]) => {
      document.fontSize(13).fillColor(reportColors.text).text(sectionLabels[key] ?? titleCase(key), {
        underline: false,
      });
      document.moveDown(0.25);
      document.fontSize(10.5).fillColor(reportColors.textMuted).text(cleanReportText(value), {
        lineGap: 3,
      });
      document.moveDown(0.8);
    });

    document.addPage();
    document.fontSize(14).fillColor(reportColors.text).text("Evidence Appendix");
    document.moveDown(0.5);
    Object.entries(input.evidenceCounts).forEach(([key, value]) => {
      document
        .fontSize(10.5)
        .fillColor(reportColors.textMuted)
        .text(`${titleCase(key)}: ${value}`);
    });

    document.end();
  });
}

export async function renderReportDocx(input: RenderReportInput): Promise<Buffer> {
  const children: (Paragraph | Table)[] = [
    new Paragraph({
      text: "Project Assurance Report",
      heading: HeadingLevel.TITLE,
    }),
    new Paragraph({ text: `Project: ${input.projectName}` }),
    new Paragraph({ text: `Report type: ${reportTypeLabels[input.reportType]}` }),
    new Paragraph({ text: `Reporting period: ${input.reportingPeriod}` }),
    new Paragraph({ text: `Generated: ${input.generatedAt.toLocaleString("en-GB")}` }),
    new Paragraph({ text: "" }),
  ];

  orderedSections(input.sections).forEach(([key, value]) => {
    children.push(
      new Paragraph({
        text: sectionLabels[key] ?? titleCase(key),
        heading: HeadingLevel.HEADING_2,
      }),
      ...paragraphsFromText(value),
      new Paragraph({ text: "" }),
    );
  });

  children.push(
    new Paragraph({
      text: "Evidence Appendix",
      heading: HeadingLevel.HEADING_2,
    }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: Object.entries(input.evidenceCounts).map(
        ([key, value]) =>
          new TableRow({
            children: [
              new TableCell({ children: [new Paragraph(titleCase(key))] }),
              new TableCell({ children: [new Paragraph(String(value))] }),
            ],
          }),
      ),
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
          children: [new TextRun(line)],
          spacing: { after: 120 },
        }),
    );
}

function cleanReportText(value: string) {
  return value.trim() || "No evidence-backed content available.";
}

function titleCase(value: string) {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
