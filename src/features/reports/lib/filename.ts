/**
 * Download filename for an exported report. Storage keys stay UUID-based; this
 * human-readable, ASCII-safe name is what the signed URL serves as
 * Content-Disposition, so a browser saves `laporan-assurance-<project>-<cutoff>`.
 * Non-ASCII-only project names fall back to the plain birth name.
 */
export function assuranceReportFileName(
  projectName: string | null | undefined,
  reportingPeriod: string | null | undefined,
  extension: "pdf" | "docx",
): string {
  const slug = (value: string | null | undefined) =>
    (value ?? "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 60);
  const project = slug(projectName);
  const cutoff = slug(reportingPeriod);
  const suffix = [project, cutoff].filter(Boolean).join("-");
  return suffix
    ? `laporan-assurance-${suffix}.${extension}`
    : `laporan-assurance.${extension}`;
}
