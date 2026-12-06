import { createHash, randomBytes } from 'node:crypto';
import type { Db, Tx } from '../db/database.js';
import { emailTokens } from '../db/schema.js';

/** What a link from an email does: confirms the address or lets the person set a new password. */
export type EmailTokenPurpose = 'verify_email' | 'reset_password';

/** The database keeps only sha256 of the token from the link. */
export function hashEmailToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/**
 * A new token for a link from an email: 32 random bytes in base64url. Only its hash is stored,
 * with what it is for and until when it works.
 */
export async function issueEmailToken(
  db: Db | Tx,
  {
    userId,
    purpose,
    ttlMs,
    now,
  }: { userId: string; purpose: EmailTokenPurpose; ttlMs: number; now: Date },
): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.insert(emailTokens).values({
    tokenHash: hashEmailToken(token),
    userId,
    purpose,
    expiresAt: new Date(now.getTime() + ttlMs),
    createdAt: now,
  });
  return token;
}
