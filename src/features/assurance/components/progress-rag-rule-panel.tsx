import { SlidersHorizontal } from "lucide-react";

import { approveProgressRagRule } from "@/features/assurance/actions/progress-rag-rule-actions";
import type { ActiveProgressRagRule } from "@/features/assurance/lib/queries";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SectionCard } from "@/components/ui/section-card";
import { StatusPill } from "@/components/ui/status-pill";

function formatSignedPp(value: number) {
  return `${value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : value} pp`;
}

export function ProgressRagRulePanel({
  projectId,
  activeRule,
  canApprove,
}: {
  projectId: string;
  activeRule: ActiveProgressRagRule | null;
  canApprove: boolean;
}) {
  return (
    <div id="progress-rag-rule">
      <SectionCard
        icon={SlidersHorizontal}
        title="Aturan Status RAG Progres (Proyek)"
        subtitle="Status Sesuai Rencana / Perlu Perhatian / Kritis dihitung dari selisih Realisasi − Rencana (poin persentase) hanya setelah aturan versi proyek disetujui."
        aside={
          activeRule ? (
            <StatusPill tone="ok" dot>
              Aktif · {activeRule.ruleVersion}
            </StatusPill>
          ) : (
            <StatusPill tone="warn" dot>
              Belum ada aturan aktif
            </StatusPill>
          )
        }
      >
        {activeRule ? (
          <div className="rounded-xl border border-ui-border bg-base/50 p-4 text-sm">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold text-ink">
                Versi: <span className="tabular-nums">{activeRule.ruleVersion}</span>
              </span>
              <span className="rounded-md bg-status-ok-bg px-2 py-0.5 text-xs font-medium tabular-nums text-status-ok-text">
                Sesuai Rencana: ≥ {formatSignedPp(activeRule.amberBelowPp)}
              </span>
              <span className="rounded-md bg-status-warn-bg px-2 py-0.5 text-xs font-medium tabular-nums text-status-warn-text">
                Perlu Perhatian: &lt; {formatSignedPp(activeRule.amberBelowPp)} s/d {formatSignedPp(activeRule.redBelowPp)}
              </span>
              <span className="rounded-md bg-status-critical-bg px-2 py-0.5 text-xs font-medium tabular-nums text-status-critical-text">
                Kritis: &lt; {formatSignedPp(activeRule.redBelowPp)}
              </span>
            </div>
            <p className="mt-2 text-xs tabular-nums text-ink-muted">
              Disetujui {new Date(activeRule.approvedAt).toLocaleDateString("id-ID", { dateStyle: "medium" })}
              {activeRule.note ? ` · Catatan: ${activeRule.note}` : ""}
            </p>
          </div>
        ) : (
          <p className="rounded-xl bg-status-warn-bg p-3 text-pretty text-sm leading-relaxed text-status-warn-text">
            Tanpa aturan RAG progres proyek yang disetujui, nilai Rencana dan Realisasi tetap tampil tetapi status
            hitungnya tetap <span className="font-semibold">Belum dinilai</span>. Setujui ambang batas (misalnya Perlu
            Perhatian &lt; −5 pp, Kritis &lt; −10 pp) untuk mengaktifkan penilaian otomatis.
          </p>
        )}

        {canApprove ? (
          <form action={approveProgressRagRule} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input type="hidden" name="projectId" value={projectId} />
            <label className="text-xs font-medium text-ink-muted">
              Versi aturan
              <Input
                name="ruleVersion"
                placeholder={activeRule ? `${activeRule.ruleVersion}-rev` : "pmo-rag-v1"}
                defaultValue={activeRule ? "" : "pmo-rag-v1"}
                required
                maxLength={100}
                className="mt-1"
              />
            </label>
            <label className="text-xs font-medium text-ink-muted">
              Ambang Perlu Perhatian (&lt; pp)
              <Input
                name="amberBelowPp"
                type="number"
                step="0.1"
                min={-100}
                max={100}
                defaultValue={activeRule ? String(activeRule.amberBelowPp) : "-5"}
                required
                className="mt-1"
              />
            </label>
            <label className="text-xs font-medium text-ink-muted">
              Ambang Kritis (&lt; pp)
              <Input
                name="redBelowPp"
                type="number"
                step="0.1"
                min={-100}
                max={100}
                defaultValue={activeRule ? String(activeRule.redBelowPp) : "-10"}
                required
                className="mt-1"
              />
            </label>
            <label className="text-xs font-medium text-ink-muted">
              Catatan persetujuan (opsional)
              <Input
                name="note"
                placeholder="Sesuai kesepakatan PMO"
                maxLength={1000}
                className="mt-1"
              />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 sm:col-span-2 lg:col-span-4">
              <p className="text-xs leading-relaxed text-ink-muted">
                Menyetujui versi baru akan menggantikan versi aktif sebelumnya (riwayat tetap tersimpan) dan memicu
                evaluasi ulang snapshot otomatis.
              </p>
              <Button type="submit" size="sm">
                {activeRule ? "Setujui versi aturan baru" : "Setujui aturan RAG"}
              </Button>
            </div>
          </form>
        ) : (
          <p className="mt-3 text-xs text-ink-muted">
            Hanya reviewer berwenang yang dapat menyetujui atau memperbarui aturan status RAG progres proyek.
          </p>
        )}
      </SectionCard>
    </div>
  );
}
