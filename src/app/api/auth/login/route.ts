import { NextResponse } from "next/server";

import { verifyPassword } from "@/lib/auth/password";
import { createSession, getCurrentUser } from "@/lib/auth/session";
import { queryOne } from "@/lib/db/pool";

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Invalid login request." }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) {
    return NextResponse.json(
      { message: "Email and password are required." },
      { status: 400 },
    );
  }

  const row = await queryOne<{ id: string; password_hash: string }>(
    "select id, password_hash from public.app_users where email = $1 limit 1",
    [email],
  );
  const valid = row ? await verifyPassword(password, row.password_hash) : false;
  if (!row || !valid) {
    return NextResponse.json(
      { message: "Incorrect email or password." },
      { status: 401 },
    );
  }

  await createSession(row.id);
  const user = await getCurrentUser();
  return NextResponse.json({ user });
}
