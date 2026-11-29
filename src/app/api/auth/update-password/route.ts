import { NextResponse } from "next/server";

import { hashPassword } from "@/lib/auth/password";
import { getCurrentUser, getCurrentUserId } from "@/lib/auth/session";
import { query } from "@/lib/db/pool";

const MIN_PASSWORD_LENGTH = 8;

export async function POST(request: Request) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json(
      { message: "Sign in before changing your password." },
      { status: 401 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Invalid password update." }, { status: 400 });
  }

  const password = typeof body.password === "string" ? body.password : "";
  if (password.length < MIN_PASSWORD_LENGTH) {
    return NextResponse.json(
      { message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
      { status: 400 },
    );
  }

  const passwordHash = await hashPassword(password);
  await query(
    "update public.app_users set password_hash = $1, updated_at = now() where id = $2::uuid",
    [passwordHash, userId],
  );
  const user = await getCurrentUser();
  return NextResponse.json({ user });
}
