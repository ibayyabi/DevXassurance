import type { RiskSnapshot } from "./analysis";

/**
 * A reviewer-accepted statement scoped to the project. Identity mappings say a
 * source risk ID is the same risk as a canonical ID; scale mappings say a source
 * rating scale aligns to a canonical scale. Structurally identical to the other
 * mappings but distinct namespaces. Only `accepted` mappings are applied; the
 * model never matches risks by name or aligns scales itself (ADR 0004).
 */
export type RiskMapping = {
  id: string;
  sourceLabel: string;
  canonicalLabel: string;
  state: "proposed" | "accepted" | "rejected";
  proposedByModel: boolean;
  note: string | null;
  acceptedBy: string | null;
  acceptedAt: string | null;
};

function canonicalLabel(
  label: string | null,
  mappings: readonly RiskMapping[],
): string | null {
  if (label === null) return null;
  const accepted = mappings.find(
    (mapping) => mapping.state === "accepted" && mapping.sourceLabel === label,
  );
  return accepted ? accepted.canonicalLabel : label;
}

/** The canonical risk ID a source ID compares under (identity mapping). */
export function canonicalRiskId(sourceId: string | null, mappings: readonly RiskMapping[]) {
  return canonicalLabel(sourceId, mappings);
}

/** The canonical rating scale a source scale aligns to (scale mapping). */
export function canonicalRiskScale(scaleLabel: string | null, mappings: readonly RiskMapping[]) {
  return canonicalLabel(scaleLabel, mappings);
}

/**
 * Whether a stated risk status is open. Source wording decides; a status that
 * states neither open nor closed wording is unknown, never assumed open.
 */
export function riskStatusIsOpen(status: string | null): boolean | null {
  if (!status) return null;
  // A register annotates a status in parentheses, e.g. "Closed (datasheet
  // diterima 29-Okt)". The annotation is context, not a second status.
  const normalized = (status.replace(/\([^)]*\)|\[[^\]]*\]/gu, " ").trim() || status)
    .toLocaleLowerCase();
  if (/\b(?:not|no longer|never)\s+(?:closed|resolved|mitigated)\b/iu.test(normalized)) return null;
  const closed = /\b(?:not|no longer|never)\s+open\b|\b(?:closed|resolved|mitigated|complete|completed|cancelled|inactive|ditutup|selesai|teratasi)\b/iu.test(normalized);
  const open = /\b(?:open|active|ongoing|unmitigated|terbuka|aktif|berjalan)\b/iu.test(normalized);
  return closed === open ? null : open;
}

/**
 * The severity class a rating label suggests. A label like Medium/High never
 * proves a numeric ranking; it only feeds count-based assessment wording.
 */
export function riskRatingClass(label: string | null): "critical" | "high" | "other" | "unknown" {
  if (!label) return "unknown";
  const normalized = (label.replace(/\([^)]*\)|\[[^\]]*\]/gu, " ").trim() || label)
    .toLocaleLowerCase();
  if (/\b(?:not|non|below)\s+(?:high|critical)\b/iu.test(normalized)) return "other";
  if (/\b(?:critical|extreme|very high|kritis|sangat tinggi)\b/iu.test(normalized)) return "critical";
  if (/\b(?:high|tinggi)\b/iu.test(normalized)) return "high";
  if (/\b(?:medium|moderate|low|sedang|rendah)\b/iu.test(normalized)) return "other";
  return "unknown";
}

/**
 * Whether a snapshot states a structured register row — an explicit risk ID or
 * a rating — rather than a free-text issue/blocker note. A weekly report's
 * "Critical Issue / Blocker" narrative has neither by design, so it is tracked
 * visibility but never votes on register completeness.
 */
export function isStructuredRiskSnapshot(snapshot: RiskSnapshot): boolean {
  return snapshot.sourceId !== null ||
    snapshot.ratingLabel !== null ||
    snapshot.ratingValue !== null ||
    snapshot.scaleLabel !== null;
}

export type RiskChangeType =
  | "new"
  | "increased"
  | "decreased"
  | "unchanged"
  | "rating_changed"
  | "rating_not_comparable"
  | "period_not_comparable"
  | "identity_not_comparable"
  | "closed"
  | "not_reported"
  | "present";

export type RiskItemFinding = {
  changeType: RiskChangeType;
  canonicalId: string;
  /**
   * Unique row key for this finding. `canonicalId` can repeat when separate
   * registers reuse a local ID; this key namespaces those collisions.
   */
  comparisonKey: string;
  previous: RiskSnapshot | null;
  current: RiskSnapshot | null;
  ratingDelta: number | null;
  /** The cut-off each side states: its source date, else its period label. */
  previousCutoff: string | null;
  currentCutoff: string | null;
};

export type UnidentifiedRisk = {
  role: "previous" | "current";
  snapshot: RiskSnapshot;
};

export type RiskComparison = {
  items: RiskItemFinding[];
  unidentified: UnidentifiedRisk[];
  /** A prior register was selected to compare against at all. */
  hasPreviousSnapshot: boolean;
};

type RiskCandidate = {
  snapshot: RiskSnapshot;
  canonicalId: string;
  namespace: string | null;
  section: "register" | "summary" | "other";
  semanticKey: string;
  detailRank: number;
};

type RiskGroup = {
  canonicalId: string;
  snapshot: RiskSnapshot;
  conflicting: boolean;
  /** Rows this group still treats as evidence; thin summary repeats are dropped. */
  snapshots: RiskSnapshot[];
};

function riskSemanticKey(snapshot: RiskSnapshot): string {
  return JSON.stringify([
    snapshot.asOfDate?.trim() ?? null,
    snapshot.periodLabel?.trim() ?? null,
    snapshot.name,
    snapshot.description,
    snapshot.status,
    snapshot.ratingLabel,
    snapshot.ratingValue,
    snapshot.scaleLabel,
    snapshot.owner,
    snapshot.mitigation,
    snapshot.dueDate,
    snapshot.wbs,
    snapshot.sourceStatus,
    snapshot.sourceRatingLabel,
    snapshot.sourceRatingValue,
    snapshot.reviewDecision ?? null,
  ]);
}

/**
 * The proven register/package a row belongs to: its source document identity,
 * else its stated WBS. A risk's own name or description never namespaces it.
 */
function riskNamespace(snapshot: RiskSnapshot): string | null {
  const reference = snapshot.sourceRef;
  const documentId = reference?.documentId?.trim();
  if (documentId) return `document:${documentId}`;
  const documentTitle = reference?.documentTitle?.trim();
  if (documentTitle) return `document:${documentTitle}`;
  const wbs = snapshot.wbs?.trim();
  return wbs ? `wbs:${wbs}` : null;
}

/** Ridge count of register columns; summary duplicates leave most of them empty. */
function riskDetailRank(snapshot: RiskSnapshot): number {
  return [
    snapshot.description?.trim(),
    snapshot.status?.trim(),
    snapshot.ratingLabel?.trim(),
    snapshot.ratingValue === null ? "" : "value",
    snapshot.scaleLabel?.trim(),
    snapshot.owner?.trim(),
    snapshot.mitigation?.trim(),
    snapshot.dueDate?.trim(),
    snapshot.wbs?.trim(),
  ].filter(Boolean).length;
}

/**
 * The section a row was extracted from. A workbook states it as the sheet name
 * and/or the section label, so both are read; a register signal outranks a
 * summary word inside the same cited section.
 */
function riskSection(snapshot: RiskSnapshot): "register" | "summary" | "other" {
  const reference = snapshot.sourceRef;
  const section = [reference?.sectionLabel, reference?.sourceLocation?.sheetName]
    .filter((value): value is string | number =>
      typeof value === "string" || typeof value === "number")
    .map((value) => String(value).trim())
    .filter(Boolean)
    .join(" ");
  if (/issue risk|risk register|risk log/iu.test(section)) return "register";
  if (/summary/iu.test(section)) return "summary";
  return "other";
}

function riskCandidates(
  snapshots: readonly RiskSnapshot[],
  mappings: readonly RiskMapping[],
): RiskCandidate[] {
  return snapshots.flatMap((snapshot) => {
    if (snapshot.sourceId === null) return [];
    return [{
      snapshot,
      canonicalId: canonicalRiskId(snapshot.sourceId, mappings) as string,
      namespace: riskNamespace(snapshot),
      section: riskSection(snapshot),
      semanticKey: riskSemanticKey(snapshot),
      detailRank: riskDetailRank(snapshot),
    }];
  });
}

/**
 * A canonical ID is ambiguous inside one role when it carries different stated
 * content from more than one proven register. Identical rows repeated across
 * documents remain one risk; a single register keeps ADR 0004 exact matching.
 */
function ambiguousCanonicals(candidates: readonly RiskCandidate[]): Set<string> {
  const byCanonical = new Map<string, RiskCandidate[]>();
  for (const candidate of candidates) {
    const list = byCanonical.get(candidate.canonicalId) ?? [];
    list.push(candidate);
    byCanonical.set(candidate.canonicalId, list);
  }
  const ambiguous = new Set<string>();
  for (const [canonical, list] of byCanonical) {
    if (new Set(list.map((candidate) => candidate.semanticKey)).size > 1 &&
      new Set(list.map((candidate) => candidate.namespace)).size > 1) {
      ambiguous.add(canonical);
    }
  }
  return ambiguous;
}

/**
 * A summary row yields only to a fuller register row in the same proven
 * namespace. Column count never elects a winner between register rows or
 * unrelated sections: those keep every stated difference as a contradiction.
 */
function effectiveCandidates(list: readonly RiskCandidate[]): RiskCandidate[] {
  const registers = list.filter((candidate) => candidate.section === "register");
  return list.filter((candidate) => candidate.section !== "summary" ||
    !registers.some((register) =>
      register.namespace === candidate.namespace && register.detailRank > candidate.detailRank));
}

/**
 * A reused local ID whose two periods state different explicit packages is not
 * the same risk, even when the ID itself is unique. Cross-document exact-ID
 * matching stays valid when no conflicting package is stated.
 */
function crossRoleWbsConflicts(
  previous: readonly RiskCandidate[],
  current: readonly RiskCandidate[],
): Set<string> {
  const wbsByCanonical = (candidates: readonly RiskCandidate[]) => {
    const stated = new Map<string, Set<string>>();
    for (const candidate of candidates) {
      const wbs = candidate.snapshot.wbs?.trim();
      if (!wbs) continue;
      const values = stated.get(candidate.canonicalId) ?? new Set<string>();
      values.add(wbs);
      stated.set(candidate.canonicalId, values);
    }
    return stated;
  };
  const authoritative = (candidates: readonly RiskCandidate[]) => {
    const byCanonical = new Map<string, RiskCandidate[]>();
    for (const candidate of candidates) {
      const list = byCanonical.get(candidate.canonicalId) ?? [];
      list.push(candidate);
      byCanonical.set(candidate.canonicalId, list);
    }
    return [...byCanonical.values()].flatMap(effectiveCandidates);
  };
  const previousWbs = wbsByCanonical(authoritative(previous));
  const currentWbs = wbsByCanonical(authoritative(current));
  const conflicts = new Set<string>();
  for (const [canonical, previousValues] of previousWbs) {
    const currentValues = currentWbs.get(canonical);
    if (!currentValues) continue;
    if ([...previousValues].some((left) =>
      [...currentValues].some((right) => right !== left))) {
      conflicts.add(canonical);
    }
  }
  return conflicts;
}

function riskGroups(
  candidates: readonly RiskCandidate[],
  ambiguous: ReadonlySet<string>,
): Map<string, RiskGroup> {
  const grouped = new Map<string, RiskCandidate[]>();
  for (const candidate of candidates) {
    // JSON keeps the pair unambiguous and stays valid inside the persisted
    // jsonb metadata (PostgreSQL rejects NUL escapes).
    const key = ambiguous.has(candidate.canonicalId)
      ? JSON.stringify([candidate.canonicalId, candidate.namespace])
      : candidate.canonicalId;
    const list = grouped.get(key) ?? [];
    list.push(candidate);
    grouped.set(key, list);
  }

  const groups = new Map<string, RiskGroup>();
  for (const [key, list] of grouped) {
    const effective = effectiveCandidates(list);
    const chosen = effective[0];
    groups.set(key, {
      canonicalId: chosen.canonicalId,
      snapshot: chosen.snapshot,
      conflicting: new Set(effective.map((candidate) => candidate.semanticKey)).size > 1,
      snapshots: effective.map((candidate) => candidate.snapshot),
    });
  }
  return groups;
}

/**
 * A date and an explicitly date-shaped period label on the same row must agree;
 * month-only labels remain insufficient for chronological ordering.
 */
function cutoffEvidenceConflicts(snapshot: RiskSnapshot): boolean {
  const date = snapshot.asOfDate?.trim() ?? "";
  const label = snapshot.periodLabel?.trim() ?? "";
  if (!date || !label || !validIsoDate(date)) return false;
  return validIsoDate(label)
    ? date !== label
    : /^\d{4}-(?:0[1-9]|1[0-2])$/u.test(label) && !date.startsWith(label);
}

/**
 * The cut-off THIS snapshot states for itself: its source date, else its period
 * label. Never borrowed from another snapshot or document.
 */
function statedCutoff(snapshot: RiskSnapshot): string | null {
  return snapshot.asOfDate?.trim() || snapshot.periodLabel?.trim() || null;
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Only valid ISO dates with previous strictly earlier than current compare. */
function cutoffRelation(
  previous: string | null,
  current: string | null,
): "comparable" | "same" | "unordered" | "unknown" {
  if (!previous || !current) return "unknown";
  if (previous === current) return "same";
  return validIsoDate(previous) && validIsoDate(current) && previous < current
    ? "comparable"
    : "unordered";
}


/**
 * Higher rating value = more severe. Two ratings are comparable only when both
 * scales resolve to the same canonical scale (identical, or via an accepted
 * scale mapping). Called only for provably ordered snapshot pairs; the numeric
 * delta is then a directional claim. A Medium/High label pair never proves a
 * numeric ranking by itself.
 */
function compareRatings(
  previous: RiskSnapshot,
  current: RiskSnapshot,
  scaleMappings: readonly RiskMapping[],
): { changeType: RiskChangeType; ratingDelta: number | null } {
  const previousScale = canonicalRiskScale(previous.scaleLabel, scaleMappings);
  const currentScale = canonicalRiskScale(current.scaleLabel, scaleMappings);
  const sameScale = previousScale !== null && currentScale !== null && previousScale === currentScale;
  if (!sameScale) return { changeType: "rating_not_comparable", ratingDelta: null };

  if (previous.ratingValue !== null && current.ratingValue !== null) {
    const ratingDelta = current.ratingValue - previous.ratingValue;
    return {
      changeType: ratingDelta > 0 ? "increased" : ratingDelta < 0 ? "decreased" : "unchanged",
      ratingDelta,
    };
  }

  if (previous.ratingLabel !== null && current.ratingLabel !== null) {
    return {
      changeType: previous.ratingLabel === current.ratingLabel ? "unchanged" : "rating_changed",
      ratingDelta: null,
    };
  }
  return { changeType: "present", ratingDelta: null };
}

/**
 * Item-level comparison of a selected earlier review's current-role snapshot
 * against the current review's current-role snapshot. The approved project
 * baseline is never a previous risk snapshot. Every effective row in a role
 * must state one consistent cut-off; a thin summary repeat that yields to its
 * register row does not vote, while mixed or ambiguous cut-offs surface as gaps.
 *
 * IDs match exactly or by reviewer-accepted identity mapping. A reused exact ID
 * whose periods state different explicit packages is not matched. Directional
 * changes require strictly ordered ISO dates. "New" additionally requires
 * complete prior-source coverage and a complete, single-cutoff prior register
 * so an absent ID has a supported comparison point. Missing later observations
 * are never closure; "closed" requires a comparable pair and source-stated
 * closed status. Conflicting same-ID rows surface as a gap. No composite Risk
 * score is produced.
 */
export function buildRiskComparison(input: {
  previousSnapshots: readonly RiskSnapshot[];
  currentSnapshots: readonly RiskSnapshot[];
  identityMappings: readonly RiskMapping[];
  scaleMappings: readonly RiskMapping[];
  previousCoverageComplete: boolean;
  previousCutoffComplete: boolean;
  currentCoverageComplete: boolean;
}): RiskComparison {
  const {
    previousSnapshots, currentSnapshots, identityMappings, scaleMappings,
    previousCoverageComplete, previousCutoffComplete, currentCoverageComplete,
  } = input;
  const previousCandidates = riskCandidates(previousSnapshots, identityMappings);
  const currentCandidates = riskCandidates(currentSnapshots, identityMappings);
  const ambiguous = new Set([
    ...ambiguousCanonicals(previousCandidates),
    ...ambiguousCanonicals(currentCandidates),
    ...crossRoleWbsConflicts(previousCandidates, currentCandidates),
  ]);
  const previous = riskGroups(previousCandidates, ambiguous);
  const current = riskGroups(currentCandidates, ambiguous);
  const hasPreviousSnapshot = previousSnapshots.length > 0;
  const groupCutoff = (snapshots: readonly RiskSnapshot[]): string | null | "conflict" => {
    const cutoffs = snapshots.map(statedCutoff);
    const dates = new Set(snapshots.map((snapshot) => snapshot.asOfDate?.trim()).filter(Boolean));
    const labels = new Set(snapshots.map((snapshot) => snapshot.periodLabel?.trim()).filter(Boolean));
    if (snapshots.some(cutoffEvidenceConflicts) || dates.size > 1 || labels.size > 1 ||
      new Set(cutoffs.filter((cutoff): cutoff is string => cutoff !== null)).size > 1) {
      return "conflict";
    }
    if (cutoffs.some((cutoff) => cutoff === null)) return null;
    return cutoffs[0] ?? null;
  };
  // A thin summary repeat that lost to its register row must not vote here;
  // contradiction groups still contribute every row they hold, and rows with
  // no source ID keep their prior cut-off semantics.
  const previousCutoffGroup = groupCutoff([
    ...[...previous.values()].flatMap((group) => group.snapshots),
    ...previousSnapshots.filter((snapshot) => snapshot.sourceId === null),
  ]);
  const currentCutoffGroup = groupCutoff([
    ...[...current.values()].flatMap((group) => group.snapshots),
    ...currentSnapshots.filter((snapshot) => snapshot.sourceId === null),
  ]);
  const comparisonKeys = [...new Set([...previous.keys(), ...current.keys()])];
  const previousHasUnidentified = previousSnapshots.some((snapshot) => snapshot.sourceId === null);
  const previousOnlyCount = comparisonKeys.filter(
    (key) => previous.has(key) && !current.has(key),
  ).length;
  const currentOnlyCount = comparisonKeys.filter(
    (key) => current.has(key) && !previous.has(key),
  ).length;
  const unmatchedIdsOnBothSides = previousOnlyCount > 0 && currentOnlyCount > 0;

  const coverageIncomplete = hasPreviousSnapshot &&
    (!previousCoverageComplete || !currentCoverageComplete);
  const items: RiskItemFinding[] = [];
  for (const comparisonKey of comparisonKeys) {
    const previousEntry = previous.get(comparisonKey) ?? null;
    const currentEntry = current.get(comparisonKey) ?? null;
    const previousItem = previousEntry && !previousEntry.conflicting ? previousEntry.snapshot : null;
    const currentItem = currentEntry && !currentEntry.conflicting ? currentEntry.snapshot : null;
    const previousItemCutoff = previousItem ? statedCutoff(previousItem) : null;
    const currentCutoff = currentItem ? statedCutoff(currentItem) : null;
    const relation = cutoffRelation(previousItemCutoff, currentCutoff);
    const absentPreviousCutoff = previousCutoffGroup === "conflict" ? null : previousCutoffGroup;
    const newRelation = cutoffRelation(absentPreviousCutoff, currentCutoff);
    const previousCutoff = previousItem ? previousItemCutoff : currentItem ? absentPreviousCutoff : null;
    const base = {
      canonicalId: previousEntry?.canonicalId ?? currentEntry?.canonicalId ?? comparisonKey,
      comparisonKey,
      previous: previousItem,
      current: currentItem,
      previousCutoff,
      currentCutoff,
    };

    if (previousEntry?.conflicting || currentEntry?.conflicting ||
      previousCutoffGroup === "conflict" || currentCutoffGroup === "conflict" ||
      coverageIncomplete) {
      items.push({ ...base, changeType: "period_not_comparable", ratingDelta: null });
      continue;
    }
    if (unmatchedIdsOnBothSides && (previousItem === null) !== (currentItem === null)) {
      items.push({ ...base, changeType: "identity_not_comparable", ratingDelta: null });
      continue;
    }


    if (previousItem && currentItem) {
      if (relation !== "comparable") {
        items.push({ ...base, changeType: "period_not_comparable", ratingDelta: null });
        continue;
      }
      const ratings = compareRatings(previousItem, currentItem, scaleMappings);
      items.push({
        ...base,
        changeType: riskStatusIsOpen(currentItem.status) === false ? "closed" : ratings.changeType,
        ratingDelta: ratings.ratingDelta,
      });
      continue;
    }

    if (currentItem) {
      if (!hasPreviousSnapshot) {
        items.push({ ...base, changeType: "present", ratingDelta: null });
      } else if (previousHasUnidentified) {
        items.push({ ...base, changeType: "identity_not_comparable", ratingDelta: null });
      } else if (!previousCutoffComplete || newRelation !== "comparable") {
        items.push({ ...base, changeType: "period_not_comparable", ratingDelta: null });
      } else {
        items.push({ ...base, changeType: "new", ratingDelta: null });
      }
      continue;
    }

    // Missing later observations never prove closure; incomplete coverage also
    // prevents even a "not reported" statement about this risk.
    items.push({
      ...base,
      changeType: currentCoverageComplete ? "not_reported" : "period_not_comparable",
      ratingDelta: null,
    });
  }

  const unidentified: UnidentifiedRisk[] = [
    ...previousSnapshots
      .filter((snapshot) => snapshot.sourceId === null)
      .map((snapshot) => ({ role: "previous" as const, snapshot })),
    ...currentSnapshots
      .filter((snapshot) => snapshot.sourceId === null)
      .map((snapshot) => ({ role: "current" as const, snapshot })),
  ];

  return { items, unidentified, hasPreviousSnapshot };
}

/** Distinct source risk IDs a reviewer can map, from both evidence groups. */
export function riskSourceIds(input: {
  previousSnapshots: readonly RiskSnapshot[];
  currentSnapshots: readonly RiskSnapshot[];
}): string[] {
  return [
    ...new Set(
      [...input.previousSnapshots, ...input.currentSnapshots]
        .map((snapshot) => snapshot.sourceId)
        .filter((id): id is string => id !== null),
    ),
  ].sort((first, second) => first.localeCompare(second));
}

/** Distinct source rating scales a reviewer can map, from both evidence groups. */
export function riskSourceScales(input: {
  previousSnapshots: readonly RiskSnapshot[];
  currentSnapshots: readonly RiskSnapshot[];
}): string[] {
  return [
    ...new Set(
      [...input.previousSnapshots, ...input.currentSnapshots]
        .map((snapshot) => snapshot.scaleLabel)
        .filter((scale): scale is string => scale !== null),
    ),
  ].sort((first, second) => first.localeCompare(second));
}
