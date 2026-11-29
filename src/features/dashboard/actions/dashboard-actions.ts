"use server";

import { revalidatePath } from "next/cache";

import { healthDimensions, type HealthDimension } from "@/features/dashboard/lib/constants";
import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import { query } from "@/lib/db/pool";

type FactRow = {
  fact_type: string;
  extracted_text: string;
  confidence: number;
};

type AnomalyRow = {
  title: string;
  severity: "low" | "medium" | "high" | "critical";
  category: string;
  explanation: string;
  recommended_action: string;
};

type DocumentDateRow = {
  document_date: string | null;
  created_at: string;
};

type HealthSnapshotRow = {
  dimension: HealthDimension;
  score: number | null;
  status: "green" | "amber" | "red" | "insufficient_evidence";
  evidence_coverage: number | null;
  status_text: string;
  snapshot_date: string;
  source_summary: string | null;
};

const refreshSourceSummary = "Generated from current extracted facts and anomalies.";

export async function refreshDashboardFromEvidence(formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");

  if (!projectId) return;

  const { membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) return;

  const today = new Date().toISOString().slice(0, 10);

  const [factRows, anomalyRows, countRows, documentRows, existingSnapshotRows] = await Promise.all([
    query<FactRow>(
      "select fact_type, extracted_text, confidence from public.extracted_facts where project_id = $1::uuid limit 40",
      [projectId],
    ),
    query<AnomalyRow>(
      `select title, severity, category, explanation, recommended_action
         from public.anomalies
        where project_id = $1::uuid and status <> 'false_positive'
        limit 20`,
      [projectId],
    ),
    query<{ document_count: string; chunk_count: string }>(
      `select
         (select count(*) from public.documents where project_id = $1::uuid) as document_count,
         (select count(*) from public.document_chunks where project_id = $1::uuid) as chunk_count`,
      [projectId],
    ),
    query<DocumentDateRow>(
      `select document_date::text as document_date, created_at::text as created_at
         from public.documents
        where project_id = $1::uuid
        order by document_date desc nulls last
        limit 20`,
      [projectId],
    ),
    query<HealthSnapshotRow>(
      `select dimension, score, status, evidence_coverage, status_text,
              snapshot_date::text as snapshot_date, source_summary
         from public.dashboard_health_snapshots
        where project_id = $1::uuid
        order by snapshot_date desc
        limit 80`,
      [projectId],
    ),
  ]);

  const documentCount = Number(countRows[0]?.document_count ?? 0);
  const chunkCount = Number(countRows[0]?.chunk_count ?? 0);
  const snapshotRows = existingSnapshotRows.filter(
    (snapshot) => snapshot.source_summary !== refreshSourceSummary,
  );
  const snapshotDate = latestDocumentDate(documentRows) ?? today;
  const evidenceCoverage = calculateEvidenceCoverage(documentCount, chunkCount);
  const snapshots =
    snapshotRows.length > 0
      ? buildSnapshotsFromExistingHealth(projectId, snapshotDate, snapshotRows, evidenceCoverage)
      : healthDimensions.map((dimension) =>
          buildSnapshot(projectId, snapshotDate, dimension, factRows, anomalyRows, evidenceCoverage),
        );

  await query(
    `insert into public.dashboard_health_snapshots
       (project_id, dimension, score, status, evidence_coverage, status_text, snapshot_date, source_summary)
     select x.project_id::uuid, x.dimension::public.health_dimension, x.score, x.status::public.health_status,
            x.evidence_coverage, x.status_text, x.snapshot_date::date, x.source_summary
       from jsonb_to_recordset($1::jsonb) as x(
         project_id text, dimension text, score numeric, status text,
         evidence_coverage numeric, status_text text, snapshot_date text, source_summary text)
     on conflict (project_id, dimension, snapshot_date) do update
       set score = excluded.score,
           status = excluded.status,
           evidence_coverage = excluded.evidence_coverage,
           status_text = excluded.status_text,
           source_summary = excluded.source_summary`,
    [JSON.stringify(snapshots)],
  );

  const criticalAnomalies = anomalyRows.filter(
    (anomaly) => anomaly.severity === "high" || anomaly.severity === "critical",
  );
  const refreshSourcePath = `/app/projects/${projectId}/anomalies?generated=dashboard-refresh`;

  await Promise.all([
    query(
      "delete from public.dashboard_critical_alerts where project_id = $1::uuid and source_path = $2",
      [projectId, refreshSourcePath],
    ),
    query(
      "delete from public.recommended_actions where project_id = $1::uuid and source_path = $2",
      [projectId, refreshSourcePath],
    ),
  ]);

  if (criticalAnomalies.length > 0) {
    const topAnomalies = criticalAnomalies.slice(0, 5);
    await query(
      `insert into public.dashboard_critical_alerts
         (project_id, severity, impacted_area, explanation, evidence_count, recommended_action, source_path)
       select $1::uuid, x.severity::public.alert_severity, x.impacted_area, x.explanation,
              x.evidence_count, x.recommended_action, x.source_path
         from jsonb_to_recordset($2::jsonb) as x(
           severity text, impacted_area text, explanation text, evidence_count int,
           recommended_action text, source_path text)`,
      [
        projectId,
        JSON.stringify(topAnomalies.map((anomaly) => ({
          severity: anomaly.severity,
          impacted_area: titleCase(anomaly.category),
          explanation: anomaly.explanation || anomaly.title,
          evidence_count: Math.max(1, factRows.length),
          recommended_action: anomaly.recommended_action,
          source_path: refreshSourcePath,
        }))),
      ],
    );

    await query(
      `insert into public.recommended_actions
         (project_id, title, owner_name, due_date, priority, status, source_path)
       select $1::uuid, x.title, null, null, x.priority::public.action_priority,
              'open'::public.action_status, x.source_path
         from jsonb_to_recordset($2::jsonb) as x(title text, priority text, source_path text)`,
      [
        projectId,
        JSON.stringify(topAnomalies.map((anomaly) => ({
          title: anomaly.recommended_action,
          priority:
            anomaly.severity === "critical" || anomaly.severity === "high"
              ? "high"
              : "medium",
          source_path: refreshSourcePath,
        }))),
      ],
    );
  }

  revalidatePath(`/app/projects/${projectId}/dashboard`);
}

function buildSnapshot(
  projectId: string,
  snapshotDate: string,
  dimension: HealthDimension,
  facts: FactRow[],
  anomalies: AnomalyRow[],
  evidenceCoverage: number,
) {
  const dimensionText = dimension.replace("_", " ");
  const relevantFacts = facts.filter((fact) =>
    fact.extracted_text.toLowerCase().includes(dimensionText) ||
    fact.fact_type === dimension ||
    (dimension === "overall" && fact.extracted_text),
  );
  const relevantAnomalies = anomalies.filter(
    (anomaly) => dimension === "overall" || anomaly.category === dimension,
  );
  const penalty = relevantAnomalies.reduce((score, anomaly) => {
    if (anomaly.severity === "critical") return score + 24;
    if (anomaly.severity === "high") return score + 18;
    if (anomaly.severity === "medium") return score + 10;
    return score + 5;
  }, 0);
  const signal = inferEvidenceStatus(dimension, relevantFacts, relevantAnomalies);
  const baseScore =
    signal === "green"
      ? 86
      : signal === "amber"
        ? 68
        : signal === "red"
          ? 42
          : relevantFacts.length > 0
            ? 80
            : evidenceCoverage > 0
              ? 70
              : 0;
  const score =
    evidenceCoverage === 0
      ? null
      : Math.max(15, Math.min(94, baseScore - penaltyAdjustment(signal, penalty)));
  const status =
    score === null
      ? "insufficient_evidence"
      : score >= 80
        ? "green"
        : score >= 50
          ? "amber"
          : "red";

  return {
    project_id: projectId,
    dimension,
    score,
    status,
    evidence_coverage: evidenceCoverage,
    status_text:
      score === null
        ? "No processed evidence is available."
        : signal === "red"
          ? "Evidence includes red or high severity assurance signals."
          : signal === "amber"
            ? "Evidence includes amber assurance signals requiring attention."
            : signal === "green"
              ? "Evidence indicates this area is currently green."
              : relevantAnomalies.length > 0
          ? `${relevantAnomalies.length} open assurance signal(s) affect this area.`
          : "Processed evidence does not show major open assurance signals.",
    snapshot_date: snapshotDate,
    source_summary: refreshSourceSummary,
  };
}

function buildSnapshotsFromExistingHealth(
  projectId: string,
  snapshotDate: string,
  rows: HealthSnapshotRow[],
  evidenceCoverage: number,
) {
  const latestByDimension = new Map<HealthDimension, HealthSnapshotRow>();

  for (const row of rows) {
    if (!latestByDimension.has(row.dimension)) {
      latestByDimension.set(row.dimension, row);
    }
  }

  const nonOverallRows = healthDimensions
    .filter((dimension) => dimension !== "overall")
    .map((dimension) => latestByDimension.get(dimension))
    .filter((row): row is HealthSnapshotRow => Boolean(row));

  return healthDimensions.map((dimension) => {
    const existing = latestByDimension.get(dimension);
    const rolledUpOverall =
      dimension === "overall" && !existing && nonOverallRows.length > 0
        ? rollupOverall(projectId, snapshotDate, nonOverallRows, evidenceCoverage)
        : null;
    const source = rolledUpOverall ?? existing;

    if (!source) {
      return {
        project_id: projectId,
        dimension,
        score: null,
        status: "insufficient_evidence",
        evidence_coverage: evidenceCoverage,
        status_text: "No processed evidence is available for this dimension.",
        snapshot_date: snapshotDate,
        source_summary: "Refreshed from evidence-backed health snapshots.",
      };
    }

    return {
      project_id: projectId,
      dimension,
      score: source.score,
      status: source.status,
      evidence_coverage: source.evidence_coverage ?? evidenceCoverage,
      status_text:
        source.status_text || "Refreshed from evidence-backed health snapshots.",
      snapshot_date: snapshotDate,
      source_summary: "Refreshed from evidence-backed health snapshots.",
    };
  });
}

function rollupOverall(
  projectId: string,
  snapshotDate: string,
  rows: HealthSnapshotRow[],
  evidenceCoverage: number,
) {
  const scoredRows = rows.filter(
    (row): row is HealthSnapshotRow & { score: number } => row.score !== null,
  );
  const score =
    scoredRows.length > 0
      ? Math.round(
          scoredRows.reduce((total, row) => total + row.score, 0) / scoredRows.length,
        )
      : null;

  return {
    project_id: projectId,
    dimension: "overall" as const,
    score,
    status:
      score === null
        ? "insufficient_evidence"
        : score >= 80
          ? "green"
          : score >= 50
            ? "amber"
            : "red",
    evidence_coverage: evidenceCoverage,
    status_text: "Overall health rolled up from evidence-backed dimension scores.",
    snapshot_date: snapshotDate,
    source_summary: "Refreshed from evidence-backed health snapshots.",
  };
}

function inferEvidenceStatus(
  dimension: HealthDimension,
  facts: FactRow[],
  anomalies: AnomalyRow[],
) {
  const text = [
    ...facts.map((fact) => fact.extracted_text),
    ...anomalies.flatMap((anomaly) => [
      anomaly.title,
      anomaly.explanation,
      anomaly.recommended_action,
    ]),
  ]
    .join(" ")
    .toLowerCase();
  const dimensionText = dimension.replace("_", " ");
  const explicitDimension = new RegExp(
    `(?:${dimensionText}|${dimension})[^.]{0,80}\\b(green|amber|red)\\b|\\b(green|amber|red)\\b[^.]{0,80}(?:${dimensionText}|${dimension})`,
  );
  const explicitMatch = text.match(explicitDimension);

  if (explicitMatch?.[1] === "red" || explicitMatch?.[2] === "red") return "red";
  if (explicitMatch?.[1] === "amber" || explicitMatch?.[2] === "amber") return "amber";
  if (explicitMatch?.[1] === "green" || explicitMatch?.[2] === "green") return "green";

  if (
    anomalies.some((anomaly) => anomaly.severity === "critical" || anomaly.severity === "high") ||
    /\b(red|critical|severe|blocked)\b|high risk|major delay|overrun|over budget|behind by \d{2,}|variance.*\d{2,}%|approval missing|control failure/.test(text)
  ) {
    return "red";
  }

  if (
    anomalies.some((anomaly) => anomaly.severity === "medium") ||
    /\b(amber|at risk|warning|moderate)\b|delay|behind|slip|late|variance|forecast above|forecast exceeds|management attention|needs mitigation/.test(text)
  ) {
    return "amber";
  }

  if (/\b(green|on track|stable|within budget|low risk|compliant|complete)\b/.test(text)) {
    return "green";
  }

  return null;
}

function penaltyAdjustment(signal: string | null, penalty: number) {
  if (signal === "red") return Math.min(penalty, 12);
  if (signal === "amber") return Math.min(penalty, 8);
  return penalty;
}

function calculateEvidenceCoverage(documentCount: number, chunkCount: number) {
  if (documentCount === 0) return 0;
  return Math.max(0.15, Math.min(1, chunkCount / Math.max(documentCount * 3, 1)));
}

function titleCase(value: string) {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function latestDocumentDate(documents: DocumentDateRow[]) {
  const dates = documents
    .map((document) => document.document_date ?? document.created_at?.slice(0, 10))
    .filter((date): date is string => Boolean(date))
    .sort();

  return dates.at(-1) ?? null;
}
