"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Search,
  ShieldAlert,
  X,
  XCircle,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import {
  createManagementAction,
  markAnomalyFalsePositive,
  markAnomalyReviewed,
} from "@/features/anomalies/actions/anomaly-actions";
import {
  ANOMALIES_PAGE_SIZE,
  anomalyCategories,
  anomalyCategoryLabels,
  anomalySeverities,
  anomalySeverityLabels,
  anomalySeverityTones,
  anomalyStatuses,
  anomalyStatusLabels,
  anomalyStatusTones,
  filterAndSortAnomalies,
  formatAbsenceType,
  formatAnomalyStatus,
  formatImpactRating,
  severityRank,
  type AnomalyCategory,
  type AnomalySeverity,
  type AnomalyStatus,
} from "@/features/anomalies/lib/constants";
import type { Anomaly } from "@/features/anomalies/lib/queries";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChip } from "@/components/ui/filter-chip";
import { Input } from "@/components/ui/input";
import { MetaPill, StatusPill } from "@/components/ui/status-pill";

export function AnomalyWorkspace({
  projectId,
  anomalies,
  initialSelectedId,
}: {
  projectId: string;
  anomalies: Anomaly[];
  initialSelectedId?: string | null;
}) {
  const [category, setCategory] = useState<AnomalyCategory | "all">("all");
  const [severity, setSeverity] = useState<AnomalySeverity | "all">("all");
  const [status, setStatus] = useState<AnomalyStatus | "all">("all");
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(ANOMALIES_PAGE_SIZE);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedId && anomalies.some((anomaly) => anomaly.id === initialSelectedId)
      ? initialSelectedId
      : null,
  );

  const visibleAnomalies = useMemo(
    () => filterAndSortAnomalies(anomalies, { category, severity, status, query }),
    [anomalies, category, severity, status, query],
  );
  const displayedAnomalies = visibleAnomalies.slice(0, visibleCount);
  const remaining = visibleAnomalies.length - displayedAnomalies.length;
  const selected =
    visibleAnomalies.find((anomaly) => anomaly.id === selectedId) ??
    visibleAnomalies[0] ??
    null;
  const filtersActive =
    category !== "all" || severity !== "all" || status !== "all" || query.trim() !== "";

  const criticalCount = anomalies.filter(
    (anomaly) => anomaly.severity === "critical",
  ).length;
  const highCount = anomalies.filter((anomaly) => anomaly.severity === "high").length;
  const openCount = anomalies.filter((anomaly) => anomaly.status === "open").length;

  function resetFilters() {
    setCategory("all");
    setSeverity("all");
    setStatus("all");
    setQuery("");
    setVisibleCount(ANOMALIES_PAGE_SIZE);
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 divide-x divide-y divide-ui-border overflow-hidden rounded-xl border border-ui-border bg-surface sm:grid-cols-4 sm:divide-y-0">
        <SummaryCell label="Total anomali" value={anomalies.length} />
        <SummaryCell
          label="Kritis"
          value={criticalCount}
          tone={criticalCount > 0 ? "text-status-critical-text" : "text-ink"}
        />
        <SummaryCell
          label="Tinggi"
          value={highCount}
          tone={highCount > 0 ? "text-status-warn-text" : "text-ink"}
        />
        <SummaryCell label="Terbuka" value={openCount} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(340px,0.9fr)]">
        <section className="rounded-xl border border-ui-border bg-surface">
          <div className="space-y-3 border-b border-ui-border p-4">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative min-w-0 flex-1">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  aria-label="Cari anomali"
                  placeholder="Cari judul atau item terdampak..."
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setVisibleCount(ANOMALIES_PAGE_SIZE);
                  }}
                  className="pl-8 pr-8"
                />
                {query ? (
                  <button
                    type="button"
                    aria-label="Hapus pencarian"
                    onClick={() => {
                      setQuery("");
                      setVisibleCount(ANOMALIES_PAGE_SIZE);
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <div className="flex gap-2">
                <select
                  aria-label="Filter keparahan"
                  value={severity}
                  onChange={(event) => {
                    setSeverity(event.target.value as AnomalySeverity | "all");
                    setVisibleCount(ANOMALIES_PAGE_SIZE);
                  }}
                  className="h-9 rounded-md border border-ui-border bg-surface px-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <option value="all">{anomalySeverityLabels.all}</option>
                  {anomalySeverities.map((item) => (
                    <option key={item} value={item}>
                      {anomalySeverityLabels[item]}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter status"
                  value={status}
                  onChange={(event) => {
                    setStatus(event.target.value as AnomalyStatus | "all");
                    setVisibleCount(ANOMALIES_PAGE_SIZE);
                  }}
                  className="h-9 rounded-md border border-ui-border bg-surface px-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <option value="all">{anomalyStatusLabels.all}</option>
                  {anomalyStatuses.map((item) => (
                    <option key={item} value={item}>
                      {anomalyStatusLabels[item]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(["all", ...anomalyCategories] as const).map((item) => (
                <FilterChip
                  key={item}
                  pressed={category === item}
                  onToggle={() => {
                    setCategory(item);
                    setVisibleCount(ANOMALIES_PAGE_SIZE);
                  }}
                >
                  {anomalyCategoryLabels[item]}
                </FilterChip>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
              <span className="tabular-nums">
                Menampilkan {displayedAnomalies.length} dari {visibleAnomalies.length}{" "}
                anomali
              </span>
              {filtersActive ? (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="rounded font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  Reset filter
                </button>
              ) : null}
            </div>
          </div>

          {displayedAnomalies.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={AlertTriangle}
                title="Tidak ada anomali yang cocok"
                description="Ubah kata kunci atau longgarkan filter untuk melihat anomali lain."
                action={
                  filtersActive ? (
                    <Button type="button" variant="outline" onClick={resetFilters}>
                      Reset filter
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              <div className="divide-y divide-ui-border">
                {displayedAnomalies.map((anomaly) => (
                  <button
                    key={anomaly.id}
                    type="button"
                    aria-pressed={selected?.id === anomaly.id}
                    onClick={() => setSelectedId(anomaly.id)}
                    className={`flex w-full flex-col gap-1.5 border-s-2 px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${
                      selected?.id === anomaly.id
                        ? "border-s-brand bg-brand-soft/40"
                        : "border-s-transparent hover:bg-base/70"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="min-w-0 text-sm font-semibold text-ink">
                        {anomaly.title}
                      </p>
                      <StatusPill tone={anomalySeverityTones[anomaly.severity]} dot>
                        {anomalySeverityLabels[anomaly.severity]}
                      </StatusPill>
                    </div>
                    <p className="line-clamp-2 text-xs text-ink-muted">
                      {anomaly.affectedItem}
                    </p>
                    <p className="text-xs text-ink-muted">
                      {anomalyCategoryLabels[anomaly.category]} · Dampak{" "}
                      {formatImpactRating(anomaly.impactRating)} ·{" "}
                      {formatAnomalyStatus(anomaly.status)}
                    </p>
                  </button>
                ))}
              </div>

              {remaining > 0 ? (
                <div className="border-t border-ui-border p-3">
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={() => setVisibleCount((count) => count + ANOMALIES_PAGE_SIZE)}
                  >
                    Muat lebih banyak ({Math.min(ANOMALIES_PAGE_SIZE, remaining)} lagi ·
                    sisa {remaining})
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </section>

        <AnomalyDetail projectId={projectId} anomaly={selected} />
      </div>
    </div>
  );
}

function SummaryCell({
  label,
  value,
  tone = "text-ink",
}: {
  label: string;
  value: number;
  tone?: string;
}) {
  return (
    <div className="px-4 py-3">
      <p className={`text-2xl font-semibold tracking-tight tabular-nums ${tone}`}>
        {value}
      </p>
      <p className="mt-0.5 text-xs font-medium text-ink-muted">{label}</p>
    </div>
  );
}

function AnomalyDetail({
  projectId,
  anomaly,
}: {
  projectId: string;
  anomaly: Anomaly | null;
}) {
  if (!anomaly) {
    return (
      <section className="rounded-xl border border-ui-border bg-surface p-5 xl:sticky xl:top-20 xl:self-start">
        <h2 className="text-base font-semibold text-ink">Detail anomali</h2>
        <p className="mt-2 text-sm leading-6 text-ink-muted">
          Pilih satu anomali pada daftar untuk memeriksa bukti, dampak, dan tindakan
          yang disarankan.
        </p>
      </section>
    );
  }

  return (
    <section className="rounded-xl border border-ui-border bg-surface p-5 xl:sticky xl:top-20 xl:self-start">
      <div className="flex flex-col gap-2 border-b border-ui-border pb-4">
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 text-lg font-semibold text-ink">{anomaly.title}</h2>
          <StatusPill tone={anomalySeverityTones[anomaly.severity]} dot>
            {anomalySeverityLabels[anomaly.severity]}
          </StatusPill>
        </div>
        <p className="text-sm leading-6 text-ink-muted">{anomaly.affectedItem}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <MetaPill>{anomalyCategoryLabels[anomaly.category]}</MetaPill>
          <StatusPill tone={anomalyStatusTones[anomaly.status]}>
            {formatAnomalyStatus(anomaly.status)}
          </StatusPill>
        </div>
      </div>

      <div className="mt-4 grid gap-3">
        <DetailBlock
          icon={<AlertTriangle className="h-4 w-4" />}
          title="Bukti"
          body={`${anomaly.explanation} Sumber bukti: ${anomaly.evidenceCount}. Label ketidakhadiran: ${formatAbsenceType(anomaly.absenceType)}.`}
        />
        <DetailBlock
          icon={<ShieldAlert className="h-4 w-4" />}
          title="Dampak"
          body={`${anomaly.impact} Peringkat dampak: ${formatImpactRating(anomaly.impactRating)}.`}
        />
        <DetailBlock
          icon={<CheckCircle2 className="h-4 w-4" />}
          title="Tindakan yang Disarankan"
          body={anomaly.recommendedAction}
        />
        {anomaly.suggestedOwners.length > 0 && (
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-muted">
              Penanggung jawab yang disarankan
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {anomaly.suggestedOwners.map((owner) => (
                <MetaPill key={owner}>{owner}</MetaPill>
              ))}
            </div>
          </div>
        )}
      </div>

      <form
        key={anomaly.id}
        action={createManagementAction}
        className="mt-4 grid gap-3 rounded-lg border border-ui-border p-3"
      >
        <p className="text-sm font-semibold text-ink">Buat tindakan</p>
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="anomalyId" value={anomaly.id} />
        <label className="grid gap-1 text-xs font-medium text-ink-muted">
          Judul tindakan
          <Input name="title" defaultValue={anomaly.recommendedAction} required />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-xs font-medium text-ink-muted">
            Penanggung jawab
            <Input name="ownerName" placeholder="Nama penanggung jawab" required />
          </label>
          <label className="grid gap-1 text-xs font-medium text-ink-muted">
            Tenggat
            <Input name="dueDate" type="date" required />
          </label>
        </div>
        <label className="grid gap-1 text-xs font-medium text-ink-muted">
          Prioritas
          <select
            name="priority"
            defaultValue={
              severityRank[anomaly.severity] >= severityRank.high ? "high" : "medium"
            }
            className="h-9 rounded-md border border-ui-border bg-surface px-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <option value="high">Tinggi</option>
            <option value="medium">Sedang</option>
            <option value="low">Rendah</option>
          </select>
        </label>
        <Button type="submit">Buat Tindakan</Button>
      </form>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <form action={markAnomalyReviewed}>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="anomalyId" value={anomaly.id} />
          <Button type="submit" variant="outline" className="w-full">
            Tandai Sudah Ditinjau
          </Button>
        </form>
        <form action={markAnomalyFalsePositive}>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="anomalyId" value={anomaly.id} />
          <Button type="submit" variant="outline" className="w-full">
            <XCircle className="h-4 w-4" />
            Positif Palsu
          </Button>
        </form>
      </div>
    </section>
  );
}

function DetailBlock({
  icon,
  title,
  body,
}: {
  icon: ReactNode;
  title: string;
  body: string;
}) {
  return (
    <div className="rounded-lg bg-base p-3">
      <div className="flex items-center gap-2 text-sm font-semibold text-ink">
        {icon}
        {title}
      </div>
      <p className="mt-1.5 text-sm leading-6 text-ink-muted">{body}</p>
    </div>
  );
}
