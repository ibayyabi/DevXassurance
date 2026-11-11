/**
 * Display-only cleaning of a source document title: the stored title never
 * changes, and an empty result falls back to that original title.
 */
const documentExtension = /\.(xlsx|xlsm|xls|csv|pdf|docx|doc|txt)$/i;
const leadingNumbering = /^\s*\d+[\s_-]+/;
const reportNoiseWords = /\b(weekly|subcontractor)\b/gi;

export function documentDisplayName(title: string | null | undefined): string | null {
  if (!title) return title ?? null;
  const cleaned = title
    .replace(documentExtension, "")
    .replace(leadingNumbering, "")
    .replace(/_+/g, " ")
    .replace(reportNoiseWords, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : title;
}
