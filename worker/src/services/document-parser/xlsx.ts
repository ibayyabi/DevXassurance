import { posix } from "node:path";
import { DOMParser, type Element } from "@xmldom/xmldom";

import {
  OfficePackageError,
  PARSER_VERSION,
  classifyFormulaCache,
  columnLetters,
  columnNumber,
  elementText,
  excelSerialToIsoDate,
  isPercentNumberFormat,
  loadOfficePackage,
  parseXml,
  percentFormattedDisplayValue,
} from "./common";
import { chunkSourceBlocks } from "./chunking";
import type {
  FormulaCell,
  ParseResult,
  ParsedSourceCell,
  ParsedSourceLocation,
  SourceBlock,
  SourceCellReference,
  WorkbookCell,
  ZipTextReader,
} from "./types";

// A key-value row whose key names the artifact's own subject (for example
// "Subsystem" or "Work Package"). Read only as a document-level fallback when
// the workbook declares exactly one such value.
const SUBJECT_KEY_CUE = /\b(?:sub[\s-]?system|subsistem|sub[\s-]?sistem|component|komponen|work\s*package|paket(?:\s+kerja)?|discipline|disiplin|package|scope|lingkup)\b/i;
const REPORTING_CUTOFF_KEY_CUE = /\b(?:cut[\s-]?off|reporting\s+cut[\s-]?off|as[\s-]?of(?:\s+date)?|report(?:ing)?\s+date|tanggal\s+cut[\s-]?off|periode\s+pelaporan)\b/i;

function isIsoDateLiteral(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
const SHEET_TITLE_CUE =
  /\b(?:project|program(?:me)?|progress|weekly|monthly|periodic|report|status|subcontractor|contractor|work\s*package|scope|overview|dashboard|schedule|plan|minutes)\b/i;
const TITLE_METADATA_VALUE_CUE =
  /^(?:(?:as[\s-]?of|(?:report|cut[\s-]?off|document|issued|effective)\s+date|(?:reporting\s+)?period|week|month|revision|version|prepared\s+by|project|workstream)\s*(?:[:#=-]\s*|\s+)\S.*|w(?:eek)?\s*[-#]?\s*\d{1,2}|(?:19|20)\d{2}(?:[-/]\d{1,2}){0,2})$/iu;

// A weekly Gantt's first header row is a grid of week/period labels or
// date-formatted serials, optionally with a WBS-style caption. A second header
// row is accepted only when that grid is proven and the candidate row still
// looks like labels; otherwise the row may be the first data row, so it stays
// data (fail closed) instead of being consumed and lost.
const WEEK_HEADER_LABEL = /^(?:w(?:eek)?\s*[-#]?\s*\d{1,3}(?:\s*(?:19|20)\d{2})?|(?:19|20)\d{2}(?:[-/]\d{1,2}){0,2}|\d{1,2}[-/]\d{1,2}(?:[-/]\d{2,4})?|q[1-4](?:\s*(?:19|20)?\d{2})?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:[.,]?\s+\d{2,4})?|(?:week|month|period|minggu|pekan|bulan|sprint|cycle)\s+[\w./-]+)$/iu;
const WEEK_HEADER_CAPTION = /^(?:wbs|no\.?|id|code|task|activity|item|phase|work\s*package|description|deliverable)$/iu;
const DATA_LIKE_LABEL = /^(?:[-+]?(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d+)?\s*%?|(?:rp|idr|usd|eur|sgd|myr)\s*[\d.,]+|[$€£]\s*[\d.,]+)$/iu;
const DATA_LIKE_LABEL_MAX_LENGTH = 60;
// A period band needs at least this many dated columns, with gaps within this
// many days of the median gap (week starts, or month starts of 28-31 days).
const PERIOD_BAND_MIN_COLUMNS = 3;
const PERIOD_BAND_GAP_TOLERANCE_DAYS = 3;

export async function parseXlsxDocument(
  fileName: string,
  buffer: ArrayBuffer,
): Promise<ParseResult> {
  try {
    const parser = new DOMParser();
    const zip = await loadOfficePackage(buffer);
    const sharedStrings = await readSharedStrings(zip, parser);
    const numberFormats = await readWorkbookNumberFormats(zip, parser);
    const { sheets, date1904 } = await readWorkbookSheets(zip, parser);
    const blocks: SourceBlock[] = [];
    const warnings: string[] = [];
    // Workbook-declared subject labels and each sheet's own title block: the
    // worker's fallback proof for a component scope when the cited row has no
    // scope column and the workbook declares exactly one subject.
    const workbookSubjects: Array<{
      value: string;
      key: string;
      sheetName: string;
      keyCell: string;
      valueCell: string;
    }> = [];
    const workbookReportingCutoffs: Array<{
      dateIso: string;
      key: string;
      sheetName: string;
      keyCell: string;
      valueCell: string;
    }> = [];
    const sheetTitles: Record<string, { text: string; cell: string }> = {};

    for (const sheet of sheets) {
      const xml = await zip.file(sheet.path)?.async("text");
      if (!xml) throw new Error(`The XLSX workbook is missing worksheet "${sheet.name}".`);
      const document = parseXml(xml, parser);
      const sharedFormulas = collectSharedFormulaMasters(document);
      const merges = Array.from(document.getElementsByTagNameNS("*", "mergeCell"))
        .map((cell) => cell.getAttribute("ref"))
        .filter((reference): reference is string => Boolean(reference));
      const rows = Array.from(document.getElementsByTagNameNS("*", "row")).map((row, index) => ({
        number: Number(row.getAttribute("r")) || index + 1,
        cells: Array.from(row.getElementsByTagNameNS("*", "c"))
          .map((cell) => readWorkbookCell(cell, sharedStrings, numberFormats, sharedFormulas))
          .filter((cell) => cell.value || cell.formula || cell.formulaCacheStatus !== "not_formula"),
      })).filter((row) => row.cells.length);
      if (!rows.length) continue;
      // A workbook saved without recalculation stores empty caches for its
      // formulas; provable same-sheet arithmetic is re-derived here so simple
      // PMO formulas stop failing closed as unavailable evidence.
      evaluateCachedEmptyFormulas(rows);
      const sheetCurrencyHint = detectSheetCurrencyHint(rows.flatMap((row) => row.cells));

      const tables: typeof rows[] = [];
      for (const row of rows) {
        if (!tables.length || row.number > tables[tables.length - 1][tables[tables.length - 1].length - 1].number + 1) {
          tables.push([]);
        }
        tables[tables.length - 1].push(row);
      }
      // A merged banner (one text cell merged across columns) directly above the
      // real header would otherwise label every column it spans with the sheet
      // title and push the true header into the data. Split the banner block
      // (title, subtitle, period band) from the table that starts at the first
      // row of distinct field labels.
      const isFieldLabel = (cell: WorkbookCell) =>
        cell.textual && !cell.formula && Boolean(cell.value.trim()) &&
        cell.value.trim().length <= DATA_LIKE_LABEL_MAX_LENGTH && !DATA_LIKE_LABEL.test(cell.value.trim());
      for (let t = 0; t < tables.length; t += 1) {
        const block = tables[t];
        const banner = block[0];
        if (block.length < 6 || banner.cells.length !== 1 || !banner.cells[0].textual) continue;
        const bannerMerged = merges.some((merge) => {
          const [start, end] = merge.split(":");
          return start === banner.cells[0].reference &&
            (columnNumber(end ?? "") ?? 0) > (columnNumber(start) ?? 0);
        });
        if (!bannerMerged) continue;
        // The header is the candidate row with the most distinct field labels; a
        // period band (month names) above it has fewer labels and stays banner.
        let headerAt = -1;
        let bestLabels = 0;
        block.forEach((row, index) => {
          if (index < 1 || index > 5 || index >= block.length - 1) return;
          const labels = row.cells.filter(isFieldLabel);
          const others = row.cells.filter((cell) =>
            !isFieldLabel(cell) && !(cell.dateFormat && excelSerialToIsoDate(cell.value, date1904)));
          if (
            labels.length >= 4 && others.every((cell) => cell.textual && !cell.formula) && labels.length > bestLabels &&
            new Set(labels.map((cell) => cell.value.trim().toLocaleLowerCase())).size === labels.length
          ) {
            headerAt = index;
            bestLabels = labels.length;
          }
        });
        if (headerAt < 1) continue;
        tables.splice(t, 1, block.slice(0, headerAt), block.slice(headerAt));
      }
      for (const [tableIndex, tableRows] of tables.entries()) {
        let headerCount = 1;
        // A weekly Gantt may put a week/date header row above the WBS header
        // row. Two headers are accepted only when the first row is proven to be
        // a week/period grid or a merged group-header row, and the second row
        // still reads as labels; a row that could be the first data row stays
        // data rather than being lost.
        if (tableRows.length >= 3) {
          const isPeriodHeaderCell = (cell: WorkbookCell) =>
            Boolean(
              cell.dateFormat &&
              cell.value &&
              excelSerialToIsoDate(cell.value, date1904),
            ) || WEEK_HEADER_LABEL.test(cell.value.trim());
          const hasDateHeaderCell = (cell: WorkbookCell) =>
            Boolean(
              cell.dateFormat &&
              cell.value &&
              excelSerialToIsoDate(cell.value, date1904),
            );
          const isWeekHeaderRow = tableRows[0].cells.every((cell) =>
            isPeriodHeaderCell(cell) ||
            (
              cell.textual &&
              !cell.formula &&
              WEEK_HEADER_CAPTION.test(cell.value.trim())
            ),
          ) && tableRows[0].cells.filter(isPeriodHeaderCell).length >= 2;
          const isTextHeaderRow = tableRows[0].cells.every((cell) =>
            cell.textual && !cell.formula && Boolean(cell.value.trim()),
          );
          const hasGroupedHeader = merges.some((merge) => {
            const [start, end] = merge.split(":");
            const startRow = Number(start?.match(/\d+$/)?.[0]);
            const startColumn = columnNumber(start ?? "");
            const endColumn = columnNumber(end ?? "");
            return startRow === tableRows[0].number &&
              startColumn !== null &&
              endColumn !== null &&
              endColumn > startColumn &&
              tableRows[0].cells.some((cell) => cell.reference === start);
          });
          const isHeaderLabelCell = (cell: WorkbookCell) => {
            const text = cell.value.trim();
            return cell.textual &&
              !cell.formula &&
              Boolean(text) &&
              text.length <= DATA_LIKE_LABEL_MAX_LENGTH &&
              !DATA_LIKE_LABEL.test(text);
          };
          // A weekly Gantt may place field labels (WBS, Deliverable, ...)
          // beside the week/date cells they continue rather than above the
          // whole row. Accept that staggered subtitle only under a proven
          // week-header row, and only for date cells in a column the first
          // header row already labelled; any other cell must be a label.
          const firstHeaderColumns = new Set(
            tableRows[0].cells
              .map((cell) => columnNumber(cell.reference))
              .filter((column) => column > 0),
          );
          const isPeriodContinuationCell = (cell: WorkbookCell) =>
            firstHeaderColumns.has(columnNumber(cell.reference)) &&
            hasDateHeaderCell(cell);
          // Structural period band: a first row of plain labels where every band
          // column has a date-valued cell directly below it, and those dates
          // ascend at an even interval (week or month starts). No label naming
          // pattern is needed. A data row's dates are not evenly spaced, so the
          // spacing proof keeps the first record from being taken for a header.
          const secondRowDateByColumn = new Map<number, number>();
          for (const cell of tableRows[1].cells) {
            const column = columnNumber(cell.reference);
            if (
              column > 0 &&
              cell.dateFormat &&
              !cell.textual &&
              !cell.formula &&
              excelSerialToIsoDate(cell.value, date1904)
            ) secondRowDateByColumn.set(column, Number(cell.value));
          }
          const bandDateSerials = [...secondRowDateByColumn.entries()]
            .sort(([left], [right]) => left - right)
            .map(([, serial]) => serial);
          const bandGaps = bandDateSerials.slice(1).map((serial, index) => serial - bandDateSerials[index]);
          const medianBandGap = [...bandGaps].sort((left, right) => left - right)[Math.floor(bandGaps.length / 2)];
          const isEvenlySpacedAscending = bandDateSerials.length >= PERIOD_BAND_MIN_COLUMNS &&
            bandGaps.every((gap) => gap > 0 && Math.abs(gap - medianBandGap) <= PERIOD_BAND_GAP_TOLERANCE_DAYS);
          const isDateBandedHeaderRow =
            isEvenlySpacedAscending &&
            tableRows[0].cells.every(
              (cell) => isHeaderLabelCell(cell) && secondRowDateByColumn.has(columnNumber(cell.reference)),
            );
          const isPeriodBand = isWeekHeaderRow || isDateBandedHeaderRow;
          const isPlainLabelRow = tableRows[1].cells.every(isHeaderLabelCell);
          const subtitleLabelCells = tableRows[1].cells.filter(isHeaderLabelCell);
          const subtitleLabels = subtitleLabelCells.map((cell) =>
            cell.value.trim().toLocaleLowerCase(),
          );
          const hasSubtitleFieldLabel = subtitleLabelCells.some(
            (cell) => !firstHeaderColumns.has(columnNumber(cell.reference)),
          );
          const isStaggeredWeekLabelRow =
            isPeriodBand &&
            tableRows[1].cells.every(
              (cell) => isHeaderLabelCell(cell) || isPeriodContinuationCell(cell),
            ) &&
            hasSubtitleFieldLabel &&
            new Set(subtitleLabels).size === subtitleLabels.length;
          if (
            (
              isPeriodBand ||
              (
                hasGroupedHeader &&
                isTextHeaderRow &&
                !tableRows[0].cells.some(hasDateHeaderCell)
              )
            ) &&
            (isPlainLabelRow || isStaggeredWeekLabelRow) &&
            tableRows[2].cells.some((cell) => !cell.textual)
          ) headerCount = 2;
        }

        const headers = new Map<number, string>();
        for (const row of tableRows.slice(0, headerCount)) {
          for (const cell of row.cells) {
            const column = columnNumber(cell.reference);
            if (!column) continue;
            let mergeAnchor = false;
            if (row === tableRows[0]) {
              for (const merge of merges) {
                const [start, end] = merge.split(":");
                if (start !== cell.reference) continue;
                mergeAnchor = true;
                for (let target = columnNumber(start); target <= columnNumber(end); target += 1) {
                  headers.set(target, cell.value);
                }
              }
            }
            if (!mergeAnchor) {
              const prior = headers.get(column);
              headers.set(column, [...(prior ? [prior] : []), cell.value].join(" / "));
            }
          }
        }

        const headerCells = tableRows.slice(0, headerCount).flatMap((row) => row.cells);
        const headerLabels = [...headers.values()];
        // A header that names its own currency outranks the sheet hint; either
        // way the hint never overrides a cell's own format evidence.
        const tableCurrencyHint = sheetCurrencyHint ??
          headerLabels
            .map((header) => detectCurrencyFromCostHeader(header, null))
            .find((code): code is string => code !== null) ??
          null;
        const formulaCellsForRow = (row: typeof tableRows[number]): FormulaCell[] =>
          row.cells.flatMap((cell) =>
            cell.formulaCacheStatus === "not_formula" ? [] : [{
              sheetName: sheet.name,
              cellReference: cell.reference,
              formula: cell.formula,
              formulaCacheStatus: cell.formulaCacheStatus,
              formulaCacheType: cell.formulaCacheType,
              formulaCacheRaw: cell.formulaCacheRaw,
              cacheProvenance: cell.formulaCacheStatus === "cached_value"
                ? "stored_cached_result"
                : cell.formulaCacheStatus === "computed_same_sheet"
                  ? "computed_from_source_cells"
                  : null,
              rowStart: row.number,
              rowEnd: row.number,
            }],
          );
        for (const row of tableRows) {
          for (const cell of row.cells) {
            if (
              cell.formulaCacheStatus === "missing_cache" ||
              cell.formulaCacheStatus === "cached_empty" ||
              cell.formulaCacheStatus === "cached_error" ||
              cell.formulaCacheStatus === "unknown"
            ) {
              warnings.push(`Sheet "${sheet.name}" cell ${cell.reference} has formula "${cell.formula}" with formula cache status "${cell.formulaCacheStatus}"; recalculate and save the workbook in a spreadsheet application before using the result, and do not treat the missing or cached-empty result as zero or as project evidence.`);
            }
          }
        }
        const headerText = [...headers.entries()]
          .sort(([left], [right]) => left - right)
          .map(([column, label]) => `${columnLetters(column)}: ${label}`)
          .join(" | ");
        // A sheet title must be a title-like literal in a structurally separate
        // pre-table row, never the first label in an ordinary table header.
        const firstRow = tableRows[0];
        const firstCell = firstRow.cells[0];
        const repeatedMergedTitle = firstRow.cells.length > 1 && merges.some((merge) => {
          const [start, end] = merge.split(":");
          const startRow = Number(start?.match(/\d+$/)?.[0]);
          const endRow = Number(end?.match(/\d+$/)?.[0]);
          const startColumn = columnNumber(start ?? "");
          const endColumn = columnNumber(end ?? "");
          return start === firstCell.reference &&
            startRow === firstRow.number &&
            endRow === firstRow.number &&
            endColumn > startColumn &&
            firstRow.cells.every((cell) => {
              const column = columnNumber(cell.reference);
              return column >= startColumn &&
                column <= endColumn &&
                cell.textual &&
                !cell.formula &&
                cell.value.trim() === firstCell.value.trim();
            });
        });
        const hasExplicitTitleMetadata = firstRow.cells.length > 1 &&
          firstRow.cells.slice(1).every((cell) =>
            !cell.formula && (
              (cell.textual && TITLE_METADATA_VALUE_CUE.test(cell.value.trim())) ||
              (cell.dateFormat && Boolean(excelSerialToIsoDate(cell.value, date1904)))
            )
          );
        const titleCellCandidate =
          firstRow.cells.length === 1 || repeatedMergedTitle || hasExplicitTitleMetadata
            ? firstCell
            : undefined;
        const standaloneTitle =
          tableIndex === 0 &&
          titleCellCandidate !== undefined &&
          titleCellCandidate.textual &&
          !titleCellCandidate.formula &&
          SHEET_TITLE_CUE.test(titleCellCandidate.value) &&
          (
            hasExplicitTitleMetadata ||
            (tableRows.length === 1 && tables.length > 1) ||
            (
              tableRows.length >= 3 &&
              tableRows[1].cells.length > 1 &&
              tableRows[1].cells.every((cell) => cell.textual) &&
              tableRows[2].cells.some((cell) => !cell.textual)
            )
          )
            ? { row: firstRow, cell: titleCellCandidate }
            : undefined;
        const titleCell = tableRows
          .slice(0, headerCount)
          .flatMap((row) => row.cells.map((cell) => ({ row, cell })))
          .find(({ cell }) => cell.textual && !cell.formula && cell.value.trim());
        const titleCellText = titleCell
          ? `${columnLetters(columnNumber(titleCell.cell.reference) ?? 0) || "Cell"}: ${titleCell.cell.value}`
          : null;
        const sheetTitleText = standaloneTitle
          ? `${columnLetters(columnNumber(standaloneTitle.cell.reference) ?? 0) || "Cell"}: ${standaloneTitle.cell.value}`
          : null;
        if (!(sheet.name in sheetTitles) && standaloneTitle && sheetTitleText) {
          sheetTitles[sheet.name] = { text: sheetTitleText, cell: standaloneTitle.cell.reference };
        }
        const titleCellReferences: SourceCellReference[] =
          titleCell && titleCellText
            ? [{
                text: titleCellText,
                modelText: titleCellText,
                location: {
                  kind: "xlsx",
                  sheetName: sheet.name,
                  tableNumber: tableIndex,
                  rowStart: titleCell.row.number,
                  rowEnd: titleCell.row.number,
                  cellRangeStart: titleCell.cell.reference,
                  cellRangeEnd: titleCell.cell.reference,
                },
                cell: {
                  sheetName: sheet.name,
                  row: titleCell.row.number,
                  column: columnLetters(columnNumber(titleCell.cell.reference) ?? 0),
                  cell: titleCell.cell.reference,
                  label: null,
                  value: titleCell.cell.value,
                  rawValue: titleCell.cell.value,
                  dateIso: null,
                },
              }]
            : [];
        blocks.push({
          text: headerText,
          kind: "table-header",
          formulaCells: tableRows.slice(0, headerCount).flatMap(formulaCellsForRow),
          location: {
            kind: "xlsx",
            sheetName: sheet.name,
            tableNumber: tableIndex,
            rowStart: tableRows[0].number,
            rowEnd: tableRows[headerCount - 1].number,
            cellRangeStart: headerCells[0].reference,
            cellRangeEnd: headerCells[headerCells.length - 1].reference,
          },
          cellReferences: titleCellReferences,
          groupKey: `sheet:${sheet.name}:table:${tableIndex}`,
          sectionLabel: sheet.name,
        });
        for (const diagnostic of diagnoseTableAmbiguity(sheet.name, tableRows, headerCount, merges, headerLabels, headers)) {
          warnings.push(diagnostic);
        }
        const { driftRows, warning: driftWarning } = detectLayoutDriftRows(sheet.name, tableRows, headerCount, headers);
        if (driftWarning) warnings.push(driftWarning);

        for (const row of tableRows.slice(headerCount)) {
          const driftedRow = driftRows.has(row.number);
          const cells = row.cells.map((cell) => {
            const column = columnNumber(cell.reference);
            // A drifted row's column role is unprovable: the cell renders with
            // the column-letter prefix instead of the header label so the model
            // sees raw evidence, never an attribution the worker cannot prove.
            const label = driftedRow ? undefined : headers.get(column);
            const labelText = label ? `${label}: ` : `${columnLetters(column) || "Cell"}: `;
            // A date number format makes a cell a date serial only when it holds
            // a number (or nothing). Text in a date-formatted cell - an ISO date
            // string, a header label, a word - is literal content: it is never
            // converted and never reported as an invalid Excel serial.
            const dateSerialCell = cell.dateFormat && !(cell.textual && Boolean(cell.value.trim()));
            const isoDate = dateSerialCell && cell.value
              ? excelSerialToIsoDate(cell.value, date1904)
              : undefined;
            const invalidDate = dateSerialCell && cell.value && !isoDate;
            const formulaStatus = cell.formulaCacheStatus;
            const isFormula = formulaStatus !== "not_formula";
            const formulaCacheTag = isFormula ? `; formula cache: ${formulaStatus}` : "";
            const formulaValueText = formulaStatus === "missing_cache"
              ? " (no cached value)"
              : formulaStatus === "cached_empty"
                ? " (cached value: empty)"
                : formulaStatus === "computed_same_sheet"
                  ? ` (computed from source cells: ${cell.formulaCacheRaw === "" ? "blank" : cell.formulaCacheRaw}; not stored in the workbook)`
                  : formulaStatus === "cached_error"
                    ? ` (cached error: ${cell.formulaCacheRaw ?? cell.value ?? "unknown error"})`
                    : formulaStatus === "unknown"
                      ? " (formula cache status unknown)"
                      : formulaStatus === "cached_value"
                        ? ` (stored cached result: ${cell.value}; freshness not established)`
                        : "";
            const displayValue = percentFormattedDisplayValue(cell, isoDate) ?? cell.value;
            // Currency is stamped only on a non-empty numeric cell whose format
            // or monetary header settles it; date serials, text, and unresolved
            // formula caches are never given a currency they cannot prove. A
            // deterministically computed formula result is proven evidence and
            // carries the same currency its numeric literal would.
            const computedValueText = formulaStatus === "computed_same_sheet" ? cell.formulaCacheRaw ?? "" : cell.value;
            const currencyCode = !dateSerialCell &&
              computedValueText.trim() &&
              !cell.textual &&
              !(cell.numberFormat && isPercentNumberFormat(cell.numberFormat)) &&
              Number.isFinite(Number(computedValueText)) &&
              !["missing_cache", "cached_empty", "cached_error", "unknown"].includes(cell.formulaCacheStatus)
              ? detectCurrencyFromNumberFormat(cell.numberFormat) ??
                detectCurrencyFromCostHeader(label ?? "", tableCurrencyHint)
              : null;
            const currencyTag = currencyCode ? ` [currency: ${currencyCode}]` : "";
            // Keep raw values and format/cache annotations attached to their cell
            // in canonical row text below. Model-visible text stays compact, and
            // each full cell citation remains a verbatim substring of its chunk.
            const annotation = cell.numberFormat || isFormula
              ? ` [raw value: ${cell.value}; number format: ${cell.numberFormat ?? "none"}${isoDate ? `; ISO date: ${isoDate}` : invalidDate ? `; Needs Review: invalid Excel serial ${cell.value}` : dateSerialCell ? "; Needs Review: no cached date value" : ""}${formulaCacheTag}]`
              : "";
            const compactValue = cell.formula
              ? `${cell.formula}${formulaValueText}${formulaCacheTag}`
              : isoDate ?? displayValue;
            const compactFormat = dateSerialCell
              ? isoDate
                ? ""
                : ` [date format: ${cell.numberFormat ?? "unknown"}; Needs Review: ${invalidDate ? `invalid Excel serial ${cell.value}` : "no cached date value"}${formulaCacheTag}]`
              : cell.numberFormat && cell.numberFormat !== "General" && !cell.dateFormat
                ? ` [number format: ${cell.numberFormat}${formulaCacheTag}]`
                : isFormula
                  ? ` [formula cache: ${formulaStatus}]`
                  : "";
            const modelCellText = `${labelText}${compactValue}${compactFormat}${currencyTag}`;
            return {
              text: `${modelCellText}${annotation}`,
              modelText: modelCellText,
              annotation,
              sourceCell: {
                sheetName: sheet.name,
                row: row.number,
                column: columnLetters(column),
                cell: cell.reference,
                label: label ?? null,
                value: compactValue,
                rawValue: cell.value,
                dateIso: isoDate ?? null,
                numberFormat: cell.numberFormat ?? null,
                currencyHint: currencyCode,
              } satisfies ParsedSourceCell,
            };
          });
          const modelText = cells.map((cell) => cell.modelText).join(" | ");
          // Keep each complete cell reference contiguous in the canonical row
          // text so the publication boundary can verify every cited value.
          const text = cells.map((cell) => cell.text).join(" | ");
          const rowCells = cells.map((cell) => cell.sourceCell);
          // A key-value row declares a workbook subject only when its cue and
          // exactly one literal value share the row; multiple candidates or a
          // formula result are ambiguous evidence, not a scope declaration.
          const keyCell = row.cells[0];
          const subjectCells = row.cells.slice(1).filter(
            (cell) => cell.value.trim() || cell.formulaCacheStatus !== "not_formula",
          );
          const subjectCell = subjectCells.length === 1 &&
              subjectCells[0].textual &&
              !subjectCells[0].formula
            ? subjectCells[0]
            : undefined;
          const subjectValue = subjectCell?.value.trim();
          if (
            !driftedRow &&
            keyCell?.textual &&
            !keyCell.formula &&
            SUBJECT_KEY_CUE.test(keyCell.value) &&
            subjectCell &&
            subjectValue &&
            !workbookSubjects.some(
              (subject) =>
                subject.value === subjectValue && subject.sheetName === sheet.name,
            )
          ) {
            workbookSubjects.push({
              value: subjectValue,
              key: keyCell.value.trim(),
              sheetName: sheet.name,
              keyCell: keyCell.reference,
              valueCell: subjectCell.reference,
            });
          }
          if (
            !driftedRow &&
            keyCell?.textual &&
            !keyCell.formula &&
            REPORTING_CUTOFF_KEY_CUE.test(keyCell.value) &&
            subjectCells.length === 1 &&
            !subjectCells[0].formula
          ) {
            const cutoffCell = subjectCells[0];
            const cutoffSource = cells[row.cells.indexOf(cutoffCell)]?.sourceCell;
            const candidateIso = cutoffSource?.dateIso ??
              (cutoffCell.textual && isIsoDateLiteral(cutoffCell.value.trim())
                ? cutoffCell.value.trim()
                : null);
            if (
              candidateIso &&
              !workbookReportingCutoffs.some(
                (entry) => entry.dateIso === candidateIso && entry.sheetName === sheet.name,
              )
            ) {
              workbookReportingCutoffs.push({
                dateIso: candidateIso,
                key: keyCell.value.trim(),
                sheetName: sheet.name,
                keyCell: keyCell.reference,
                valueCell: cutoffCell.reference,
              });
            }
          }
          if (row.cells.some((cell) => cell.dateFormat)) {
            warnings.push(`Sheet "${sheet.name}" contains date-formatted raw values; recognized dates are normalized and invalid or unavailable values need review.`);
          }
          const rowLocation: ParsedSourceLocation = {
            kind: "xlsx",
            sheetName: sheet.name,
            tableNumber: tableIndex,
            rowStart: row.number,
            rowEnd: row.number,
            cellRangeStart: row.cells[0].reference,
            cellRangeEnd: row.cells[row.cells.length - 1].reference,
          };
          blocks.push({
            text,
            modelText,
            kind: "table-row",
            formulaCells: formulaCellsForRow(row),
            location: rowLocation,
            rowCells,
            cellReferences: row.cells.map((cell, cellIndex) => ({
              text: cells[cellIndex].text,
              modelText: cells[cellIndex].modelText,
              location: {
                ...rowLocation,
                cellRangeStart: cell.reference,
                cellRangeEnd: cell.reference,
              },
              cell: cells[cellIndex].sourceCell,
            })),
            groupKey: `sheet:${sheet.name}:table:${tableIndex}`,
            sectionLabel: sheet.name,
            ...(driftedRow ? { layoutDrift: true } : {}),
          });
        }
      }
    }

    const chunks = chunkSourceBlocks(blocks);
    if (!chunks.length) {
      return {
        ok: false,
        errorCode: "no_extractable_text",
        errorMessage: "No extractable text was found in the XLSX workbook.",
      };
    }

    return {
      ok: true,
      chunks,
      parserMetadata: {
        parser: "xlsx-zip-xml",
        parserVersion: PARSER_VERSION,
        fileName,
        sheetNames: sheets.map((sheet) => sheet.name),
        textLength: chunks.reduce((length, chunk) => length + chunk.chunkText.length, 0),
        warnings: [...new Set(warnings)],
        subjects: workbookSubjects,
        reportingCutoffs: workbookReportingCutoffs,
        sheetTitles,
      },
    };
  } catch (error) {
    if (error instanceof OfficePackageError) {
      return { ok: false, errorCode: error.code, errorMessage: error.message };
    }
    return {
      ok: false,
      errorCode: "xlsx_parse_failed",
      errorMessage:
        error instanceof Error
          ? error.message
          : "The XLSX workbook could not be parsed by the worker.",
    };
  }
}


async function readSharedStrings(zip: ZipTextReader, parser: DOMParser) {
  const xml = await zip.file("xl/sharedStrings.xml")?.async("text");
  if (!xml) return [];

  return Array.from(parseXml(xml, parser).getElementsByTagNameNS("*", "si")).map((item) =>
    Array.from(item.getElementsByTagNameNS("*", "t"))
      .map((textNode) => textNode.textContent ?? "")
      .join(""),
  );
}

async function readWorkbookNumberFormats(zip: ZipTextReader, parser: DOMParser) {
  const xml = await zip.file("xl/styles.xml")?.async("text");
  if (!xml) return [];
  const styles = parseXml(xml, parser);
  const customFormats = new Map(
    Array.from(styles.getElementsByTagNameNS("*", "numFmt")).map((format) => [
      format.getAttribute("numFmtId"),
      format.getAttribute("formatCode"),
    ]),
  );
  // Built-in formats that change how a raw value must be read. Dates drive
  // normalization; percent formats prove a stored fraction is a percentage;
  // the currency and accounting IDs carry the sheet's own currency evidence
  // (5-8 are dollars, 37-44 are thousands/accounting where only 42 and 44 add
  // a dollar sign). Every other built-in stays unrecognized so its number
  // format is never guessed from the display.
  const builtinFormats: Record<string, string> = {
    "5": "$#,##0_);($#,##0)",
    "6": "$#,##0_);[Red]($#,##0)",
    "7": "$#,##0.00_);($#,##0.00)",
    "8": "$#,##0.00_);[Red]($#,##0.00)",
    "9": "0%",
    "10": "0.00%",
    "14": "m/d/yy",
    "15": "d-mmm-yy",
    "16": "d-mmm",
    "17": "mmm-yy",
    "18": "h:mm AM/PM",
    "19": "h:mm:ss AM/PM",
    "20": "h:mm",
    "21": "h:mm:ss",
    "22": "m/d/yy h:mm",
    "37": "#,##0_);(#,##0)",
    "38": "#,##0_);[Red](#,##0)",
    "39": "#,##0.00_);(#,##0.00)",
    "40": "#,##0.00_);[Red](#,##0.00)",
    "41": "_(* #,##0_);_(* \\(#,##0\\);_(* \"-\"_);_(@_)",
    "42": "_(\"$\"* #,##0_);_(\"$\"* \\(#,##0\\);_(\"$\"* \"-\"_);_(@_)",
    "43": "_(* #,##0.00_);_(* \\(#,##0.00\\);_(* \"-\"??_);_(@_)",
    "44": "_(\"$\"* #,##0.00_);_(\"$\"* \\(#,##0.00\\);_(\"$\"* \"-\"??_);_(@_)",
  };
  return Array.from(styles.getElementsByTagNameNS("*", "cellXfs")[0]?.getElementsByTagNameNS("*", "xf") ?? [])
    .map((style) => {
      const id = style.getAttribute("numFmtId");
      const format = customFormats.get(id ?? "") ?? builtinFormats[id ?? ""];
      return {
        format,
        date: Boolean(format && /[yd]/i.test(format.replace(/"[^"]*"|\[[^\]]*\]/g, ""))),
      };
    });
}

// Currency evidence from a cell's number format. Rupiah runs first because
// `_-[$Rp-421]* #,##0.00_-` carries a literal `$` inside its bracket token;
// bracket tokens are stripped before the dollar test so they are never read as
// USD. Quoted literals stay in the scan (`_("Rp."* #,##0_)` is rupiah).
export function detectCurrencyFromNumberFormat(formatCode: string | undefined): string | null {
  if (!formatCode) return null;
  const code = formatCode.replace(/\\(.)/g, "$1");
  for (const token of code.match(/\[\$[^\]]*\]/g) ?? []) {
    if (/^\[\$(?:Rp|IDR)(?:-[^\]]*)?\]/i.test(token)) return "IDR";
    if (/^\[\$(?:USD|US\$|\$)(?:-[^\]]*)?\]/i.test(token)) return "USD";
    if (/^\[\$€(?:-[^\]]*)?\]/.test(token)) return "EUR";
    if (/^\[\$£(?:-[^\]]*)?\]/.test(token)) return "GBP";
  }
  const bare = code.replace(/\[[^\]]*\]/g, "");
  if (/(?:^|[^A-Za-z])Rp\.?(?![A-Za-z])/i.test(bare) || /\bIDR\b/i.test(bare)) return "IDR";
  if (/\$/.test(bare) || /\bUSD\b/i.test(bare)) return "USD";
  if (/€/.test(bare) || /\bEUR\b/i.test(bare)) return "EUR";
  if (/£/.test(bare) || /\bGBP\b/i.test(bare)) return "GBP";
  return null;
}

// A header that names a currency decides on its own. Otherwise a monetary
// column in a sheet whose formats settle one currency inherits it; a counting
// column ("Jumlah Komponen") never does, and a non-monetary header never does.
const MONETARY_COST_HEADER =
  /(?:harga\s+satuan|hps|harga\s+perkiraan\s+sendiri|nilai\s+kontrak|biaya|anggaran|pemasukan|pengeluaran|total\s+(?:harga|biaya|anggaran|nilai)|cost|budget|price|amount)/i;
const NON_MONETARY_COST_HEADER =
  /(?:jumlah\s+(?:komponen|item|unit|hari)|bobot|persen|%|qty|quantity|volume|durasi)/i;

export function detectCurrencyFromCostHeader(
  header: string,
  sheetCurrencyHint: string | null,
): string | null {
  const explicit = detectCurrencyFromNumberFormat(header);
  if (explicit) return explicit;
  if (!sheetCurrencyHint) return null;
  if (!MONETARY_COST_HEADER.test(header)) return null;
  if (NON_MONETARY_COST_HEADER.test(header)) return null;
  return sheetCurrencyHint;
}

// The sheet's own currency evidence is the single currency its number formats
// agree on; mixed or absent evidence leaves the hint null so nothing is guessed.
function detectSheetCurrencyHint(cells: WorkbookCell[]): string | null {
  const codes = new Set<string>();
  for (const cell of cells) {
    const code = detectCurrencyFromNumberFormat(cell.numberFormat);
    if (code) codes.add(code);
  }
  return codes.size === 1 ? [...codes][0] : null;
}

async function readWorkbookSheets(zip: ZipTextReader, parser: DOMParser) {
  const workbookXml = await zip.file("xl/workbook.xml")?.async("text");
  if (!workbookXml) throw new Error("The XLSX package is missing its workbook index.");

  const workbook = parseXml(workbookXml, parser);
  const relationshipXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("text");
  const pathsById = new Map<string, string>();
  if (relationshipXml) {
    const relationships = parseXml(relationshipXml, parser);
    for (const relationship of Array.from(
      relationships.getElementsByTagNameNS("*", "Relationship"),
    )) {
      const id = relationship.getAttribute("Id");
      const target = relationship.getAttribute("Target");
      if (id && target) {
        pathsById.set(
          id,
          posix.normalize(target.startsWith("/") ? target.slice(1) : posix.join("xl", target)),
        );
      }
    }
  }

  const sheets = Array.from(workbook.getElementsByTagNameNS("*", "sheet"))
    .map((sheet, index) => ({
      name: sheet.getAttribute("name") || `Sheet ${index + 1}`,
      path:
        pathsById.get(
          sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ??
          sheet.getAttributeNS("http://purl.oclc.org/ooxml/officeDocument/relationships", "id") ?? "",
        ) ??
        `xl/worksheets/sheet${index + 1}.xml`,
    }));
  const date1904 = ["1", "true"].includes(
    workbook.getElementsByTagNameNS("*", "workbookPr")[0]?.getAttribute("date1904")?.toLowerCase() ?? "",
  );
  return {
    sheets: sheets.length
      ? sheets
      : Object.keys(zip.files)
          .filter((path) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(path))
          .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))
          .map((path) => ({
            name: path.replace(/^xl\/worksheets\//i, "").replace(/\.xml$/i, ""),
            path,
          })),
    date1904,
  };
}

type SharedFormulaMaster = {
  formula: string;
  anchorCol: number;
  anchorRow: number;
  range: { startCol: number; endCol: number; startRow: number; endRow: number } | null;
};

function parseCellCoords(reference: string): { col: number; row: number } | null {
  const match = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(reference.trim());
  if (!match) return null;
  const col = columnNumber(match[1]);
  const row = Number(match[2]);
  return col > 0 && row > 0 ? { col, row } : null;
}

function parseSharedFormulaRange(ref: string | null): SharedFormulaMaster["range"] {
  if (!ref) return null;
  const parts = ref.trim().split(":");
  const start = parseCellCoords(parts[0] ?? "");
  const end = parseCellCoords(parts[1] ?? parts[0] ?? "");
  if (!start || !end) return null;
  return {
    startCol: Math.min(start.col, end.col),
    endCol: Math.max(start.col, end.col),
    startRow: Math.min(start.row, end.row),
    endRow: Math.max(start.row, end.row),
  };
}

function collectSharedFormulaMasters(document: ReturnType<typeof parseXml>): Map<string, SharedFormulaMaster> {
  const masters = new Map<string, SharedFormulaMaster>();
  for (const cell of Array.from(document.getElementsByTagNameNS("*", "c"))) {
    const formulaNode = cell.getElementsByTagNameNS("*", "f")[0] ?? null;
    if (!formulaNode || formulaNode.getAttribute("t") !== "shared") continue;
    const si = formulaNode.getAttribute("si");
    const formula = (formulaNode.textContent ?? "").trim();
    if (!si || !formula) continue;
    const coords = parseCellCoords(cell.getAttribute("r") ?? "");
    if (!coords) continue;
    masters.set(si, {
      formula,
      anchorCol: coords.col,
      anchorRow: coords.row,
      range: parseSharedFormulaRange(formulaNode.getAttribute("ref")),
    });
  }
  return masters;
}

function translateSharedFormula(master: SharedFormulaMaster, targetRef: string): string {
  const target = parseCellCoords(targetRef);
  if (!target) return "";
  if (
    master.range &&
    (target.col < master.range.startCol ||
      target.col > master.range.endCol ||
      target.row < master.range.startRow ||
      target.row > master.range.endRow)
  ) {
    return "";
  }
  const colDelta = target.col - master.anchorCol;
  const rowDelta = target.row - master.anchorRow;
  if (colDelta === 0 && rowDelta === 0) return master.formula;

  let outOfBounds = false;
  const translated = master.formula.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|(?:^|[^A-Z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Z0-9_(!])/gi,
    (
      match,
      colAbs: string | undefined,
      colText: string | undefined,
      rowAbs: string | undefined,
      rowText: string | undefined,
    ) => {
      if (!colText || !rowText) return match;
      const prefixLength =
        match.length - (colAbs?.length ?? 0) - colText.length - (rowAbs?.length ?? 0) - rowText.length;
      const prefix = prefixLength > 0 ? match.slice(0, prefixLength) : "";
      const baseCol = columnNumber(colText);
      const baseRow = Number(rowText);
      const nextCol = colAbs ? baseCol : baseCol + colDelta;
      const nextRow = rowAbs ? baseRow : baseRow + rowDelta;
      if (nextCol < 1 || nextCol > 16384 || nextRow < 1 || nextRow > 1_048_576) {
        outOfBounds = true;
        return match;
      }
      return `${prefix}${colAbs ?? ""}${columnLetters(nextCol)}${rowAbs ?? ""}${nextRow}`;
    },
  );
  return outOfBounds ? "" : translated;
}

function readWorkbookCell(
  cell: Element,
  sharedStrings: string[],
  numberFormats: Array<{ format?: string; date: boolean }>,
  sharedFormulas: Map<string, SharedFormulaMaster> = new Map(),
): WorkbookCell {
  const reference = cell.getAttribute("r") ?? "";
  const type = cell.getAttribute("t");
  const valueNode = cell.getElementsByTagNameNS("*", "v")[0] ?? null;
  const rawValue = valueNode?.textContent ?? "";
  const formulaNode = cell.getElementsByTagNameNS("*", "f")[0] ?? null;
  let formula = formulaNode?.textContent ?? "";
  if (!formula.trim() && formulaNode?.getAttribute("t") === "shared") {
    const si = formulaNode.getAttribute("si");
    const master = si ? sharedFormulas.get(si) : undefined;
    if (master) {
      formula = translateSharedFormula(master, reference);
    }
  }
  const value = type === "s" ? sharedStrings[Number(rawValue)] ?? ""
    : type === "inlineStr" ? elementText(cell, "t")
    : type === "b" ? rawValue === "1" ? "TRUE" : "FALSE"
    : rawValue;
  const format = numberFormats[Number(cell.getAttribute("s"))];
  const formulaCache = classifyFormulaCache(Boolean(formulaNode), type, valueNode, rawValue);
  return {
    reference,
    value,
    formula,
    numberFormat: format?.format,
    dateFormat: format?.date ?? false,
    textual: ["s", "inlineStr", "str"].includes(type ?? "") || type === "b",
    ...formulaCache,
  };
}

// Conservative deterministic ambiguity diagnostics. One indicator alone does not
// force an LLM call; the parser keeps the raw block and flags the group so the
// bounded group-extraction path may treat it as a candidate interpretation only.
type AmbiguityReason =
  | "multi_row_header"
  | "merged_header"
  | "key_value_shape"
  | "date_period_columns"
  | "duplicate_header"
  | "non_square_header"
  | "unresolved_formula_columns"
  | "inconsistent_cell_types";

const AMBIGUITY_PERIOD_PATTERN = /\b(?:week|month|quarter|period|w\d+|m\d+|q\d+|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/i;
const NARRATIVE_COLUMN_WORDS = /\b(?:completed|plan|work|summary|description|action|issue|blocker|notes?|deliverable|evidence|decision|support)\b/i;
const ISO_DATE_OR_TIMESTAMP_LITERAL = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/;
const GANTT_MARKER_VALUE = /^(?:1|0|1\.0|0\.0|■|▪|█|x|✓)$/iu;

// Deterministic PMO layouts that a plain multi-table scan misreads as
// ambiguous: a Gantt/workplan sheet (task, start/finish, duration, and PIC
// columns beside a merged month/week calendar grid) and a RAB/BoQ cost sheet
// (cost headers such as Qty/Harga Satuan/Jumlah, merged section banners,
// grouped subtotals, and TOTAL rows). When a table matches one of these
// patterns its structure is provable, so pattern-owned traits — marker and
// status text inside calendar columns, a TOTAL label in an otherwise numeric
// column, repeated cost headers in separate pricing blocks, a headerless
// computed or annotation column — are normalized before the candidate
// ambiguity indicators fire. Cell values are never invented or rewritten:
// normalization only stops structural traits from being read as ambiguity.
// Tables that match no pattern keep every existing trigger (fail closed).
const GANTT_TASK_CUE = /\b(?:task|activity|aktivitas|kegiatan|deliverable|wbs|pic|penanggung|start|finish|mulai|selesai|due|duration|durasi|status|milestone|target|timeline|pekerjaan|work)\b/i;
const RAB_MONEY_CUE = /\b(?:harga|price|rate|jumlah|total|subtotal|sub\s*-?total|biaya|cost|amount|hps|anggaran|budget|nilai|pemasukan|pengeluaran|pendapatan|tarif|rab|boq|usd|idr)\b/i;
const RAB_QTY_CUE = /\b(?:qty|vol|kuantitas|volume|quantity|jml)\b/i;
const RAB_UNIT_CUE = /\b(?:satuan|unit)\b/i;
const RAB_ITEM_CUE = /\b(?:nama|item|uraian|deskripsi|description|spec|spesifikasi|barang|paket|kegiatan|aktivitas|material|komponen|hardware|keterangan)\b/i;
const RAB_TOTAL_ROW_CUE = /^(?:grand\s+total|sub\s*-?total|jumlah|total)(?:\s+\S+){0,3}$/i;
const RAB_REPEATED_STRUCTURE_CUE = /\b(?:harga|price|total|jumlah|biaya|qty|kuantitas|vol|satuan|unit|link|referensi|reference|url|lampiran|attachment|catatan|note|keterangan|status|tambahan|alternatif|terbaru|ongkir)\b/i;

function isDateLikeCell(cell: WorkbookCell): boolean {
  if (!cell.textual && cell.dateFormat) return true;
  if (cell.textual && ISO_DATE_OR_TIMESTAMP_LITERAL.test(cell.value.trim())) return true;
  return false;
}

function isPlainNonDateTextCell(cell: WorkbookCell): boolean {
  return Boolean(cell.value.trim()) && cell.textual && !cell.dateFormat && !ISO_DATE_OR_TIMESTAMP_LITERAL.test(cell.value.trim());
}

// Formula cache problems remain review diagnostics, not candidate triggers.
const AMBIGUITY_TRIGGER_REASONS: Partial<Record<AmbiguityReason, true>> = {
  multi_row_header: true,
  key_value_shape: true,
  date_period_columns: true,
  duplicate_header: true,
  non_square_header: true,
  inconsistent_cell_types: true,
};

function diagnoseTableAmbiguity(
  sheetName: string,
  tableRows: { number: number; cells: WorkbookCell[] }[],
  headerCount: number,
  merges: string[],
  headerLabels: string[],
  headers: Map<number, string> = new Map(),
): string[] {
  const reasons = new Set<AmbiguityReason>();
  const headerRows = tableRows.slice(0, headerCount);
  const dataRows = tableRows.slice(headerCount);
  const headerColumns = new Set<number>();
  for (const row of headerRows) {
    for (const cell of row.cells) {
      const column = columnNumber(cell.reference);
      if (column) headerColumns.add(column);
    }
  }
  const dataColumns = new Set<number>();
  for (const row of dataRows) {
    for (const cell of row.cells) {
      const column = columnNumber(cell.reference);
      if (column) dataColumns.add(column);
    }
  }
  const allColumns = new Set([...headerColumns, ...dataColumns]);
  const sortedAllColumns = [...allColumns].sort((a, b) => a - b);

  // Deterministic PMO pattern recognition, run before any ambiguity reason is
  // decided. A merged banner row is a section divider (or a Gantt month band):
  // one text cell merged across the table width, optionally with short
  // trailing labels. A total row is a subtotal/total record under a cost
  // header. Neither is a data record, so neither contributes column-role or
  // type evidence.
  const isMergedBannerRow = (row: { cells: WorkbookCell[] }): boolean => {
    const nonEmpty = row.cells.filter((cell) => cell.value.trim());
    if (!nonEmpty.length) return false;
    let anchors = 0;
    for (const cell of nonEmpty) {
      if (cell.formula || !cell.textual) return false;
      const merge = merges.find((candidate) => candidate.split(":")[0] === cell.reference);
      const startColumn = columnNumber(merge?.split(":")[0] ?? "");
      const endColumn = columnNumber(merge?.split(":")[1] ?? "");
      if (startColumn !== null && endColumn !== null && endColumn > startColumn) {
        anchors += 1;
        continue;
      }
      // A short trailing label beside the band anchors (a Gantt month band's
      // "MILESTONE / TARGET") keeps the row a divider; longer free text or a
      // bare value does not.
      if (cell.value.trim().length > 40) return false;
    }
    return anchors >= 1;
  };
  const bannerRowNumbers = new Set(
    dataRows.filter((row) => isMergedBannerRow(row)).map((row) => row.number),
  );
  const rowHasNumericEvidence = (row: { cells: WorkbookCell[] }): boolean =>
    row.cells.some((cell) =>
      (Boolean(cell.formula) && cell.formulaCacheStatus === "cached_value") ||
      (!cell.textual && Boolean(cell.value.trim()) && Number.isFinite(Number(cell.value))),
    );
  const totalRowNumbers = new Set(
    dataRows
      .filter((row) =>
        row.cells.some((cell) => RAB_TOTAL_ROW_CUE.test(cell.value.trim())) &&
        rowHasNumericEvidence(row),
      )
      .map((row) => row.number),
  );
  // Section divider rows are computed after the pattern flags below (they need
  // the RAB proof); see sectionRowNumbers next to the pattern flags.
  // A block whose every row is a merged divider (title, subtitle, month band)
  // holds no records: there is no row/column mapping to misattribute, so the
  // ambiguity diagnostics have nothing to protect and are skipped.
  if (
    dataRows.length > 0 &&
    dataRows.every((row) => bannerRowNumbers.has(row.number))
  ) {
    return [];
  }
  const mergeCovers = (reference: string, merge: string) => {
    const [start, end] = merge.split(":");
    const referenceColumn = columnNumber(reference);
    const startColumn = columnNumber(start ?? "");
    const endColumn = columnNumber(end ?? "");
    const referenceRow = Number(reference.match(/\d+$/)?.[0]);
    const startRow = Number(start?.match(/\d+$/)?.[0]);
    const endRow = Number(end?.match(/\d+$/)?.[0]);
    return referenceColumn !== null &&
      startColumn !== null &&
      endColumn !== null &&
      referenceRow >= startRow &&
      referenceRow <= endRow &&
      referenceColumn >= Math.min(startColumn, endColumn) &&
      referenceColumn <= Math.max(startColumn, endColumn);
  };
  const headerIsSingleMergedBanner =
    headerRows.length === 1 &&
    (headerColumns.size === 1 ||
      (headerRows[0].cells.length > 1 &&
        new Set(headerRows[0].cells.map((cell) => cell.value.trim().toLocaleLowerCase()).filter(Boolean)).size === 1 &&
        headerRows[0].cells.every((cell) => merges.some((merge) => mergeCovers(cell.reference, merge)))));

  const isBannerOverTwoColKeyValue =
    headerIsSingleMergedBanner &&
    dataColumns.size === 2 &&
    dataRows.length > 0 &&
    dataRows.length <= 15 &&
    dataRows.every((row) => {
      const firstCell = row.cells.find((cell) => columnNumber(cell.reference) === sortedAllColumns[0]);
      return Boolean(firstCell && isPlainNonDateTextCell(firstCell));
    });

  const firstColLabels = sortedAllColumns.length === 2
    ? [
        ...(headerRows.length === 1 && headerColumns.size === 2 ? headerRows : []),
        ...dataRows,
      ].map((row) => row.cells.find((cell) => columnNumber(cell.reference) === sortedAllColumns[0]))
    : [];
  const isTwoColKeyValueBlock =
    sortedAllColumns.length === 2 &&
    dataRows.length > 0 &&
    tableRows.length <= 15 &&
    firstColLabels.every((cell) => Boolean(cell && isPlainNonDateTextCell(cell))) &&
    new Set(firstColLabels.map((cell) => cell!.value.trim().toLocaleLowerCase())).size === firstColLabels.length;

  // PMO pattern flags (see the pattern constants above): a RAB/BoQ cost table
  // and a Gantt/timeline table. Recognized patterns own the structural traits
  // their layouts legitimately contain, so those traits stop being read as
  // ambiguity below. Unrecognized tables keep every trigger.
  const distinctHeaderLabels = new Set(
    headerLabels.map((label) => label.trim()).filter(Boolean),
  );
  const headerCueCount = (pattern: RegExp): number =>
    [...distinctHeaderLabels].filter((label) => pattern.test(label)).length;
  const numericDominantColumnCount = (columns: Iterable<number>): number => {
    let count = 0;
    for (const column of columns) {
      const values = dataRows.flatMap((row) =>
        row.cells.filter((cell) =>
          columnNumber(cell.reference) === column &&
          Boolean(cell.value.trim()) &&
          !["missing_cache", "cached_empty", "cached_error", "unknown"].includes(cell.formulaCacheStatus),
        ),
      );
      const numeric = values.filter((cell) => !cell.textual && Number.isFinite(Number(cell.value)));
      if (values.length >= 3 && numeric.length / values.length >= 0.8) count += 1;
    }
    return count;
  };
  const headerDrivenRabTable =
    headerCueCount(RAB_MONEY_CUE) >= 1 &&
    headerCueCount(RAB_QTY_CUE) + headerCueCount(RAB_UNIT_CUE) + headerCueCount(RAB_ITEM_CUE) >= 1;
  const headerlessRabTable =
    headerIsSingleMergedBanner &&
    headers.size >= 6 &&
    dataRows.filter((row) => bannerRowNumbers.has(row.number)).length >= 2 &&
    numericDominantColumnCount(dataColumns) >= 2;
  const isRabCostTable = headerDrivenRabTable || headerlessRabTable;
  // Section divider rows in a recognized RAB/BoQ table: the layout also drops
  // unmerged section rows (a group name with a side note) between item groups.
  // A record row carries quantity/price numbers; a row with no numeric or
  // formula cell at all is a divider, so its text in an otherwise numeric
  // column is not a type conflict. Values stay raw evidence either way.
  const sectionRowNumbers = new Set(
    isRabCostTable
      ? dataRows
        .filter((row) =>
          !rowHasNumericEvidence(row) &&
          row.cells.some((cell) => cell.textual && Boolean(cell.value.trim())),
        )
        .map((row) => row.number)
      : [],
  );
  // Calendar grid columns: headers are date serials, ISO dates, or week/period
  // labels, at least three of them contiguous. Beside task/schedule columns
  // this is a Gantt grid whose cells carry positional schedule evidence
  // (markers, guarded blanks, status words) rather than typed field values.
  const calendarHeaderColumns = new Set<number>();
  if (headers.size) {
    for (const [column, label] of headers) {
      const trimmed = label.trim();
      if (!trimmed || column <= 0) continue;
      if (ISO_DATE_OR_TIMESTAMP_LITERAL.test(trimmed) || WEEK_HEADER_LABEL.test(trimmed)) {
        calendarHeaderColumns.add(column);
        continue;
      }
      const serial = Number(trimmed);
      if (Number.isInteger(serial) && serial >= 36526 && serial <= 73050) {
        calendarHeaderColumns.add(column);
      }
    }
  }
  const calendarRun = (() => {
    const sorted = [...calendarHeaderColumns].sort((a, b) => a - b);
    let longest = 0;
    let run = 0;
    for (let index = 0; index < sorted.length; index += 1) {
      run = index > 0 && sorted[index] === sorted[index - 1] + 1 ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    return longest;
  })();
  const isGanttTable =
    calendarRun >= 3 &&
    headerCueCount(GANTT_TASK_CUE) >= 2;
  const moneyCueColumns = new Set(
    isRabCostTable
      ? [...headers.entries()]
        .filter(([column, label]) => column > 0 && RAB_MONEY_CUE.test(label.trim()))
        .map(([column]) => column)
      : [],
  );

  if (headerCount > 1) {
    const firstColumns = new Set(headerRows[0].cells.map((cell) => columnNumber(cell.reference)).filter(Boolean));
    const isTwoRowPeriodBand = headerCount === 2 && (() => {
      const secondColumns = new Set(headerRows[1].cells.map((cell) => columnNumber(cell.reference)).filter(Boolean));
      const secondSubsetDate =
        [...secondColumns].every((col) => firstColumns.has(col)) &&
        headerRows[1].cells.every((cell) => isDateLikeCell(cell));
      if (secondSubsetDate) return true;
      const secondCellByCol = new Map(
        headerRows[1].cells.map((cell) => [columnNumber(cell.reference), cell]),
      );
      return (
        [...firstColumns].every((col) => secondColumns.has(col)) &&
        headerRows[0].cells.length > 0 &&
        headerRows[0].cells.every((cell) => {
          const text = cell.value.trim();
          const col = columnNumber(cell.reference);
          const second = col ? secondCellByCol.get(col) : undefined;
          const serialNum = second && !second.textual ? Number(second.value) : NaN;
          const secondIsDateOrSerial = Boolean(
            second && (isDateLikeCell(second) || (Number.isInteger(serialNum) && serialNum >= 36526 && serialNum <= 73050)),
          );
          return (
            text.length > 0 &&
            text.length <= 20 &&
            AMBIGUITY_PERIOD_PATTERN.test(text) &&
            secondIsDateOrSerial
          );
        })
      );
    })();
    if (!isTwoRowPeriodBand && headerRows.slice(1).some((row) => {
      const columns = new Set(row.cells.map((cell) => columnNumber(cell.reference)));
      return columns.size !== firstColumns.size || [...columns].some((column) => !firstColumns.has(column));
    })) reasons.add("multi_row_header");
  }
  if (merges.length && headerRows.some((row) => row.cells.some((cell) =>
    merges.some((merge) => merge.split(":")[0] === cell.reference),
  ))) reasons.add("merged_header");
  const isSingleColTextOnly =
    allColumns.size === 1 &&
    dataRows.every((row) => row.cells.every((cell) => cell.textual && !cell.dateFormat));
  if (!isSingleColTextOnly && dataRows.length && dataRows.every((row) => row.cells.length <= 1)) {
    reasons.add("key_value_shape");
  }
  const periodHeaderEntries = (headers.size
    ? [...headers.entries()]
    : headerLabels.map((label, idx): [number, string] => [-(idx + 1), label]))
    .map(([col, label]) => [col, label.trim()] as const)
    .filter(
      ([, label]) =>
        label.length <= 20 &&
        !NARRATIVE_COLUMN_WORDS.test(label) &&
        AMBIGUITY_PERIOD_PATTERN.test(label),
    );
  const uniquePeriodHeaders = new Set(
    periodHeaderEntries.map(([, label]) => label.toLocaleLowerCase()),
  );
  const periodColumnNumbers = new Set(
    periodHeaderEntries.map(([col]) => col).filter((col) => col > 0),
  );
  const pureGanttPeriodColumns =
    periodColumnNumbers.size > 0 &&
    dataRows.every((row) =>
      row.cells.every((cell) => {
        const col = columnNumber(cell.reference);
        if (!col || !periodColumnNumbers.has(col)) return true;
        if (["missing_cache", "cached_empty", "cached_error", "unknown"].includes(cell.formulaCacheStatus)) {
          return true;
        }
        const trimmed = cell.value.trim();
        return !trimmed || GANTT_MARKER_VALUE.test(trimmed);
      }),
    );
  if (dataRows.length > 0 && uniquePeriodHeaders.size > 1 && !pureGanttPeriodColumns && !isGanttTable) {
    reasons.add("date_period_columns");
  }
  for (const row of headerRows) {
    const referencesByLabel = new Map<string, string[]>();
    for (const cell of row.cells) {
      const label = cell.value.trim().toLocaleLowerCase();
      if (!label) continue;
      const references = referencesByLabel.get(label) ?? [];
      references.push(cell.reference);
      referencesByLabel.set(label, references);
    }
    const duplicated = [...referencesByLabel.entries()].some(
      ([label, references]) =>
        references.length > 1 &&
        // One merged header legitimately repeats the same value across its own
        // range; repeating it in unrelated columns is an ambiguous mapping.
        !merges.some((merge) => references.every((reference) => mergeCovers(reference, merge))) &&
        // A RAB/BoQ workbook legitimately repeats cost-structure headers across
        // separate pricing blocks (main list vs revised quotation); the cells
        // keep their exact column-letter citations, so the mapping stays
        // provable. Repeating non-structure labels still triggers.
        !(isRabCostTable && RAB_REPEATED_STRUCTURE_CUE.test(label)),
    );
    if (duplicated) {
      reasons.add("duplicate_header");
      break;
    }
  }
  if (!isBannerOverTwoColKeyValue && headerColumns.size > 0 && dataColumns.size > 0 && ![...dataColumns].every((column) => headerColumns.has(column))) {
    const extraColumns = [...dataColumns].filter((column) => !headerColumns.has(column)).sort((a, b) => a - b);
    const headerMaxColumn = Math.max(...headerColumns);
    // A narrow annotation/computed band just past the header's last column is
    // a deterministic PMO trait: cells there render under their column letter,
    // so no label can be misattributed. It is exempt only when it stays narrow
    // and either holds computed formula results or is sparse - a second dense
    // table squeezed beside the first still triggers.
    const extraIsNarrowBand = extraColumns.length <= 3 &&
      extraColumns.every((column) => column <= headerMaxColumn + 2);
    const extraCells = extraIsNarrowBand
      ? extraColumns.map((column) =>
        dataRows
          .filter((row) => !bannerRowNumbers.has(row.number))
          .flatMap((row) => row.cells.filter((cell) => columnNumber(cell.reference) === column)),
      )
      : [];
    const extraAllFormulaCached = extraCells.every((cells) =>
      cells.every((cell) =>
        ["cached_value", "cached_empty", "computed_same_sheet"].includes(cell.formulaCacheStatus),
      ),
    );
    const extraPopulated = extraCells.flat().filter((cell) => Boolean(cell.value.trim()));
    const extraIsSparse =
      extraPopulated.length > 0 &&
      extraPopulated.length < dataRows.length &&
      extraPopulated.length / dataRows.length <= 0.3;
    const annotationBand = extraIsNarrowBand && (extraAllFormulaCached || extraIsSparse);
    if (
      !annotationBand &&
      !(headerIsSingleMergedBanner && isRabCostTable && headers.size >= 6)
    ) {
      reasons.add("non_square_header");
    }
  }
  const skipValueColumnTypeCheck = (isTwoColKeyValueBlock || isBannerOverTwoColKeyValue) ? sortedAllColumns[1] : null;
  const dataTypesByColumn = new Map<number, Set<string>>();
  const dateFormattedColumn = new Map<number, boolean>();
  for (const row of dataRows) {
    // Merged divider rows, section divider rows, and TOTAL rows are not
    // records: divider text or a total label landing in a numeric column is
    // the layout's own trait, not a type conflict.
    if (bannerRowNumbers.has(row.number) || totalRowNumbers.has(row.number) || sectionRowNumbers.has(row.number)) continue;
    for (const cell of row.cells) {
      if (["missing_cache", "cached_empty", "cached_error", "unknown"].includes(cell.formulaCacheStatus)) continue;
      // A proven-blank computed result carries no type evidence, exactly like
      // the unresolved cache it was derived from; a computed value types like
      // a stored cached result.
      if (cell.formulaCacheStatus === "computed_same_sheet" && !(cell.formulaCacheRaw ?? "").trim()) continue;
      const column = columnNumber(cell.reference);
      if (!column || column === skipValueColumnTypeCheck) continue;
      // Calendar columns in a recognized Gantt grid and cost columns in a
      // recognized RAB/BoQ table legitimately hold mixed marker/status/price
      // content; their column role is declared and the cell values stay raw.
      if (calendarHeaderColumns.has(column) || moneyCueColumns.has(column)) continue;
      const type = isDateLikeCell(cell)
        ? "date"
        : cell.formulaCacheStatus === "cached_value" || cell.formulaCacheStatus === "computed_same_sheet"
          ? cell.formulaCacheType ?? "unknown"
          : cell.textual ? "text" : "number";
      const types = dataTypesByColumn.get(column) ?? new Set<string>();
      types.add(type);
      dataTypesByColumn.set(column, types);
      const prevDateFmt = dateFormattedColumn.get(column);
      dateFormattedColumn.set(column, (prevDateFmt ?? true) && Boolean(cell.dateFormat));
    }
  }
  const hasMixedTypes = [...dataTypesByColumn.entries()].some(([column, types]) => {
    if (types.size <= 1) return false;
    // Date-formatted / date-labelled columns that contain literal placeholder/name
    // text on inactive rows (e.g., "Due Date" mixing ISO dates with owner text)
    // still get rejected by date-validation gates rather than becoming numeric.
    const label = headers.get(column) ?? "";
    const onlyDateAndText = types.size === 2 && types.has("date") && types.has("text");
    if (onlyDateAndText && (dateFormattedColumn.get(column) || /\b(?:date|due|cut[\s-]?off|finish|start|target|tanggal)\b/i.test(label))) {
      return false;
    }
    return true;
  });
  if (hasMixedTypes) reasons.add("inconsistent_cell_types");
  const unresolvedColumns = new Set<number>();
  for (const row of dataRows) {
    for (const cell of row.cells) {
      if (["missing_cache", "cached_empty", "cached_error", "unknown"].includes(cell.formulaCacheStatus)) {
        const column = columnNumber(cell.reference);
        if (column) unresolvedColumns.add(column);
      }
    }
  }
  if (unresolvedColumns.size) reasons.add("unresolved_formula_columns");

  if (!reasons.size) return [];
  const rowStart = tableRows[0].number;
  const rowEnd = tableRows[tableRows.length - 1].number;
  const cellRangeStart = tableRows[0].cells[0]?.reference ?? "";
  const cellRangeEnd = tableRows[tableRows.length - 1].cells[tableRows[tableRows.length - 1].cells.length - 1]?.reference ?? "";
  const triggers = [...reasons].filter((reason) => AMBIGUITY_TRIGGER_REASONS[reason] === true);
  if (!triggers.length) return [];
  return [`Sheet "${sheetName}" table rows ${rowStart}-${rowEnd} (${cellRangeStart}-${cellRangeEnd}) has candidate ambiguity indicators: ${triggers.join(", ")}; row/column mapping is kept as raw evidence and may need a candidate interpretation review.`];
}

// Layout drift: a table can declare one header and then stop following it. A
// real procurement workbook drifted mid-table, so prices landed in text
// columns (Satuan, Spesifikasi) while the header kept claiming those columns
// were units and specifications. A drifted row's column role is unprovable:
// rendering it with header labels would feed the model an attribution the
// worker cannot prove, and every extraction group on that table fails closed.
// Instead, drifted rows are detected per row and rendered without column-role
// labels - their values stay visible as raw, unattributed evidence and a
// layout_drift warning surfaces the table for review. Detection is
// conservative: the column-class profile is anchored on the data rows closest
// to the header (the rows the header was written for), a labelled column whose
// anchor cells hold no non-empty value is a wildcard, unresolved formula
// caches are skipped the way ambiguity diagnostics skip them, and an anchor
// that cannot agree with its own profile disables detection for the table.
const LAYOUT_DRIFT_ANCHOR_ROWS = 3;
const LAYOUT_DRIFT_MIN_DATA_ROWS = 3;
const LAYOUT_DRIFT_MIN_PROFILED_COLUMNS = 2;
const LAYOUT_DRIFT_MIN_CONFLICTS = 2;
// A currency/percent/thousands-formatted number inside a text-profiled column
// is the strongest drift signature (a price in a unit or specification column).
const CURRENCY_LIKE_NUMBER_FORMAT = /(?:rp|idr|usd|eur|sgd|myr|[$€£%])|#,##/i;

type LayoutDriftCellClass = "empty" | "text" | "number" | "date";

function layoutDriftCellClass(cell: WorkbookCell): LayoutDriftCellClass {
  if (
    cell.formulaCacheStatus === "cached_error" ||
    cell.formulaCacheType === "error" ||
    ["missing_cache", "cached_empty", "unknown"].includes(cell.formulaCacheStatus)
  ) return "empty";
  if (cell.dateFormat) return "date";
  if (cell.formulaCacheStatus === "cached_value") {
    if (cell.formulaCacheType === "number") return "number";
    return cell.formulaCacheType === "string" || cell.formulaCacheType === "boolean" ? "text" : "empty";
  }
  if (!cell.value.trim()) return "empty";
  return cell.textual ? "text" : "number";
}

function layoutDriftConflictScore(
  cells: WorkbookCell[],
  profile: Map<number, LayoutDriftCellClass>,
): number {
  let score = 0;
  for (const cell of cells) {
    const column = columnNumber(cell.reference);
    if (!column) continue;
    const expected = profile.get(column);
    if (!expected) continue;
    const actual = layoutDriftCellClass(cell);
    if (actual === "empty" || actual === expected) continue;
    // Calendar structure is not column-role evidence: week/Gantt columns
    // legitimately mix dates, notes, and empty cells, and a wrong date claim
    // is already refused fail-closed by the record-date gates. Date-profiled
    // columns are wildcards and date-valued cells never conflict.
    if (actual === "date" || expected === "date") continue;
    score += actual === "number" &&
      expected === "text" &&
      CURRENCY_LIKE_NUMBER_FORMAT.test(cell.numberFormat ?? "")
      ? 2
      : 1;
  }
  return score;
}

function detectLayoutDriftRows(
  sheetName: string,
  tableRows: { number: number; cells: WorkbookCell[] }[],
  headerCount: number,
  headers: Map<number, string>,
): { driftRows: Set<number>; warning: string | null } {
  const driftRows = new Set<number>();
  if (headers.size < LAYOUT_DRIFT_MIN_PROFILED_COLUMNS) return { driftRows, warning: null };
  // A title banner repeated across every column declares no per-column roles
  // (a real Gantt title row labels A1:DI1 with one project title), so no row
  // can drift against it - ordinary grid variety would be flagged instead.
  // Ambiguity diagnostics already surface such headers for review.
  if (new Set(headers.values()).size < 2) return { driftRows, warning: null };
  const dataRows = tableRows.slice(headerCount);
  if (dataRows.length < LAYOUT_DRIFT_MIN_DATA_ROWS) return { driftRows, warning: null };

  // Profile: per labelled column, the modal cell class across the anchor rows;
  // ties resolve toward the class encountered first, i.e. the row closest to
  // the header. Only labelled columns are profiled - the declared layout is
  // exactly what the header claims, and cells in unlabelled columns carry no
  // column role to protect in the first place.
  const anchorRows = dataRows.slice(0, Math.min(LAYOUT_DRIFT_ANCHOR_ROWS, dataRows.length));
  const classVotes = new Map<number, Map<LayoutDriftCellClass, number>>();
  for (const row of anchorRows) {
    for (const cell of row.cells) {
      const column = columnNumber(cell.reference);
      if (!column || !headers.has(column)) continue;
      const value = layoutDriftCellClass(cell);
      if (value === "empty") continue;
      const votes = classVotes.get(column) ?? new Map<LayoutDriftCellClass, number>();
      votes.set(value, (votes.get(value) ?? 0) + 1);
      classVotes.set(column, votes);
    }
  }
  const profile = new Map<number, LayoutDriftCellClass>();
  for (const [column, votes] of classVotes) {
    let best: LayoutDriftCellClass | undefined;
    let bestCount = 0;
    for (const [value, count] of votes) {
      if (count > bestCount) {
        best = value;
        bestCount = count;
      }
    }
    if (best) profile.set(column, best);
  }
  if (profile.size < LAYOUT_DRIFT_MIN_PROFILED_COLUMNS) return { driftRows, warning: null };

  // Anchor rows that disagree with their own profile mean the header-adjacent
  // rows do not share one layout; detection stays off for this table.
  for (const row of anchorRows) {
    if (layoutDriftConflictScore(row.cells, profile) >= LAYOUT_DRIFT_MIN_CONFLICTS) {
      return { driftRows, warning: null };
    }
  }

  for (const row of dataRows) {
    if (layoutDriftConflictScore(row.cells, profile) >= LAYOUT_DRIFT_MIN_CONFLICTS) {
      driftRows.add(row.number);
    }
  }
  if (!driftRows.size) return { driftRows, warning: null };

  const driftedRowNumbers = [...driftRows].sort((left, right) => left - right);
  const rowRanges: string[] = [];
  let runStart = driftedRowNumbers[0];
  let previous = runStart;
  for (const rowNumber of driftedRowNumbers.slice(1)) {
    if (rowNumber === previous + 1) {
      previous = rowNumber;
      continue;
    }
    rowRanges.push(runStart === previous ? `${runStart}` : `${runStart}-${previous}`);
    runStart = rowNumber;
    previous = rowNumber;
  }
  rowRanges.push(runStart === previous ? `${runStart}` : `${runStart}-${previous}`);
  const driftedRowByNumber = new Map(dataRows.map((row) => [row.number, row]));
  const firstDrifted = driftedRowByNumber.get(driftedRowNumbers[0])!;
  const lastDrifted = driftedRowByNumber.get(driftedRowNumbers[driftedRowNumbers.length - 1])!;
  const cellRangeStart = firstDrifted.cells[0]?.reference ?? "";
  const cellRangeEnd = lastDrifted.cells[lastDrifted.cells.length - 1]?.reference ?? "";
  return {
    driftRows,
    warning:
      `Sheet "${sheetName}" table rows ${rowRanges.join(", ")} (${cellRangeStart}-${cellRangeEnd}) has layout drift indicators (layout_drift): ${driftRows.size} ${driftRows.size === 1 ? "row no longer matches" : "rows no longer match"} the declared header columns; their values are kept as raw unattributed evidence without column-role labels and may need a review.`,
  };
}

// ---------------------------------------------------------------------------
// Deterministic same-sheet evaluation for cached_empty formula cells.
//
// A workbook saved without a recalculation stores no cached value for its
// formulas (`cached_empty`), which fail-closed reporting surfaces as "Formula
// results are unavailable" even for arithmetic as simple as G5-F5+1. When such
// a formula only references same-sheet cells and uses only safe, deterministic
// operations (basic arithmetic, comparisons, and a fixed whitelist of common
// PMO functions), the parser re-derives the value from the workbook's own
// cells and marks it `computed_same_sheet` with an explicit provenance. The
// value is recomputed, never invented: an unknown function, a cross-sheet or
// external reference, a circular reference, or an unresolved referenced cell
// keeps the original cache status and the existing fail-closed review.
// ---------------------------------------------------------------------------

type FormulaValue =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "blank" }
  | { kind: "range"; references: string[] };

// Soft evaluation failure: deterministic given fully resolved inputs (#DIV/0!,
// #VALUE!, type errors). IFERROR may catch it. Hard failures (an unresolved
// input cache, a cycle, an out-of-scope reference) are never catchable: the
// real workbook's result is unknowable from this file alone, so the cell stays
// fail-closed instead of being resolved to the fallback.
class FormulaEvaluationError extends Error {
  constructor(readonly catchable: boolean, message: string) {
    super(message);
  }
}

const FORMULA_EVALUATION_FUNCTIONS = new Set([
  "IF", "SUM", "AVERAGE", "MIN", "MAX", "COUNT", "COUNTA", "IFERROR", "ROUND",
]);

const FORMULA_EVALUATION_LIMITS = {
  formulaLength: 500,
  depth: 24,
  rangeCells: 5000,
  resolvedCellsPerSheet: 2000,
};

type FormulaNode =
  | { type: "value"; value: FormulaValue }
  | { type: "ref"; reference: string }
  | { type: "range"; references: string[] }
  | { type: "unary"; operator: "-"; operand: FormulaNode }
  | { type: "binary"; operator: string; left: FormulaNode; right: FormulaNode }
  | { type: "call"; name: string; args: FormulaNode[] };

type FormulaToken =
  | { type: "number"; text: string }
  | { type: "string"; value: string }
  | { type: "ref"; text: string }
  | { type: "name"; name: string }
  | { type: "operator"; text: string }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" }
  | { type: "colon" };

function normalizedFormulaReference(reference: string): string {
  return reference.replace(/\$/gu, "").toUpperCase();
}

// Excel stores plain raw numbers; percent-style or thousand-separated literals
// are never coerced, so a value the workbook did not store numerically stays a
// string and fails closed in arithmetic.
function parseFormulaNumber(text: string): number | null {
  return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:E[+-]?\d+)?$/i.test(text) ? Number(text) : null;
}

function formatComputedFormulaValue(value: FormulaValue): string {
  if (value.kind === "blank") return "";
  if (value.kind === "boolean") return value.value ? "TRUE" : "FALSE";
  if (value.kind === "string") return value.value;
  if (value.kind !== "number") {
    throw new FormulaEvaluationError(false, "A range has no single value to format.");
  }
  return String(Number(value.value.toPrecision(12)));
}

function tokenizeDeterministicFormula(formula: string): FormulaToken[] {
  const body = formula.replace(/^\s*=/u, "").trim();
  if (!body) throw new FormulaEvaluationError(false, "The formula is empty.");
  if (body.length > FORMULA_EVALUATION_LIMITS.formulaLength) {
    throw new FormulaEvaluationError(false, "The formula exceeds the deterministic evaluation length bound.");
  }
  // Cross-sheet ("!"), external ("["), and array ("{") references never stay
  // inside the same-sheet proof this evaluator can make.
  if (/[!\[{]/u.test(body)) {
    throw new FormulaEvaluationError(false, "The formula references another sheet or an external workbook.");
  }
  const tokens: FormulaToken[] = [];
  let position = 0;
  while (position < body.length) {
    const char = body[position];
    if (/\s/u.test(char)) {
      position += 1;
      continue;
    }
    if (char === '"') {
      let value = "";
      let cursor = position + 1;
      let closed = false;
      while (cursor < body.length) {
        if (body[cursor] === '"') {
          if (body[cursor + 1] === '"') {
            value += '"';
            cursor += 2;
            continue;
          }
          closed = true;
          cursor += 1;
          break;
        }
        value += body[cursor];
        cursor += 1;
      }
      if (!closed) throw new FormulaEvaluationError(false, "The formula contains an unterminated string.");
      tokens.push({ type: "string", value });
      position = cursor;
      continue;
    }
    const numberMatch = /^(?:\d+(?:\.\d+)?|\.\d+)/u.exec(body.slice(position));
    if (numberMatch) {
      tokens.push({ type: "number", text: numberMatch[0] });
      position += numberMatch[0].length;
      continue;
    }
    // A cell reference must not swallow a function name (LOG10( … )): the
    // lookahead rejects a ref followed by a name character or a call paren.
    const refMatch = /^\$?[A-Za-z]{1,3}\$?\d+(?![A-Za-z0-9_.(])/u.exec(body.slice(position));
    if (refMatch) {
      tokens.push({ type: "ref", text: refMatch[0] });
      position += refMatch[0].length;
      continue;
    }
    const nameMatch = /^[A-Za-z_][A-Za-z0-9_.]*/u.exec(body.slice(position));
    if (nameMatch) {
      const name = nameMatch[0];
      if (/^(?:TRUE|FALSE)$/iu.test(name)) {
        tokens.push({ type: "operator", text: name.toUpperCase() });
      } else {
        tokens.push({ type: "name", name });
      }
      position += name.length;
      continue;
    }
    const operatorMatch = /^(?:<>|<=|>=|[=<>+\-*/%,:()])/u.exec(body.slice(position));
    if (operatorMatch) {
      const text = operatorMatch[0];
      if (text === "(") tokens.push({ type: "lparen" });
      else if (text === ")") tokens.push({ type: "rparen" });
      else if (text === ",") tokens.push({ type: "comma" });
      else if (text === ":") tokens.push({ type: "colon" });
      else tokens.push({ type: "operator", text });
      position += text.length;
      continue;
    }
    throw new FormulaEvaluationError(false, `The formula contains a construct the deterministic evaluator does not support: ${JSON.stringify(char)}.`);
  }
  return tokens;
}

function parseDeterministicFormula(tokens: FormulaToken[]): FormulaNode {
  let cursor = 0;
  const peek = () => tokens[cursor];
  const consumeExpected = (token: FormulaToken | undefined, expected: FormulaToken["type"]) => {
    if (!token || token.type !== expected) {
      throw new FormulaEvaluationError(false, "The formula is not a well-formed expression.");
    }
    cursor += 1;
    return token;
  };
  const parseRangeNode = (start: FormulaToken): FormulaNode => {
    const startRef = start.type === "ref" ? start : undefined;
    if (!startRef) throw new FormulaEvaluationError(false, "A range must start at a cell reference.");
    consumeExpected(tokens[cursor], "colon");
    const end = tokens[cursor];
    if (!end || end.type !== "ref") throw new FormulaEvaluationError(false, "A range must end at a cell reference.");
    cursor += 1;
    const startCoords = parseCellCoords(startRef.text);
    const endCoords = parseCellCoords(end.text);
    if (!startCoords || !endCoords) throw new FormulaEvaluationError(false, "A range reference is malformed.");
    if ((endCoords.col - startCoords.col + 1) * (endCoords.row - startCoords.row + 1) > FORMULA_EVALUATION_LIMITS.rangeCells) {
      throw new FormulaEvaluationError(false, "A range exceeds the deterministic evaluation size bound.");
    }
    const references: string[] = [];
    for (let column = Math.min(startCoords.col, endCoords.col); column <= Math.max(startCoords.col, endCoords.col); column += 1) {
      for (let row = Math.min(startCoords.row, endCoords.row); row <= Math.max(startCoords.row, endCoords.row); row += 1) {
        references.push(`${columnLetters(column)}${row}`);
      }
    }
    return { type: "range", references };
  };
  const parsePrimary = (): FormulaNode => {
    const token = peek();
    if (!token) throw new FormulaEvaluationError(false, "The formula ends unexpectedly.");
    if (token.type === "number") {
      cursor += 1;
      let value = Number(token.text);
      if (peek()?.type === "operator" && (peek() as { text: string }).text === "%") {
        cursor += 1;
        value /= 100;
      }
      return { type: "value", value: { kind: "number", value } };
    }
    if (token.type === "string") {
      cursor += 1;
      return { type: "value", value: { kind: "string", value: token.value } };
    }
    if (token.type === "ref") {
      cursor += 1;
      if (peek()?.type === "colon") return parseRangeNode(token);
      return { type: "ref", reference: normalizedFormulaReference(token.text) };
    }
    if (token.type === "operator" && (token.text === "TRUE" || token.text === "FALSE")) {
      cursor += 1;
      return { type: "value", value: { kind: "boolean", value: token.text === "TRUE" } };
    }
    if (token.type === "name") {
      cursor += 1;
      if (!FORMULA_EVALUATION_FUNCTIONS.has(token.name.toUpperCase())) {
        throw new FormulaEvaluationError(false, `The function ${token.name} is outside the deterministic evaluation whitelist.`);
      }
      consumeExpected(peek(), "lparen");
      const args: FormulaNode[] = [];
      if (peek()?.type !== "rparen") {
        while (true) {
          args.push(parseExpressionNode());
          if (peek()?.type === "comma") {
            cursor += 1;
            continue;
          }
          break;
        }
      }
      consumeExpected(peek(), "rparen");
      return { type: "call", name: token.name.toUpperCase(), args };
    }
    if (token.type === "lparen") {
      cursor += 1;
      const inner = parseExpressionNode();
      consumeExpected(peek(), "rparen");
      return inner;
    }
    throw new FormulaEvaluationError(false, "The formula is not a well-formed expression.");
  };
  const parseUnary = (): FormulaNode => {
    const token = peek();
    if (token?.type === "operator" && token.text === "-") {
      cursor += 1;
      return { type: "unary", operator: "-", operand: parseUnary() };
    }
    if (token?.type === "operator" && token.text === "+") {
      cursor += 1;
      return parseUnary();
    }
    return parsePrimary();
  };
  const parseMultiplicative = (): FormulaNode => {
    let left = parseUnary();
    while (peek()?.type === "operator" && ["*", "/"].includes((peek() as { text: string }).text)) {
      const operator = (peek() as { text: string }).text;
      cursor += 1;
      left = { type: "binary", operator, left, right: parseUnary() };
    }
    return left;
  };
  const parseAdditive = (): FormulaNode => {
    let left = parseMultiplicative();
    while (peek()?.type === "operator" && ["+", "-"].includes((peek() as { text: string }).text)) {
      const operator = (peek() as { text: string }).text;
      cursor += 1;
      left = { type: "binary", operator, left, right: parseMultiplicative() };
    }
    return left;
  };
  const parseExpressionNode = (): FormulaNode => {
    let left = parseAdditive();
    while (peek()?.type === "operator" && ["=", "<>", "<", "<=", ">", ">="].includes((peek() as { text: string }).text)) {
      const operator = (peek() as { text: string }).text;
      cursor += 1;
      left = { type: "binary", operator, left, right: parseAdditive() };
    }
    return left;
  };
  const parsed = parseExpressionNode();
  if (cursor !== tokens.length) {
    throw new FormulaEvaluationError(false, "The formula is not a well-formed expression.");
  }
  return parsed;
}

// One referenced cell's provable value. A formula reference resolves through
// its stored cache; only a cached-empty reference is re-derived recursively.
function deterministicCellValue(
  reference: string,
  cells: Map<string, WorkbookCell>,
  evaluating: Set<string>,
  depth: number,
): FormulaValue {
  const cell = cells.get(reference);
  if (!cell) return { kind: "blank" };
  if (!cell.formula) {
    const text = cell.value.trim();
    if (!text) return { kind: "blank" };
    const numeric = parseFormulaNumber(text);
    if (numeric !== null) return { kind: "number", value: numeric };
    if (/^(?:TRUE|FALSE)$/iu.test(text)) return { kind: "boolean", value: /^TRUE$/iu.test(text) };
    return { kind: "string", value: cell.value };
  }
  if (cell.formulaCacheStatus === "cached_value") {
    if (cell.formulaCacheType === "boolean") return { kind: "boolean", value: /^TRUE$/iu.test(cell.value) };
    if (cell.formulaCacheType === "number") {
      const numeric = parseFormulaNumber(cell.value);
      if (numeric === null) throw new FormulaEvaluationError(false, `The cached numeric value of ${reference} is unreadable.`);
      return { kind: "number", value: numeric };
    }
    return { kind: "string", value: cell.value };
  }
  if (cell.formulaCacheStatus === "computed_same_sheet") {
    const raw = cell.formulaCacheRaw ?? "";
    if (!raw) return { kind: "blank" };
    if (cell.formulaCacheType === "number") {
      const numeric = parseFormulaNumber(raw);
      if (numeric === null) throw new FormulaEvaluationError(false, `The computed value of ${reference} is unreadable.`);
      return { kind: "number", value: numeric };
    }
    if (cell.formulaCacheType === "boolean") return { kind: "boolean", value: /^TRUE$/iu.test(raw) };
    return { kind: "string", value: raw };
  }
  if (cell.formulaCacheStatus === "cached_empty") {
    if (evaluating.has(reference)) {
      throw new FormulaEvaluationError(false, "The formula chain contains a circular reference.");
    }
    const next = new Set(evaluating);
    next.add(reference);
    return evaluateDeterministicFormula(cell.formula, cells, next, depth + 1);
  }
  // missing_cache / cached_error / unknown: the referenced result is not
  // provable from this file, so a dependent value is never invented.
  throw new FormulaEvaluationError(false, `The referenced cell ${reference} has no provable value in the workbook.`);
}

function evaluateDeterministicFormula(
  formula: string,
  cells: Map<string, WorkbookCell>,
  evaluating: Set<string>,
  depth: number,
): FormulaValue {
  if (depth > FORMULA_EVALUATION_LIMITS.depth) {
    throw new FormulaEvaluationError(false, "The formula chain nests too deeply to evaluate deterministically.");
  }
  const value = evalFormulaNode(
    parseDeterministicFormula(tokenizeDeterministicFormula(formula)),
    cells,
    evaluating,
    depth,
  );
  if (value.kind === "range") {
    throw new FormulaEvaluationError(false, "The formula resolves to a range instead of a value.");
  }
  if (value.kind === "number" && !Number.isFinite(value.value)) {
    throw new FormulaEvaluationError(true, "The arithmetic result is not a finite number.");
  }
  return value;
}

function requireFormulaNumber(value: FormulaValue): number {
  if (value.kind === "number") return value.value;
  if (value.kind === "blank") return 0;
  if (value.kind === "boolean") return value.value ? 1 : 0;
  if (value.kind === "range") {
    throw new FormulaEvaluationError(false, "A range is only valid inside an aggregate function argument.");
  }
  const numeric = parseFormulaNumber(value.value.trim());
  if (numeric === null) throw new FormulaEvaluationError(true, "A text value was used in arithmetic.");
  return numeric;
}

function evalFormulaArithmetic(operator: string, left: number, right: number): FormulaValue {
  if (operator === "/" && right === 0) {
    throw new FormulaEvaluationError(true, "The formula divides by zero.");
  }
  return {
    kind: "number",
    value: operator === "+" ? left + right : operator === "-" ? left - right : operator === "*" ? left * right : left / right,
  };
}

// Excel comparison semantics, kept narrow: blank compares as 0 against numbers
// and as "" against text; a cross-type ordered comparison fails closed.
function compareFormulaValues(left: FormulaValue, right: FormulaValue, operator: string): boolean {
  const normalize = (side: FormulaValue, other: FormulaValue): FormulaValue => {
    if (side.kind !== "blank") return side;
    if (other.kind === "number") return { kind: "number", value: 0 };
    if (other.kind === "boolean") return { kind: "boolean", value: false };
    return { kind: "string", value: "" };
  };
  const leftValue = normalize(left, right);
  const rightValue = normalize(right, left);
  if (leftValue.kind !== rightValue.kind) {
    if (operator === "=") return false;
    if (operator === "<>") return true;
    throw new FormulaEvaluationError(true, "An ordered comparison crosses value types.");
  }
  let ordering: number;
  if (leftValue.kind === "number" && rightValue.kind === "number") {
    ordering = Math.sign(leftValue.value - rightValue.value);
  } else if (leftValue.kind === "boolean" && rightValue.kind === "boolean") {
    ordering = Math.sign(Number(leftValue.value) - Number(rightValue.value));
  } else if (leftValue.kind === "string" && rightValue.kind === "string") {
    const leftText = leftValue.value.toLocaleLowerCase();
    const rightText = rightValue.value.toLocaleLowerCase();
    ordering = leftText === rightText ? 0 : leftText < rightText ? -1 : 1;
  } else {
    throw new FormulaEvaluationError(true, "An ordered comparison crosses value types.");
  }
  switch (operator) {
    case "=": return ordering === 0;
    case "<>": return ordering !== 0;
    case "<": return ordering < 0;
    case "<=": return ordering <= 0;
    case ">": return ordering > 0;
    case ">=": return ordering >= 0;
    default: throw new FormulaEvaluationError(false, "Unsupported comparison operator.");
  }
}

function formulaConditionValue(value: FormulaValue): boolean {
  if (value.kind === "boolean") return value.value;
  if (value.kind === "number") return value.value !== 0;
  if (value.kind === "blank") return false;
  if (value.kind === "range") {
    throw new FormulaEvaluationError(false, "A range is only valid inside a condition that resolves to one value.");
  }
  if (/^(?:TRUE|FALSE)$/iu.test(value.value.trim())) return /^TRUE$/iu.test(value.value.trim());
  throw new FormulaEvaluationError(true, "A text value was used as a condition.");
}

function evalFormulaNode(
  node: FormulaNode,
  cells: Map<string, WorkbookCell>,
  evaluating: Set<string>,
  depth: number,
): FormulaValue {
  switch (node.type) {
    case "value":
      return node.value;
    case "ref":
      return deterministicCellValue(node.reference, cells, evaluating, depth);
    case "range":
      throw new FormulaEvaluationError(false, "A range is only valid inside an aggregate function argument.");
    case "unary":
      return {
        kind: "number",
        value: -requireFormulaNumber(evalFormulaNode(node.operand, cells, evaluating, depth)),
      };
    case "binary":
      return node.operator === "=" || node.operator === "<>" ||
        node.operator === "<" || node.operator === "<=" ||
        node.operator === ">" || node.operator === ">="
        ? {
            kind: "boolean",
            value: compareFormulaValues(
              evalFormulaNode(node.left, cells, evaluating, depth),
              evalFormulaNode(node.right, cells, evaluating, depth),
              node.operator,
            ),
          }
        : evalFormulaArithmetic(
            node.operator,
            requireFormulaNumber(evalFormulaNode(node.left, cells, evaluating, depth)),
            requireFormulaNumber(evalFormulaNode(node.right, cells, evaluating, depth)),
          );
    case "call":
      return evalFormulaCall(node, cells, evaluating, depth);
  }
}

function evalFormulaCall(
  node: Extract<FormulaNode, { type: "call" }>,
  cells: Map<string, WorkbookCell>,
  evaluating: Set<string>,
  depth: number,
): FormulaValue {
  const evaluated = (argument: FormulaNode): FormulaValue => evalFormulaNode(argument, cells, evaluating, depth);
  switch (node.name) {
    // IF and IFERROR evaluate only the branch Excel would take, so an error in
    // the untaken branch can never substitute a value the workbook lacks.
    case "IF": {
      if (node.args.length < 2 || node.args.length > 3) {
        throw new FormulaEvaluationError(false, "IF takes two or three arguments.");
      }
      return formulaConditionValue(evaluated(node.args[0]))
        ? evaluated(node.args[1])
        : node.args[2]
          ? evaluated(node.args[2])
          : { kind: "boolean", value: false };
    }
    case "IFERROR": {
      if (node.args.length !== 2) {
        throw new FormulaEvaluationError(false, "IFERROR takes exactly two arguments.");
      }
      try {
        return evaluated(node.args[0]);
      } catch (error) {
        if (error instanceof FormulaEvaluationError && error.catchable) return evaluated(node.args[1]);
        throw error;
      }
    }
    case "ROUND": {
      if (node.args.length !== 2) {
        throw new FormulaEvaluationError(false, "ROUND takes exactly two arguments.");
      }
      const value = requireFormulaNumber(evaluated(node.args[0]));
      const digits = Math.trunc(requireFormulaNumber(evaluated(node.args[1])));
      if (digits < -20 || digits > 20) {
        throw new FormulaEvaluationError(true, "The ROUND digit count is outside the deterministic bound.");
      }
      const factor = 10 ** digits;
      // Half away from zero, Excel's rounding mode; the epsilon guard keeps
      // the binary-float representation from rounding 2.675 down at 2 digits.
      const scaled = Math.abs(value) * factor;
      const rounded = Math.round(scaled + Number.EPSILON * Math.max(1, scaled));
      return { kind: "number", value: (Math.sign(value) * rounded) / factor };
    }
    case "SUM":
    case "AVERAGE":
    case "MIN":
    case "MAX":
    case "COUNT":
    case "COUNTA":
      return evalFormulaAggregate(node, cells, evaluating, depth);
    default:
      throw new FormulaEvaluationError(false, `The function ${node.name} is outside the deterministic evaluation whitelist.`);
  }
}

// SUM/AVERAGE/MIN/MAX/COUNT/COUNTA over ranges and scalars. Excel ignores text
// and logical cells inside ranges but includes numbers; an unresolvable
// reference inside the range fails the whole cell instead of shrinking a sum.
function evalFormulaAggregate(
  node: Extract<FormulaNode, { type: "call" }>,
  cells: Map<string, WorkbookCell>,
  evaluating: Set<string>,
  depth: number,
): FormulaValue {
  if (!node.args.length) {
    throw new FormulaEvaluationError(true, "The aggregate function has no arguments.");
  }
  const numbers: number[] = [];
  let nonBlank = 0;
  for (const argument of node.args) {
    // Range arguments are consumed here, not through the generic evaluator,
    // which refuses ranges outside aggregate arguments.
    const value = argument.type === "range"
      ? { kind: "range" as const, references: argument.references }
      : evalFormulaNode(argument, cells, evaluating, depth);
    if (value.kind === "range") {
      for (const reference of value.references) {
        const cellValue = deterministicCellValue(reference, cells, evaluating, depth);
        if (cellValue.kind === "number") {
          numbers.push(cellValue.value);
          nonBlank += 1;
        } else if (cellValue.kind === "string" && cellValue.value.trim()) {
          nonBlank += 1;
        } else if (cellValue.kind === "boolean") {
          nonBlank += 1;
        }
      }
    } else if (value.kind === "number") {
      numbers.push(value.value);
      nonBlank += 1;
    } else if (value.kind === "boolean") {
      numbers.push(value.value ? 1 : 0);
      nonBlank += 1;
    } else if (value.kind === "string") {
      const numeric = parseFormulaNumber(value.value.trim());
      if (numeric === null) {
        throw new FormulaEvaluationError(true, "A text argument was used in an arithmetic aggregate.");
      }
      numbers.push(numeric);
      nonBlank += 1;
    }
  }
  switch (node.name) {
    case "SUM":
      return { kind: "number", value: numbers.reduce((total, value) => total + value, 0) };
    case "AVERAGE":
      if (!numbers.length) {
        throw new FormulaEvaluationError(true, "AVERAGE has no numeric values to average.");
      }
      return { kind: "number", value: numbers.reduce((total, value) => total + value, 0) / numbers.length };
    case "MIN":
      return { kind: "number", value: numbers.length ? Math.min(...numbers) : 0 };
    case "MAX":
      return { kind: "number", value: numbers.length ? Math.max(...numbers) : 0 };
    case "COUNT":
      return { kind: "number", value: numbers.length };
    case "COUNTA":
      return { kind: "number", value: nonBlank };
    default:
      throw new FormulaEvaluationError(false, `The function ${node.name} is outside the deterministic evaluation whitelist.`);
  }
}

// Re-derives every cached_empty formula cell on one sheet that the evaluator
// can prove from same-sheet cells; unresolvable cells keep their cache status.
function evaluateCachedEmptyFormulas(rows: { cells: WorkbookCell[] }[]): void {
  const cells = new Map<string, WorkbookCell>();
  for (const row of rows) {
    for (const cell of row.cells) {
      const reference = normalizedFormulaReference(cell.reference);
      if (reference) cells.set(reference, cell);
    }
  }
  const candidates = rows
    .flatMap((row) => row.cells)
    .filter((cell) => cell.formulaCacheStatus === "cached_empty" && Boolean(cell.formula.trim()));
  if (!candidates.length) return;
  let resolved = 0;
  for (const cell of candidates) {
    if (resolved >= FORMULA_EVALUATION_LIMITS.resolvedCellsPerSheet) break;
    const self = normalizedFormulaReference(cell.reference);
    if (!self) continue;
    try {
      const value = evaluateDeterministicFormula(cell.formula, cells, new Set([self]), 0);
      cell.formulaCacheStatus = "computed_same_sheet";
      cell.formulaCacheType = value.kind === "number" ? "number" : value.kind === "boolean" ? "boolean" : "string";
      cell.formulaCacheRaw = formatComputedFormulaValue(value);
      resolved += 1;
    } catch {
      // Fail closed: an unresolvable cached-empty cell keeps its cache status
      // and the existing "Formula results are unavailable" review path.
    }
  }
}

