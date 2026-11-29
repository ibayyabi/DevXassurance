import { NextResponse } from "next/server";

import { hashPassword } from "@/lib/auth/password";
import { createSession, getCurrentUser } from "@/lib/auth/session";
import { queryOne } from "@/lib/db/pool";

const MIN_PASSWORD_LENGTH = 8;

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Invalid sign-up request." }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const fullName = typeof body.fullName === "string" && body.fullName.trim()
    ? body.fullName.trim()
    : null;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ message: "Enter a valid work email." }, { status: 400 });
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return NextResponse.json(
      { message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
      { status: 400 },
    );
  }

  const existing = await queryOne<{ id: string }>(
    "select id from public.app_users where email = $1 limit 1",
    [email],
  );
  if (existing) {
    return NextResponse.json(
      { message: "An account with this email already exists." },
      { status: 409 },
    );
  }

  const passwordHash = await hashPassword(password);
  const user = await queryOne<{ id: string; email: string }>(
    `insert into public.app_users (email, password_hash, full_name)
     values ($1, $2, $3)
     returning id, email`,
    [email, passwordHash, fullName],
  );
  if (!user) {
    return NextResponse.json({ message: "Could not create the account." }, { status: 500 });
  }
  await queryOne(
    "insert into public.profiles (id, full_name) values ($1::uuid, $2)",
    [user.id, fullName],
  );

  await createSession(user.id);
  const current = await getCurrentUser();
  return NextResponse.json({ user: current }, { status: 201 });
}
