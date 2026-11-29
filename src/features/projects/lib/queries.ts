import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { getCurrentUser } from "@/lib/auth/session";
import { query, queryOne } from "@/lib/db/pool";
import {
  deriveProjectPortfolioCondition,
  type ProjectDomainSummary,
  type ReviewSummaryInput,
  type SnapshotSummaryInput,
} from "./portfolio";
import type { ProjectRole } from "./roles";

export type AssignedProject = {
  projectId: string;
  projectName: string;
  organizationName: string;
  role: ProjectRole;
  healthStatus: string | null;
  assuranceHeadline: string | null;
  reportingPeriod: string | null;
  updatedAt: string | null;
  snapshotStatus?: "complete" | "partial" | "stale" | "failed" | null;
  domainFindings?: ProjectDomainSummary[];
};

type SnapshotRow = {
  id: string;
  project_id: string;
  cutoff: string;
  status: "complete" | "partial" | "stale" | "failed";
  findings: unknown;
  published_at: string | null;
  generation: number;
};

type ReviewSummaryRow = {
  id: string;
  project_id: string;
  reporting_period: string;
  status: string | null;
  analysis_metadata: { last_success?: unknown } | null;
  updated_at: string | null;
};

type MembershipRow = {
  role: ProjectRole;
  project_id: string;
  project_name: string;
  health_status: string | null;
  project_updated_at: string | null;
  organization_name: string | null;
};

export async function requireUser() {
  await connection();

  const current = await getCurrentUser();
  if (!current) {
    redirect("/login");
  }

  return {
    user: {
      id: current.id,
      email: current.email,
    },
  };
}

export async function getAssignedProjects(): Promise<AssignedProject[]> {
  const { user } = await requireUser();

  const assignedRows = await query<MembershipRow>(
    `select pm.role,
            p.id as project_id,
            p.name as project_name,
            p.health_status,
            p.updated_at::text as project_updated_at,
            o.name as organization_name
       from public.project_members pm
       join public.projects p on p.id = pm.project_id
       left join public.organizations o on o.id = p.organization_id
      where pm.user_id = $1::uuid
      order by pm.created_at asc`,
    [user.id],
  );

  const assigned = assignedRows.map((row) => ({
    projectId: row.project_id,
    projectName: row.project_name,
    organizationName: row.organization_name ?? "Organisasi proyek",
    role: row.role,
    healthStatus: row.health_status,
    assuranceHeadline: null,
    reportingPeriod: null,
    updatedAt: row.project_updated_at,
  }));

  if (assigned.length === 0) return assigned;

  const projectIds = assigned.map((project) => project.projectId);
  const [snapshots, reviews] = await Promise.all([
    query<SnapshotRow>(
      `select id, project_id, cutoff::text as cutoff, status, findings,
              published_at::text as published_at, generation
         from public.assurance_assessment_snapshots
        where project_id = any($1::uuid[])
          and superseded_at is null
        order by cutoff desc, generation desc`,
      [projectIds],
    ),
    query<ReviewSummaryRow>(
      `select id, project_id, reporting_period::text as reporting_period, status,
              analysis_metadata, updated_at::text as updated_at
         from public.assurance_reviews
        where project_id = any($1::uuid[])
        order by reporting_period desc`,
      [projectIds],
    ),
  ]);

  const latestSnapshotByProject = new Map<string, SnapshotSummaryInput>();
  for (const snapshot of snapshots) {
    if (!latestSnapshotByProject.has(snapshot.project_id)) {
      latestSnapshotByProject.set(snapshot.project_id, {
        cutoff: snapshot.cutoff,
        status: snapshot.status,
        publishedAt: snapshot.published_at,
        findings: parseSnapshotFindings(snapshot.findings),
      });
    }
  }

  const latestReviewByProject = new Map<string, ReviewSummaryRow>();
  for (const review of reviews) {
    if (!latestReviewByProject.has(review.project_id)) {
      latestReviewByProject.set(review.project_id, review);
    }
  }

  const reviewIds = [...latestReviewByProject.values()].map((review) => review.id);
  const findings = reviewIds.length
    ? await query<{ review_id: string; domain: string; condition: string; headline: string | null }>(
        `select review_id, domain, condition, headline
           from public.assurance_findings
          where review_id = any($1::uuid[])`,
        [reviewIds],
      )
    : [];

  return assigned.map((project) => {
    const latestSnapshot = latestSnapshotByProject.get(project.projectId) ?? null;
    const latestReviewRow = latestReviewByProject.get(project.projectId);
    const latestReview: ReviewSummaryInput | null = latestReviewRow
      ? {
          reportingPeriod: latestReviewRow.reporting_period,
          status: latestReviewRow.status,
          updatedAt: latestReviewRow.updated_at,
          hasPublishedSuccess: Boolean(latestReviewRow.analysis_metadata?.last_success),
          findings: findings
            .filter((finding) => finding.review_id === latestReviewRow.id)
            .map((finding) => ({
              domain: finding.domain,
              condition: finding.condition,
              headline: finding.headline ?? null,
            })),
        }
      : null;

    const derived = deriveProjectPortfolioCondition({
      fallbackHealthStatus: project.healthStatus,
      fallbackUpdatedAt: project.updatedAt,
      latestSnapshot,
      latestReview,
    });

    return {
      ...project,
      healthStatus: derived.healthStatus,
      assuranceHeadline: derived.assuranceHeadline,
      reportingPeriod: derived.reportingPeriod,
      updatedAt: derived.updatedAt,
      snapshotStatus: derived.snapshotStatus,
      domainFindings: derived.domainFindings,
    };
  });
}

export async function requireProjectMembership(projectId: string) {
  const { user } = await requireUser();
  const row = await queryOne<MembershipRow>(
    `select pm.role,
            p.id as project_id,
            p.name as project_name,
            p.health_status,
            p.updated_at::text as project_updated_at,
            o.name as organization_name
       from public.project_members pm
       join public.projects p on p.id = pm.project_id
       left join public.organizations o on o.id = p.organization_id
      where pm.project_id = $1::uuid
        and pm.user_id = $2::uuid
      limit 1`,
    [projectId, user.id],
  );

  if (!row) {
    notFound();
  }

  return {
    user,
    membership: {
      projectId: row.project_id,
      projectName: row.project_name,
      organizationName: row.organization_name ?? "Organisasi proyek",
      role: row.role,
      healthStatus: row.health_status,
      assuranceHeadline: null,
      reportingPeriod: null,
      updatedAt: row.project_updated_at,
    } satisfies AssignedProject,
  };
}

function parseSnapshotFindings(raw: unknown): ProjectDomainSummary[] {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as {
      domain?: unknown;
      condition?: unknown;
      headline?: unknown;
    };
    if (typeof item.domain !== "string" || typeof item.condition !== "string") {
      return [];
    }
    return [
      {
        domain: item.domain,
        condition: item.condition,
        headline: typeof item.headline === "string" ? item.headline : null,
      },
    ];
  });
}
