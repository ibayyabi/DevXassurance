/**
 * Documented system default for computed progress RAG, in percentage points of
 * actual minus planned variance. The PMO contract is green at variance >= -5 pp,
 * amber at -10 pp <= variance < -5 pp, and red below -10 pp.
 *
 * This is not a project approval: it is only used when no active project RAG
 * rule exists, and `progress_rag_rule` stays null so no consumer can mistake
 * the default for an approved rule.
 */
export const DEFAULT_PROGRESS_RAG_THRESHOLDS = {
  amberBelowPp: -5,
  redBelowPp: -10,
} as const;
