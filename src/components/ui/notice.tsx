import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { StatusTone } from "@/components/ui/status-pill";

const noticeTones = {
  neutral: "border-ui-border bg-surface text-ink-muted",
  warn: "border-status-warn/35 bg-status-warn-bg/55 text-status-warn-text",
  critical: "border-status-critical/40 bg-status-critical-bg/60 text-status-critical-text",
  brand: "border-brand/30 bg-brand-soft/50 text-ink",
} as const;

/**
 * Compact inline notice. Use for period/status exceptions and blockers that
 * should read as context, not as another card.
 */
export function Notice({
  tone = "neutral",
  icon: Icon,
  title,
  meta,
  children,
  className = "",
}: {
  tone?: Extract<StatusTone, "neutral" | "warn" | "critical" | "brand">;
  icon?: LucideIcon;
  title: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section
      role="status"
      className={`rounded-lg border px-3.5 py-2.5 text-xs leading-5 ${noticeTones[tone]} ${className}`}
    >
      <div className="flex items-start gap-2.5">
        {Icon ? <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : null}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <p className="text-sm font-semibold leading-5">{title}</p>
            {meta ? <p className="shrink-0 tabular-nums opacity-80">{meta}</p> : null}
          </div>
          {children}
        </div>
      </div>
    </section>
  );
}

/**
 * Native disclosure for secondary detail. The summary is keyboard reachable
 * and every item stays in the DOM when collapsed.
 */
export function Disclosure({
  summary,
  count,
  defaultOpen = false,
  className = "",
  children,
}: {
  summary: ReactNode;
  count?: number;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <details className={`group ${className}`} open={defaultOpen}>
      <summary className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-sm font-medium text-current underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
        <ChevronRight
          className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none"
          aria-hidden="true"
        />
        {summary}
        {typeof count === "number" ? <span className="tabular-nums">({count})</span> : null}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
