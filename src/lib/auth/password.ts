// Password hashing for local app_users credentials (pure PostgreSQL auth).
// bcrypt with 12 rounds; hashes start with $2a$/$2b$ and are stored in
// public.app_users.password_hash.
import bcrypt from 'bcryptjs';

export const BCRYPT_ROUNDS = 12;

export async function hashPassword(plainPassword: string): Promise<string> {
  if (typeof plainPassword !== 'string' || plainPassword.length === 0) {
    throw new Error('Password must be a non-empty string.');
  }
  return bcrypt.hash(plainPassword, BCRYPT_ROUNDS);
}

/** Constant-time comparison via bcrypt; returns false for corrupt hashes. */
export async function verifyPassword(plainPassword: string, passwordHash: string): Promise<boolean> {
  if (typeof plainPassword !== 'string' || typeof passwordHash !== 'string') {
    return false;
  }
  try {
    return await bcrypt.compare(plainPassword, passwordHash);
  } catch {
    return false;
  }
}
