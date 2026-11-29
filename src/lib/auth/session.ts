// Opaque session tokens for local authentication (pure PostgreSQL).
//
// The browser receives a 32-byte random token in the HTTP-only `xass_session`
// cookie; the database only ever stores its SHA-256 hash in
// public.app_sessions, joined to public.app_users. Sessions expire after
// AUTH_SESSION_TTL_DAYS (default 7).
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { query, queryOne } from '@/lib/db/pool';

export const SESSION_COOKIE_NAME = 'xass_session';
const TOKEN_BYTES = 32;

export interface CurrentUser {
  id: string;
  email: string;
  fullName: string | null;
}

function sessionTtlDays(): number {
  const parsed = Number.parseInt(process.env.AUTH_SESSION_TTL_DAYS ?? '7', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 7;
}

/** SHA-256 hex of the session token — the only thing persisted to the DB. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Create a session row and set the HTTP-only cookie (Server Actions only). */
export async function createSession(userId: string): Promise<void> {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + sessionTtlDays() * 24 * 60 * 60 * 1000);

  // Opportunistic cleanup of expired sessions so the table stays small.
  await query('delete from public.app_sessions where expires_at < now()');
  await query(
    'insert into public.app_sessions (user_id, token_hash, expires_at) values ($1::uuid, $2, $3)',
    [userId, tokenHash, expiresAt],
  );

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  });
}

/**
 * Resolve the signed-in user from the session cookie, or null.
 * Expired sessions are treated as signed out (and left for cleanup).
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    return null;
  }

  const row = await queryOne<{ id: string; email: string; full_name: string | null }>(
    `select u.id, u.email, coalesce(p.full_name, u.full_name) as full_name
       from public.app_sessions s
       join public.app_users u on u.id = s.user_id
       left join public.profiles p on p.id = u.id
      where s.token_hash = $1
        and s.expires_at > now()
      limit 1`,
    [hashSessionToken(token)],
  );
  if (!row) {
    return null;
  }
  return { id: row.id, email: row.email, fullName: row.full_name };
}

/** Delete the session row and clear the cookie (Server Actions only). */
export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (token) {
    await query('delete from public.app_sessions where token_hash = $1', [hashSessionToken(token)]);
  }
  cookieStore.delete(SESSION_COOKIE_NAME);
}

/** The acting user id when a valid session cookie exists, else null. */
export async function getCurrentUserId(): Promise<string | null> {
  const user = await getCurrentUser();
  return user?.id ?? null;
}
