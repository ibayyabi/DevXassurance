import { NextResponse } from "next/server";

import { requireProjectMembership } from "@/features/projects/lib/queries";
import { canManageProject } from "@/features/projects/lib/roles";
import { queryOne } from "@/lib/db/pool";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await params;
  const { user, membership } = await requireProjectMembership(projectId);
  if (!canManageProject(membership.role)) {
    return NextResponse.json({ message: "Your project role cannot upload evidence documents." }, { status: 403 });
  }

  let body: { batchId?: string } = {};
  try {
    body = await request.json();
  } catch {
    // A missing body starts a new batch root.
  }
  if (body.batchId) {
    const parent = await queryOne<{ batch_id: string }>(
      `select batch_id
         from public.document_upload_submissions
        where batch_id = $1 and project_id = $2::uuid and created_by = $3::uuid
        limit 1`,
      [body.batchId, projectId, user.id],
    );
    if (!parent) {
      return NextResponse.json({ message: "Upload batch was not found in this project." }, { status: 404 });
    }
  }

  const row = await queryOne<{ id: string; batch_id: string | null; created_at: string }>(
    `insert into public.document_upload_submissions (project_id, created_by${body.batchId ? ", batch_id" : ""})
     values ($1::uuid, $2::uuid${body.batchId ? ", $3" : ""})
     returning id, batch_id, created_at::text as created_at`,
    body.batchId ? [projectId, user.id, body.batchId] : [projectId, user.id],
  );
  if (!row) {
    return NextResponse.json({ message: "Could not start an evidence submission. Try again." }, { status: 500 });
  }

  return NextResponse.json({ submissionId: row.id, batchId: row.batch_id, createdAt: row.created_at });
}
