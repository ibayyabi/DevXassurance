import Link from "next/link";
import { ArrowRight, Building2, CalendarDays, Clock3, ShieldCheck } from "lucide-react";

import { StatusPill } from "@/components/ui/status-pill";
import { DeleteProjectButton } from "@/features/projects/components/delete-project-button";
import {
  formatPortfolioDate,
  formatPortfolioPeriod,
  getPortfolioHealthPresentation,
  localizePortfolioHeadline,
  portfolioDomainConditionMeta,
  portfolioDomainLabels,
} from "@/features/projects/lib/portfolio";
import type { AssignedProject } from "@/features/projects/lib/queries";
import { canManageProject, roleLabels } from "@/features/projects/lib/roles";

const DOMAIN_ORDER = ["budget", "schedule", "risk"] as const;

const DOT_TONES = {
  ok: "bg-status-ok",
  warn: "bg-status-warn",
  critical: "bg-status-critical",
  neutral: "bg-status-neutral",
} as const;

export function ProjectCard({ project }: { project: AssignedProject }) {
  const health = getPortfolioHealthPresentation(project.healthStatus);
  const updated = formatPortfolioDate(project.updatedAt);
  const periodLabel = formatPortfolioPeriod(project.reportingPeriod);
  const headline = localizePortfolioHeadline(project.assuranceHeadline);
  const orderedFindings = DOMAIN_ORDER.map((domain) =>
    project.domainFindings?.find((finding) => finding.domain === domain),
  ).filter((finding): finding is NonNullable<typeof finding> => Boolean(finding));

  return (
    <article className="rounded-xl border border-ui-border bg-surface p-5 transition-colors hover:border-ink-muted/35">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
            <span className="inline-flex min-w-0 items-center gap-2">
              <Building2 className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
              <span className="truncate">{project.organizationName}</span>
            </span>
            {project.snapshotStatus === "stale" && (
              <span className="text-xs font-medium text-status-warn-text">
                Perlu pembaruan snapshot
              </span>
            )}
          </div>

          <h2 className="mt-2.5 truncate text-xl font-semibold tracking-tight text-ink sm:text-2xl">
            {project.projectName}
          </h2>

          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-ink-muted">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-ink-muted/75" aria-hidden="true" />
              {roleLabels[project.role]}
            </span>
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <Clock3 className="h-4 w-4 text-ink-muted/75" aria-hidden="true" />
              {updated}
            </span>
            {periodLabel && (
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <CalendarDays className="h-4 w-4 text-ink-muted/75" aria-hidden="true" />
                Cut-off {periodLabel}
              </span>
            )}
          </div>

          {orderedFindings.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-ui-border pt-3 text-xs">
              {orderedFindings.map((finding) => {
                const domainLabel = portfolioDomainLabels[finding.domain] ?? finding.domain;
                const conditionMeta = portfolioDomainConditionMeta[finding.condition] ?? {
                  label: finding.condition,
                  tone: "neutral" as const,
                };
                return (
                  <span
                    key={finding.domain}
                    className="inline-flex items-center gap-1.5 text-ink-muted"
                  >
                    <span className="font-medium text-ink">{domainLabel}:</span>
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${DOT_TONES[conditionMeta.tone]}`}
                      aria-hidden="true"
                    />
                    <span>{conditionMeta.label}</span>
                  </span>
                );
              })}
            </div>
          )}

          {headline && (
            <p className="mt-3 max-w-2xl text-sm leading-6 text-ink-muted">
              {headline}
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-row items-center justify-between gap-3 sm:flex-col sm:items-end">
          <StatusPill tone={health.tone} dot>
            {health.label}
          </StatusPill>
          <Link
            href={`/app/projects/${project.projectId}/dashboard`}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-ui-border bg-surface px-4 text-sm font-semibold text-ink transition-colors hover:bg-plan-track focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 active:translate-y-px"
          >
            Buka proyek
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {canManageProject(project.role) && (
        <div className="mt-4 flex justify-end border-t border-ui-border pt-3.5">
          <DeleteProjectButton
            projectId={project.projectId}
            projectName={project.projectName}
          />
        </div>
      )}
    </article>
  );
}
