import type { ReactNode } from "react";

/**
 * The one visible page title per project view. The app shell keeps the project
 * name as chrome; this heading names the view the reader is in. Status and
 * period sit next to the title so they lead, including at mobile widths.
 */
export function PageHeader({
  eyebrow,
  title,
  description,
  aside,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <header className="border-b border-ui-border pb-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div className="min-w-0">
          {eyebrow ? (
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">
              {eyebrow}
            </p>
          ) : null}
          <h1 className="mt-1 text-balance text-2xl font-semibold tracking-tight text-ink">
            {title}
          </h1>
        </div>
        {aside ? <div className="flex min-w-0 flex-wrap items-center gap-2">{aside}</div> : null}
      </div>
      {description ? (
        <p className="mt-1.5 max-w-prose text-pretty text-sm leading-6 text-ink-muted">
          {description}
        </p>
      ) : null}
    </header>
  );
}
