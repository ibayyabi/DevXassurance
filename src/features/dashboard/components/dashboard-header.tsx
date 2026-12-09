"use client";

import { Check, ChevronDown, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { recalculateAutomaticAssessment } from "@/features/dashboard/actions/assessment-actions";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatCutoffDate } from "@/features/dashboard/lib/format";

export type AssessmentPeriod = {
  cutoff: string;
  status: string;
  pending: boolean;
};

/** Period state in words, so a selected cut-off never looks complete by accident. */
function periodStateSuffix(period: AssessmentPeriod): string {
  if (period.pending) return " · memperbarui";
  if (period.status === "failed") return " · gagal dihitung";
  if (period.status === "stale") return " · data berubah";
  if (period.status === "partial") return " · belum lengkap";
  return "";
}

/**
 * Period chooser as an anchored overlay. The trigger keeps the current cut-off
 * visible; the panel overlays the page instead of reflowing the header, closes
 * on Escape or an outside click, scrolls when the project has many periods, and
 * stays inside the viewport at narrow widths.
 */
export function AssessmentPeriodSelect({
  projectId,
  selectedCutoff,
  periods,
  archivedPeriods = [],
}: {
  projectId: string;
  selectedCutoff: string | null;
  periods: AssessmentPeriod[];
  archivedPeriods?: AssessmentPeriod[];
}) {
  if (periods.length === 0 && archivedPeriods.length === 0) return null;
  const all = [...periods, ...archivedPeriods];
  const selected = all.find((period) => period.cutoff === selectedCutoff) ?? null;
  const label = selected ? formatCutoffDate(selected.cutoff) : "Pilih periode";

  const renderItem = (period: AssessmentPeriod) => {
    const current = period.cutoff === selectedCutoff;
    return (
      <DropdownMenuItem key={period.cutoff} asChild>
        <a
          href={`/app/projects/${encodeURIComponent(projectId)}/dashboard?assessment=${encodeURIComponent(period.cutoff)}`}
          aria-current={current ? "page" : undefined}
          className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-xs font-medium tabular-nums text-ink outline-none ${
            current ? "bg-brand-soft/60" : ""
          }`}
        >
          <span className="min-w-0 break-words">
            {formatCutoffDate(period.cutoff)}
            <span className="font-normal text-ink-muted">{periodStateSuffix(period)}</span>
          </span>
          {current ? <Check className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" /> : null}
        </a>
      </DropdownMenuItem>
    );
  };

  return (
    <nav aria-label="Navigasi periode asesmen otomatis" className="min-w-0">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-md border border-ui-border bg-surface px-2.5 text-xs font-medium text-ink transition-colors hover:bg-plan-track focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-base"
          >
            <span className="shrink-0 text-ink-muted">Periode ·</span>
            <span className="truncate font-semibold tabular-nums">{label}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-72 max-w-[calc(100vw-1.5rem)] overflow-y-auto p-1.5"
        >
          <DropdownMenuLabel className="px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">
            Periode asesmen
          </DropdownMenuLabel>
          {periods.map(renderItem)}
          {archivedPeriods.length > 0 ? (
            <>
              <DropdownMenuSeparator className="my-1 h-px bg-ui-border" />
              <DropdownMenuLabel className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">
                Periode lebih lama
              </DropdownMenuLabel>
              {archivedPeriods.map(renderItem)}
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  );
}

/**
 * The server action is awaited by the transition itself, so the pending label
 * always clears when the action resolves or rejects, then the dashboard data is
 * refreshed without waiting for a manual reload.
 */
function RecalculateButton({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const recalculate = () => {
    if (pending) return;
    startTransition(async () => {
      const data = new FormData();
      data.set("projectId", projectId);
      try {
        await recalculateAutomaticAssessment(data);
        router.refresh();
      } catch (error) {
        console.error("Automatic assessment recalculation failed", error);
      }
    });
  };
  return (
    <button
      type="button"
      onClick={recalculate}
      disabled={pending}
      aria-busy={pending}
      className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-ui-border bg-surface px-2.5 text-xs font-medium text-ink transition-colors hover:bg-plan-track focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-base disabled:cursor-not-allowed disabled:opacity-60"
    >
      <RefreshCw
        className={pending ? "h-3.5 w-3.5 shrink-0 animate-spin" : "h-3.5 w-3.5 shrink-0"}
        aria-hidden="true"
      />
      {pending ? "Menghitung…" : "Hitung ulang"}
    </button>
  );
}

/**
 * The one header for the automatic overview: it names the view and the period
 * being viewed. Whether the evidence is sufficient belongs beside the findings,
 * not beside the date control.
 */
export function DashboardHeader({
  projectId,
  cutoff,
  updatedAt,
  pending,
  failed,
  periods,
  archivedPeriods,
  canManage = false,
}: {
  projectId: string;
  cutoff: string | null;
  updatedAt: string | null;
  pending: boolean;
  failed: boolean;
  periods: AssessmentPeriod[];
  archivedPeriods?: AssessmentPeriod[];
  canManage?: boolean;
}) {
  const hasCutoff = Boolean(cutoff && /^\d{4}-\d{2}-\d{2}$/.test(cutoff));
  const hasSelector = periods.length > 0 || (archivedPeriods ?? []).length > 0;
  const facts = [
    // The selector shows the cut-off; state it here only when no selector exists.
    !hasSelector && hasCutoff ? `Periode: ${formatCutoffDate(cutoff as string)}` : null,
    updatedAt && /^\d{4}-\d{2}-\d{2}$/.test(updatedAt)
      ? `Diperbarui ${formatCutoffDate(updatedAt)}`
      : null,
  ].filter((fact): fact is string => Boolean(fact));

  return (
    <header className="grid min-w-0 gap-3 border-b border-ui-border pb-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-6">
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
          Ringkasan proyek
        </h1>
        {facts.length > 0 ? (
          <p className="text-sm leading-5 tabular-nums text-ink-muted">{facts.join(" · ")}</p>
        ) : null}
        {pending ? (
          <p role="status" className="text-sm leading-5 text-ink-muted">
            Asesmen sedang diperbarui.
          </p>
        ) : null}
        {failed ? (
          <p className="text-sm leading-5 text-status-critical-text">
            Asesmen periode ini gagal diproses.
          </p>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 justify-self-start sm:justify-self-end">
        {canManage ? <RecalculateButton projectId={projectId} /> : null}
        <AssessmentPeriodSelect
          projectId={projectId}
          selectedCutoff={cutoff}
          periods={periods}
          archivedPeriods={archivedPeriods}
        />
      </div>
    </header>
  );
}
