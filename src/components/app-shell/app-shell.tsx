"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Bot,
  Files,
  LayoutDashboard,
  Menu,
  ShieldAlert,
  TrendingUp,
  Users,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AssignedProject } from "@/features/projects/lib/queries";
import { roleLabels } from "@/features/projects/lib/roles";

const navItems = [
  { label: "Ringkasan", href: "dashboard", icon: LayoutDashboard },
  { label: "Dokumen Bukti", href: "documents", icon: Files },
  { label: "Laporan", href: "reports", icon: BarChart3 },
  { label: "Asisten AI", href: "assistant", icon: Bot },
  { label: "Tren", href: "trends", icon: TrendingUp },
  { label: "Tim & Pengaturan", href: "members", icon: Users },
];

export function AppShell({
  project,
  userEmail,
  children,
}: {
  project: AssignedProject;
  userEmail: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const mobileNavRef = useRef<HTMLElement>(null);
  const projectRoot = `/app/projects/${project.projectId}`;

  // The mobile nav is a horizontal scroller; keep the current route visible
  // instead of leaving its label clipped at the viewport edge.
  useEffect(() => {
    if (!window.matchMedia("(max-width: 767px)").matches) return;
    mobileNavRef.current
      ?.querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [pathname]);

  return (
    <div className="min-h-dvh bg-base text-ink">
      <div className="flex min-h-dvh">
        <aside
          className={cn(
            "sticky top-0 hidden h-dvh shrink-0 flex-col bg-sidebar px-3 py-4 text-sidebar-text md:flex",
            collapsed ? "w-20" : "w-64",
          )}
        >
          <div className="flex items-center justify-between gap-3 px-2">
            {!collapsed && (
              <Link href="/app/projects" className="font-semibold tracking-tight">
                XAssurance PMO
              </Link>
            )}
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="text-sidebar-text hover:bg-sidebar-hover hover:text-sidebar-text focus-visible:ring-sidebar-text"
              aria-label={collapsed ? "Buka navigasi" : "Ciutkan navigasi"}
              onClick={() => setCollapsed((value) => !value)}
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </Button>
          </div>

          <nav className="mt-8 grid gap-1">
            {navItems.map((item) => {
              const href = `${projectRoot}/${item.href}`;
              const active = pathname === href || pathname.startsWith(`${href}/`);
              const Icon = item.icon;

              return (
                <Link
                  key={item.href}
                  href={href}
                  title={collapsed ? item.label : undefined}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex h-10 items-center gap-3 rounded-md border-s-2 border-transparent px-3 text-sm font-medium text-sidebar-muted outline-none transition-colors hover:bg-sidebar-hover hover:text-sidebar-text focus-visible:ring-2 focus-visible:ring-sidebar-text",
                    active &&
                      "border-s-brand-foreground bg-brand font-semibold text-brand-foreground hover:bg-brand hover:text-brand-foreground",
                    collapsed && "justify-center",
                  )}
                >
                  <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                  {!collapsed && <span>{item.label}</span>}
                </Link>
              );
            })}
          </nav>

          <Link
            href="/app/projects"
            aria-label="Ganti proyek"
            className={cn(
              "mt-auto flex items-center gap-3 rounded-md border border-sidebar-muted/30 px-3 py-2.5 text-sm text-sidebar-muted outline-none transition-colors hover:border-sidebar-muted/60 hover:text-sidebar-text focus-visible:ring-2 focus-visible:ring-sidebar-text",
              collapsed && "justify-center",
            )}
          >
            <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
            {!collapsed && <span>Ganti proyek</span>}
          </Link>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-ink focus:shadow-sm focus:ring-2 focus:ring-brand"
          >
            Lewati ke konten
          </a>
          <header className="sticky top-0 z-20 border-b border-ui-border bg-surface/95 px-4 py-2.5 backdrop-blur md:px-7">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="truncate text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">
                  {project.organizationName}
                </p>
                <p className="truncate text-sm font-semibold text-ink">
                  {project.projectName}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="hidden text-right text-xs leading-5 sm:block">
                  <p className="font-medium text-ink">{userEmail}</p>
                  <p className="text-ink-muted">{roleLabels[project.role]}</p>
                </div>
              </div>
            </div>
            <nav
              ref={mobileNavRef}
              aria-label="Navigasi proyek"
              className="mt-2 flex gap-1 overflow-x-auto border-t border-ui-border pt-2 md:hidden"
            >
              {navItems.map((item) => {
                const href = `${projectRoot}/${item.href}`;
                const active = pathname === href || pathname.startsWith(`${href}/`);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-ink-muted",
                      active && "bg-brand-soft/70 font-semibold text-ink",
                    )}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          </header>
          <main
            id="main-content"
            className="w-full flex-1 px-4 py-5 md:px-7 md:py-6"
          >
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
