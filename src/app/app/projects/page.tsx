import { Suspense } from "react";
import Link from "next/link";
import { FolderKanban, Plus, ShieldCheck } from "lucide-react";

import { LogoutButton } from "@/components/logout-button";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { createProject } from "@/features/projects/actions/project-actions";
import { ProjectCard } from "@/features/projects/components/project-card";
import { summarizePortfolioCounts } from "@/features/projects/lib/portfolio";
import {
  getAssignedProjects,
  requireUser,
} from "@/features/projects/lib/queries";

export default function ProjectsPage() {
  return (
    <Suspense fallback={<ProjectsLoading />}>
      <ProjectsList />
    </Suspense>
  );
}

async function ProjectsList() {
  const [projects, { user }] = await Promise.all([
    getAssignedProjects(),
    requireUser(),
  ]);
  const portfolio = summarizePortfolioCounts(projects);

  return (
    <main className="min-h-[100dvh] bg-base text-ink">
      <header className="border-b border-ui-border bg-surface">
        <div className="mx-auto flex min-h-[72px] w-full max-w-7xl items-center justify-between gap-5 px-5 py-3 sm:px-8">
          <Link
            href="/app/projects"
            className="inline-flex items-center gap-3 font-semibold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-4"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand text-brand-foreground">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            XAssurance PMO
          </Link>
          <div className="flex min-w-0 items-center gap-3">
            <p className="hidden max-w-64 truncate text-sm text-ink-muted sm:block">
              {user.email}
            </p>
            <LogoutButton />
          </div>
        </div>
      </header>

      <div className="mx-auto grid w-full max-w-7xl gap-10 px-5 py-10 sm:px-8 lg:grid-cols-[minmax(0,1fr)_380px] lg:py-14">
        <section className="min-w-0">
          <div className="flex flex-col gap-4 border-b border-ui-border pb-7 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">
                Portofolio proyek
              </p>
              <h1 className="mt-2 text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
                Proyek mana yang perlu perhatian?
              </h1>
              <p className="mt-3 max-w-2xl text-pretty text-base leading-7 text-ink-muted">
                Setiap proyek menampilkan kondisi terbaru berbasis bukti. Buka
                proyek untuk melihat perubahan, kesenjangan bukti, dan keputusan
                yang diperlukan.
              </p>
            </div>
            {projects.length > 0 && (
              <p className="shrink-0 text-sm font-medium tabular-nums text-ink-muted">
                {projects.length} proyek
              </p>
            )}
          </div>

          {projects.length > 0 && (
            <div className="mt-6 grid grid-cols-2 overflow-hidden rounded-xl border border-ui-border bg-surface sm:grid-cols-4">
              <PortfolioCount
                label="Kritis"
                value={portfolio.critical}
                tone={portfolio.critical > 0 ? "text-status-critical-text" : "text-ink"}
              />
              <PortfolioCount
                label="Perlu perhatian"
                value={portfolio.attention}
                tone={portfolio.attention > 0 ? "text-status-warn-text" : "text-ink"}
              />
              <PortfolioCount
                label="Sesuai rencana"
                value={portfolio.onTrack}
                tone={portfolio.onTrack > 0 ? "text-status-ok-text" : "text-ink"}
              />
              <PortfolioCount
                label="Bukti belum lengkap"
                value={portfolio.incomplete}
                tone="text-ink-muted"
              />
            </div>
          )}

          {projects.length > 0 ? (
            <div className="mt-6 grid gap-4">
              {projects.map((project) => (
                <ProjectCard key={project.projectId} project={project} />
              ))}
            </div>
          ) : (
            <EmptyState
              icon={FolderKanban}
              title="Belum ada proyek"
              description="Buat ruang kerja proyek pertama Anda. Ruang kerja dimulai dalam keadaan kosong dan menunggu dokumen bukti yang Anda unggah."
              className="mt-6 min-h-72 bg-surface p-7 sm:p-10"
            />
          )}
        </section>

        <aside className="lg:sticky lg:top-8 lg:self-start">
          <CreateProjectPanel />
        </aside>
      </div>
    </main>
  );
}

function PortfolioCount({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: string;
}) {
  return (
    <div className="border-ui-border px-5 py-4 [&:nth-child(-n+2)]:border-b [&:nth-child(odd)]:border-r sm:[&:nth-child(-n+2)]:border-b-0 sm:[&:not(:last-child)]:border-r">
      <p className={`text-3xl font-semibold tracking-tight tabular-nums ${tone}`}>
        {value}
      </p>
      <p className="mt-1 text-xs font-medium text-ink-muted">{label}</p>
    </div>
  );
}

function CreateProjectPanel() {
  return (
    <form
      action={createProject}
      className="rounded-xl border border-ui-border bg-surface p-5 sm:p-6"
    >
      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-plan-track text-ink-muted">
        <Plus className="h-5 w-5" aria-hidden="true" />
      </span>
      <h2 className="mt-5 text-xl font-semibold tracking-tight text-ink">
        Buat proyek baru
      </h2>
      <p className="mt-2 text-sm leading-6 text-ink-muted">
        Mulai ruang kerja kosong, lalu unggah dokumen proyek yang sudah Anda
        miliki.
      </p>

      <div className="mt-6 grid gap-5">
        <label className="grid gap-2 text-sm font-semibold text-ink">
          Nama proyek
          <Input
            name="projectName"
            placeholder="Contoh: Program Pemulihan Jalur Utara"
            required
            className="h-11 rounded-lg border-ui-border bg-surface px-4 font-normal shadow-none placeholder:text-ink-muted/70 focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/20"
          />
        </label>
        <label className="grid gap-2 text-sm font-semibold text-ink">
          Organisasi atau program
          <Input
            name="organizationName"
            placeholder="Contoh: Kantor Pengelolaan Proyek Infrastruktur"
            className="h-11 rounded-lg border-ui-border bg-surface px-4 font-normal shadow-none placeholder:text-ink-muted/70 focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/20"
          />
        </label>
        <Button
          type="submit"
          className="h-11 w-full rounded-lg bg-brand text-brand-foreground shadow-none hover:bg-brand/90 active:translate-y-px"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Buat proyek
        </Button>
      </div>
      <p className="mt-4 text-xs leading-5 text-ink-muted">
        Anda akan menjadi administrator proyek dan dapat menambahkan anggota tim
        kapan saja.
      </p>
    </form>
  );
}

function ProjectsLoading() {
  return (
    <main className="min-h-[100dvh] bg-base text-ink">
      <div className="h-[72px] border-b border-ui-border bg-surface" />
      <div className="mx-auto grid w-full max-w-7xl gap-10 px-5 py-10 sm:px-8 lg:grid-cols-[minmax(0,1fr)_380px] lg:py-14">
        <section>
          <div className="h-5 w-24 animate-pulse rounded bg-ui-border" />
          <div className="mt-4 h-10 w-64 animate-pulse rounded bg-ui-border" />
          <div className="mt-8 h-48 animate-pulse rounded-xl bg-surface" />
        </section>
        <div className="h-[430px] animate-pulse rounded-xl bg-surface" />
      </div>
    </main>
  );
}
