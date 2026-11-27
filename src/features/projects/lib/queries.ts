import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { createClient } from "@/lib/supabase/server";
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

type ProjectMemberRow = {
  role: ProjectRole;
  projects: {
    id: string;
    name: string;
    health_status: string | null;
    updated_at: string | null;
    organizations: {
      name: string;
    } | null;
  } | null;
};

export async function requireUser() {
  await connection();

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();

  if (error || !data?.claims?.sub) {
    redirect("/login");
  }

  return {
    supabase,
    user: {
      id: data.claims.sub,
      email: typeof data.claims.email === "string" ? data.claims.email : "",
    },
  };
}

export async function getAssignedProjects(): Promise<AssignedProject[]> {
  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .from("project_members")
    .select(
      "role, projects(id, name, health_status, updated_at, organizations(name))",
    )
    .order("created_at", { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  const assigned = ((data ?? []) as unknown as ProjectMemberRow[])
    .filter((row) => row.projects)
    .map((row) => ({
      projectId: row.projects!.id,
      projectName: row.projects!.name,
      organizationName: row.projects!.organizations?.name ?? "Organisasi proyek",
      role: row.role,
      healthStatus: row.projects!.health_status,
      assuranceHeadline: null,
      reportingPeriod: null,
      updatedAt: row.projects!.updated_at,
    }));

  if (assigned.length === 0) return assigned;

  const projectIds = assigned.map((project) => project.projectId);
  const [
    { data: snapshots, error: snapshotError },
    { data: reviews, error: reviewError },
  ] = await Promise.all([
    supabase
      .from("assurance_assessment_snapshots")
      .select("id, project_id, cutoff, status, findings, published_at, generation")
      .in("project_id", projectIds)
      .is("superseded_at", null)
      .order("cutoff", { ascending: false })
      .order("generation", { ascending: false }),
    supabase
      .from("assurance_reviews")
      .select("id, project_id, reporting_period, status, analysis_metadata, updated_at")
      .in("project_id", projectIds)
      .order("reporting_period", { ascending: false }),
  ]);

  if (snapshotError) throw new Error(snapshotError.message);
  if (reviewError) throw new Error(reviewError.message);

  const latestSnapshotByProject = new Map<string, SnapshotSummaryInput>();
  for (const snapshot of (snapshots ?? []) as SnapshotRow[]) {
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
  for (const review of (reviews ?? []) as ReviewSummaryRow[]) {
    if (!latestReviewByProject.has(review.project_id)) {
      latestReviewByProject.set(review.project_id, review);
    }
  }

  const reviewIds = [...latestReviewByProject.values()].map((review) => review.id);
  const { data: findings, error: findingError } = reviewIds.length
    ? await supabase
        .from("assurance_findings")
        .select("review_id, domain, condition, headline")
        .in("review_id", reviewIds)
    : { data: [], error: null };
  if (findingError) throw new Error(findingError.message);

  return assigned.map((project) => {
    const latestSnapshot = latestSnapshotByProject.get(project.projectId) ?? null;
    const latestReviewRow = latestReviewByProject.get(project.projectId);
    const latestReview: ReviewSummaryInput | null = latestReviewRow
      ? {
          reportingPeriod: latestReviewRow.reporting_period,
          status: latestReviewRow.status,
          updatedAt: latestReviewRow.updated_at,
          hasPublishedSuccess: Boolean(latestReviewRow.analysis_metadata?.last_success),
          findings: (findings ?? [])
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
  const { supabase, user } = await requireUser();
  const { data, error } = await supabase
    .from("project_members")
    .select(
      "role, projects(id, name, health_status, updated_at, organizations(name))",
    )
    .eq("project_id", projectId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  const row = data as unknown as ProjectMemberRow | null;

  if (!row?.projects) {
    notFound();
  }

  return {
    supabase,
    user,
    membership: {
      projectId: row.projects.id,
      projectName: row.projects.name,
      organizationName: row.projects.organizations?.name ?? "Organisasi proyek",
      role: row.role,
      healthStatus: row.projects.health_status,
      assuranceHeadline: null,
      reportingPeriod: null,
      updatedAt: row.projects.updated_at,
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
