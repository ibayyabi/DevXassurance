"use client";

import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  Bot,
  ExternalLink,
  FileSearch,
  Lightbulb,
  ListChecks,
  LoaderCircle,
  Send,
  UserRound,
} from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";

import {
  askAssistant,
  type AssistantActionState,
} from "@/features/assistant/actions/assistant-actions";
import {
  buildDocumentSourceHref,
  buildSnapshotSourceHref,
} from "@/features/assistant/lib/advisor";
import type { AssistantAnswer, AssistantSource } from "@/features/assistant/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SectionCard } from "@/components/ui/section-card";

const suggestedPrompts = [
  "Apa kondisi proyek yang paling penting saat ini?",
  "Bagaimana progres realisasi dibandingkan dengan rencana?",
  "Tonggak jadwal mana yang terlambat atau berisiko meleset?",
  "Apa risiko prioritas tertinggi yang masih terbuka?",
  "Bukti atau baseline apa yang masih kurang untuk periode ini?",
];

const priorityLabels: Record<"high" | "medium" | "low", string> = {
  high: "tinggi",
  medium: "sedang",
  low: "rendah",
};

const roleLabels: Record<string, string> = {
  baseline: "Acuan baseline",
  current: "Periode berjalan",
  supporting: "Dokumen pendukung",
};

const sectionHeadingLabels: Record<string, string> = {
  Evidence: "Bukti",
  "Next actions": "Tindak lanjut",
  "General guidance": "Panduan metode",
};

export function AssistantChat({
  projectId,
  initialState,
}: {
  projectId: string;
  initialState: AssistantActionState;
}) {
  const [state, setState] = useState(initialState);
  const [transitionPending, startTransition] = useTransition();
  const [question, setQuestion] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState("");
  const conversationRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isThinking = transitionPending;
  const latest = state.messages.at(-1);

  useEffect(() => {
    const conversation = conversationRef.current;
    if (!conversation) return;

    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    conversation.scrollTo({
      top: conversation.scrollHeight,
      behavior: reduceMotion ? "auto" : "smooth",
    });
  }, [isThinking, state.messages.length]);

  function handleSelectPrompt(prompt: string) {
    setQuestion(prompt);
    inputRef.current?.focus();
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const submittedQuestion = question.trim();
    if (!submittedQuestion || isThinking) return;

    const formData = new FormData(event.currentTarget);
    setPendingQuestion(submittedQuestion);
    setQuestion("");
    startTransition(async () => {
      setState(await askAssistant(state, formData));
      setPendingQuestion("");
    });
  }

  function handleNewConversation() {
    if (isThinking) return;
    setState({
      conversationId: crypto.randomUUID(),
      activeReviewId: state.activeReviewId,
      latestSnapshotCutoff: state.latestSnapshotCutoff ?? null,
      latestSnapshotStatus: state.latestSnapshotStatus ?? null,
      messages: [],
    });
    setPendingQuestion("");
    setQuestion("");
    inputRef.current?.focus();
  }

  const scopeSummary = buildScopeSummary(
    state.latestSnapshotCutoff ?? null,
    state.latestSnapshotStatus ?? null,
    state.activeReviewId !== null,
  );

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(300px,0.65fr)]">
      <section
        className="flex min-h-[640px] flex-col overflow-hidden rounded-xl border border-ui-border bg-surface"
        aria-busy={isThinking}
      >
        <div className="border-b border-ui-border bg-surface px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="shrink-0 rounded-lg bg-analysis-soft/60 p-2 text-analysis">
                <Bot className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-ink">Ruang tanya jawab</h2>
                <p className="truncate text-xs text-ink-muted">{scopeSummary}</p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isThinking}
              onClick={handleNewConversation}
            >
              Percakapan baru
            </Button>
          </div>
        </div>

        <div
          ref={conversationRef}
          className="flex-1 space-y-5 overflow-auto bg-base/50 p-4 md:p-5"
        >
          {state.messages.length === 0 && !isThinking ? (
            <WelcomeMessage
              activeReview={state.activeReviewId !== null}
              snapshotCutoff={state.latestSnapshotCutoff ?? null}
              snapshotStatus={state.latestSnapshotStatus ?? null}
              onSelectPrompt={handleSelectPrompt}
            />
          ) : (
            state.messages.map((message, index) => (
              <div key={`${message.question}-${index}`} className="space-y-3">
                <UserBubble question={message.question} />
                <AssistantBubble projectId={projectId} message={message} />
              </div>
            ))
          )}
          {isThinking && pendingQuestion ? (
            <div className="space-y-3">
              <UserBubble question={pendingQuestion} />
              <ThinkingBubble
                activeReview={state.activeReviewId !== null}
                snapshotCutoff={state.latestSnapshotCutoff ?? null}
              />
            </div>
          ) : null}
        </div>

        <form
          onSubmit={handleSubmit}
          className="border-t border-ui-border bg-surface p-4"
        >
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="conversationId" value={state.conversationId} />
          <input type="hidden" name="activeReviewId" value={state.activeReviewId ?? ""} />
          <label htmlFor="advisor-question" className="sr-only">
            Tanya Asisten AI
          </label>
          <div className="flex gap-2">
            <Input
              ref={inputRef}
              id="advisor-question"
              name="question"
              value={question}
              maxLength={1000}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Tanya tentang progres, tonggak jadwal, risiko, anggaran, atau kesenjangan bukti..."
              readOnly={isThinking}
              required
              className="h-10 bg-surface"
            />
            <Button
              type="submit"
              disabled={isThinking || !question.trim()}
              className="h-10 shrink-0 bg-brand text-brand-foreground hover:bg-brand/90"
            >
              {isThinking ? (
                <LoaderCircle className="h-4 w-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              {isThinking ? "Memproses" : "Tanya"}
            </Button>
          </div>
        </form>
      </section>

      <aside className="space-y-4">
        <SuggestedPrompts onSelect={handleSelectPrompt} />
        <EvidencePanel projectId={projectId} answer={latest} />
        <RecommendationsPanel answer={latest} />
      </aside>
    </div>
  );
}

function buildScopeSummary(
  snapshotCutoff: string | null,
  snapshotStatus: "complete" | "partial" | null,
  hasActiveReview: boolean,
): string {
  const parts: string[] = [];
  if (snapshotCutoff) {
    parts.push(
      `Snapshot otomatis ${snapshotCutoff}${snapshotStatus === "partial" ? " (parsial)" : ""}`,
    );
  }
  if (hasActiveReview) {
    parts.push("tinjauan manual aktif");
  }
  parts.push("dokumen proyek terverifikasi");
  return `Sumber: ${parts.join(" · ")}`;
}

function ThinkingBubble({
  activeReview,
  snapshotCutoff,
}: {
  activeReview: boolean;
  snapshotCutoff: string | null;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="max-w-[94%] rounded-xl rounded-tl-md border border-ui-border border-s-2 border-s-analysis/60 bg-surface p-4 sm:p-5"
    >
      <div className="flex items-center gap-2 text-sm font-semibold text-ink">
        <Bot className="h-4 w-4 text-analysis" aria-hidden="true" />
        Asisten AI
      </div>
      <div className="mt-3 flex items-center gap-2.5 text-sm text-ink-muted">
        <LoaderCircle
          className="h-4 w-4 animate-spin text-analysis motion-reduce:animate-none"
          aria-hidden="true"
        />
        <span>Menelusuri bukti dan menyusun jawaban</span>
      </div>
      <p className="mt-1.5 text-xs leading-5 text-ink-muted">
        {activeReview
          ? "Memeriksa bukti dokumen pada tinjauan aktif serta ringkasan snapshot terbaru."
          : snapshotCutoff
            ? `Memeriksa dokumen proyek dan snapshot asesmen otomatis (${snapshotCutoff}).`
            : "Memeriksa bukti dokumen terbaru di seluruh proyek ini."}
      </p>
    </div>
  );
}

function WelcomeMessage({
  activeReview,
  snapshotCutoff,
  snapshotStatus,
  onSelectPrompt,
}: {
  activeReview: boolean;
  snapshotCutoff: string | null;
  snapshotStatus: "complete" | "partial" | null;
  onSelectPrompt: (prompt: string) => void;
}) {
  return (
    <div className="rounded-xl border border-ui-border bg-surface p-5 sm:p-6">
      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-analysis">
        Penasihat berbasis bukti
      </p>
      <h3 className="mt-1.5 text-xl font-semibold tracking-tight text-ink">
        Ajukan satu pertanyaan dalam bahasa sehari-hari.
      </h3>
      <p className="mt-2.5 max-w-prose text-sm leading-6 text-ink-muted">
        Asisten menelusuri dokumen bukti yang telah diproses
        {snapshotCutoff
          ? ` serta snapshot asesmen otomatis terbaru (${snapshotCutoff}${
              snapshotStatus === "partial" ? ", status parsial" : ""
            })`
          : ""}
        .{" "}
        {activeReview
          ? "Tinjauan manual yang aktif memfokuskan pencarian dokumen rutin."
          : "Pertanyaan historis atau komparatif akan menelusuri seluruh periode yang relevan."}{" "}
        Jika bukti belum cukup kuat, asisten akan menyampaikan kekurangannya
        secara terbuka tanpa mengarang fakta.
      </p>

      <div className="mt-4 border-t border-ui-border pt-4">
        <p className="text-xs font-medium text-ink-muted">Mulai cepat:</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {suggestedPrompts.slice(0, 3).map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => onSelectPrompt(prompt)}
              className="rounded-lg border border-ui-border bg-base/70 px-3 py-1.5 text-left text-xs font-medium text-ink transition-colors hover:bg-plan-track"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function UserBubble({ question }: { question: string }) {
  return (
    <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md border border-ui-border bg-plan-track px-4 py-3 text-sm leading-6 text-ink">
      <div className="mb-1 flex items-center justify-end gap-1.5 text-xs text-ink-muted">
        <span>Anda</span>
        <UserRound className="h-3.5 w-3.5" aria-hidden="true" />
      </div>
      <p className="break-words">{question}</p>
    </div>
  );
}

function AssistantBubble({
  projectId,
  message,
}: {
  projectId: string;
  message: AssistantAnswer;
}) {
  return (
    <div className="max-w-[94%] rounded-xl rounded-tl-md border border-ui-border border-s-2 border-s-analysis/60 bg-surface p-4 sm:p-5">
      <div className="flex items-center gap-2 text-sm font-semibold text-ink">
        <Bot className="h-4 w-4 text-analysis" aria-hidden="true" />
        Jawaban berbasis bukti
      </div>
      {message.insufficientEvidence && (
        <p className="mt-3 rounded-lg bg-status-warn-bg px-3.5 py-2.5 text-sm font-medium text-status-warn-text">
          Bukti yang tersedia belum cukup untuk menyusun jawaban yang dapat diverifikasi.
        </p>
      )}
      <div className="mt-3.5">
        <FormattedAnswer text={message.answer} />
      </div>
      {message.sources.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-ui-border pt-3">
          {message.sources.map((source, index) => {
            const href = source.documentId
              ? buildDocumentSourceHref(projectId, source.documentId)
              : buildSnapshotSourceHref(projectId, source.snapshotCutoff);
            const label =
              source.sourceKind === "assessment_snapshot"
                ? `S${index + 1} · ${source.sectionLabel ?? "Snapshot"}`
                : `S${index + 1} · ${source.documentTitle}`;
            return (
              <Link
                key={source.id}
                href={href}
                className="inline-flex max-w-full items-center gap-1 rounded-md border border-ui-border bg-base px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:bg-plan-track"
              >
                <span className="truncate">{label}</span>
                <ArrowUpRight className="h-3 w-3 shrink-0 text-ink-muted" aria-hidden="true" />
              </Link>
            );
          })}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2 text-xs text-ink-muted">
        <span>{message.sources.length} sumber</span>
        {message.inferredClaims.length > 0 && (
          <span>· {message.inferredClaims.length} catatan metode</span>
        )}
      </div>
    </div>
  );
}

function FormattedAnswer({ text }: { text: string }) {
  const lines = text
    .replace(/\*\*/g, "")
    .replace(/[–—‑]/g, "-")
    .replace(/^#{1,6}\s*/gm, "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => Boolean(line) && !/^\|?[\s:|-]+\|?$/.test(line))
    .map((line) => normalizeTableLine(line));
  const items = lines.length > 1 ? lines : splitSentences(text.replace(/\*\*/g, ""));

  return (
    <div className="space-y-3 text-[15px] leading-7 text-ink">
      {items.map((item, index) => {
        const cleaned = item
          .replace(/^[-*]\s*/, "")
          .replace(/^\d+[.)]\s*/, "")
          .replace(/\*+$/g, "");
        if (cleaned.toLowerCase() === "direct answer") return null;
        const localizedHeading = sectionHeadingLabels[cleaned];
        if (localizedHeading) {
          return (
            <h3 key={`${cleaned}-${index}`} className="pt-2 text-sm font-semibold text-ink">
              {localizedHeading}
            </h3>
          );
        }
        const bullet = /^[-*]\s+/.test(item) || /^\d+[.)]\s+/.test(item);
        return bullet ? (
          <div key={`${cleaned}-${index}`} className="flex gap-3">
            <span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-status-neutral" />
            <p className="min-w-0 break-words">{cleaned}</p>
          </div>
        ) : (
          <p key={`${cleaned}-${index}`} className="break-words">
            {cleaned}
          </p>
        );
      })}
    </div>
  );
}

function normalizeTableLine(line: string) {
  if (!line.startsWith("|") || !line.endsWith("|")) return line;
  const cells = line
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim())
    .filter(Boolean);
  return cells.join(". ");
}

function splitSentences(text: string) {
  const sentences = text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  return sentences.length > 1 ? sentences : [text];
}

function SuggestedPrompts({ onSelect }: { onSelect: (value: string) => void }) {
  return (
    <SectionCard icon={Lightbulb} iconTone="analysis" title="Pertanyaan cepat PM">
      <div className="grid gap-2">
        {suggestedPrompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => onSelect(prompt)}
            className="flex items-center justify-between gap-3 rounded-lg border border-ui-border bg-surface px-3 py-2.5 text-left text-sm leading-5 text-ink-muted transition-colors hover:bg-plan-track hover:text-ink"
          >
            <span>{prompt}</span>
            <ArrowRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          </button>
        ))}
      </div>
    </SectionCard>
  );
}

function EvidencePanel({
  projectId,
  answer,
}: {
  projectId: string;
  answer?: AssistantAnswer;
}) {
  return (
    <SectionCard icon={FileSearch} iconTone="neutral" title="Sumber yang digunakan">
      {answer?.sources.length ? (
        <div className="grid gap-3">
          {answer.sources.map((source, index) => {
            const isSnapshot = source.sourceKind === "assessment_snapshot";
            const summaryLabel = isSnapshot
              ? `S${index + 1} · Snapshot ${source.snapshotCutoff ?? ""} · ${source.sectionLabel ?? "Ringkasan"}`
              : `S${index + 1} · ${source.documentTitle} · Bagian ${source.chunkIndex + 1}`;

            return (
              <details
                key={source.id}
                className="rounded-lg border border-ui-border bg-base/40 p-3"
              >
                <summary className="cursor-pointer text-sm font-medium text-ink">
                  {summaryLabel}
                </summary>
                <p className="mt-2 whitespace-pre-line text-xs leading-5 text-ink-muted">
                  {source.excerpt}
                </p>
                <p className="mt-2 text-xs text-ink-muted/80">
                  {isSnapshot
                    ? `Cut-off ${source.snapshotCutoff ?? "-"} · Status ${
                        source.snapshotStatus === "complete" ? "Lengkap" : "Parsial"
                      }`
                    : formatSourceLocation(source)}
                </p>
                {source.reportingPeriod || source.evidenceRole ? (
                  <p className="mt-1 text-[11px] text-ink-muted/70">
                    {source.reportingPeriod ? `Periode: ${source.reportingPeriod}` : ""}
                    {source.reportingPeriod && source.evidenceRole ? " · " : ""}
                    {source.evidenceRole
                      ? `Peran: ${roleLabels[source.evidenceRole] ?? source.evidenceRole}`
                      : ""}
                  </p>
                ) : null}
                <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-ui-border pt-2 text-xs">
                  {source.documentId ? (
                    <Link
                      href={buildDocumentSourceHref(projectId, source.documentId)}
                      className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                    >
                      Buka dokumen
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  ) : null}
                  {isSnapshot ? (
                    <Link
                      href={buildSnapshotSourceHref(projectId, source.snapshotCutoff)}
                      className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                    >
                      Lihat snapshot
                      <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  ) : null}
                </div>
              </details>
            );
          })}
          {answer.inferredClaims.length > 0 && (
            <details className="rounded-lg bg-status-warn-bg p-3">
              <summary className="cursor-pointer text-sm font-medium text-status-warn-text">
                Catatan metode
              </summary>
              <ul className="mt-2 space-y-2 text-xs leading-5 text-status-warn-text/90">
                {answer.inferredClaims.map((claim) => (
                  <li key={claim}>{claim}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      ) : (
        <p className="rounded-lg bg-base p-3 text-sm leading-6 text-ink-muted">
          Dokumen atau snapshot sumber akan muncul setelah jawaban pertama.
        </p>
      )}
    </SectionCard>
  );
}

function formatSourceLocation(source: AssistantSource) {
  const location = source.sourceLocation ?? {};
  const parts: string[] = [];
  const pageNumber = source.pageNumber ?? location.pageNumber;
  if (typeof pageNumber === "number") parts.push(`Halaman ${pageNumber}`);
  if (typeof location.sheetName === "string") parts.push(`Lembar ${location.sheetName}`);
  if (typeof location.slideNumber === "number") parts.push(`Slide ${location.slideNumber}`);
  if (typeof location.rowStart === "number") {
    parts.push(
      location.rowStart === location.rowEnd
        ? `Baris ${location.rowStart}`
        : `Baris ${location.rowStart}-${location.rowEnd}`,
    );
  }
  if (typeof location.cellRangeStart === "string") {
    parts.push(
      `Sel ${location.cellRangeStart}-${String(
        location.cellRangeEnd ?? location.cellRangeStart,
      )}`,
    );
  }
  if (typeof location.paragraphStart === "number") {
    parts.push(
      location.paragraphStart === location.paragraphEnd
        ? `Paragraf ${location.paragraphStart}`
        : `Paragraf ${location.paragraphStart}-${location.paragraphEnd}`,
    );
  }
  if (typeof location.imageName === "string") parts.push(location.imageName);
  if (source.sectionLabel) parts.push(source.sectionLabel);
  return parts.length ? parts.join(" · ") : "Lokasi tidak tersedia";
}

function RecommendationsPanel({ answer }: { answer?: AssistantAnswer }) {
  return (
    <SectionCard icon={ListChecks} iconTone="neutral" title="Tindakan lanjutan">
      <div className="grid gap-2.5">
        {answer?.recommendations.length ? (
          answer.recommendations.map((recommendation) => (
            <Link
              key={recommendation.id}
              href={recommendation.sourcePath}
              className="rounded-lg border border-ui-border bg-surface p-3 transition-colors hover:bg-plan-track"
            >
              <p className="text-sm font-medium leading-6 text-ink">{recommendation.title}</p>
              <p className="mt-1 text-xs text-ink-muted">
                {recommendation.ownerName ?? "Penanggung jawab belum ditugaskan"} · prioritas{" "}
                {priorityLabels[recommendation.priority]}
              </p>
            </Link>
          ))
        ) : (
          <p className="text-sm leading-6 text-ink-muted">
            Tindakan manajemen yang relevan akan muncul bersama jawaban.
          </p>
        )}
      </div>
    </SectionCard>
  );
}
