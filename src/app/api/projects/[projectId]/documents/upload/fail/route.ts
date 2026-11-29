import { NextResponse, type NextRequest } from "next/server";

import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import { callRpc } from "@/lib/db/pool";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await params;
  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) {
    return NextResponse.json({ message: "Your project role cannot upload evidence documents." }, { status: 403 });
  }
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Invalid upload failure request." }, { status: 400 });
  }
  const documentId = typeof body.documentId === "string" ? body.documentId : "";
  const submissionId = typeof body.submissionId === "string" ? body.submissionId : "";
  const storagePath = typeof body.storagePath === "string" ? body.storagePath : "";
  if (!documentId && !submissionId) {
    return NextResponse.json({ message: "Document not found." }, { status: 404 });
  }
  // A failure report only marks the attempt it names. Once another attempt
  // owns the row (or its bytes were finalized), the report is a stale no-op.
  try {
    if (documentId) {
      await callRpc(
        "fail_document_upload",
        [projectId, documentId, storagePath || null],
        { actorId: user.id },
      );
    } else {
      await callRpc(
        "fail_archive_upload",
        [projectId, submissionId, storagePath || null],
        { actorId: user.id },
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { message: "Could not save the upload status." },
      { status: /not authorized/i.test(message) ? 403 : 500 },
    );
  }
  return NextResponse.json({ ok: true });
}
