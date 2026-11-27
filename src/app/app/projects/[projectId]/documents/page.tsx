import { Suspense } from "react";

import { DocumentIntelligence } from "@/features/documents/components/document-intelligence";
import { getDocumentIntelligence } from "@/features/documents/lib/queries";

export default function DocumentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ document?: string }>;
}) {
  return (
    <Suspense fallback={<DocumentsLoading />}>
      <DocumentsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function DocumentsContent({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ document?: string }>;
}) {
  const { projectId } = await params;
  const { document } = await searchParams;
  const documentWorkspace = await getDocumentIntelligence(projectId);
  return (
    <DocumentIntelligence
      projectId={projectId}
      initialDocumentId={document?.trim() || null}
      documents={documentWorkspace.documents}
      uploadSubmissions={documentWorkspace.uploadSubmissions}
      facts={documentWorkspace.facts}
      summaries={documentWorkspace.summaries}
    />
  );
}

function DocumentsLoading() {
  return (
    <div className="grid gap-5 xl:grid-cols-3">
      <div className="h-96 rounded-lg bg-surface shadow-sm" />
      <div className="h-96 rounded-lg bg-surface shadow-sm" />
      <div className="h-96 rounded-lg bg-surface shadow-sm" />
    </div>
  );
}
