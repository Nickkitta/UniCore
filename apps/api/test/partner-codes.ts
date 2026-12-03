import { randomBytes } from 'node:crypto';
import { hashPartnerCode } from '../src/admin/partner-codes.service.js';
import type { Db } from '../src/db/database.js';
import { partnerCodes } from '../src/db/schema.js';

export interface TestPartnerCodeOptions {
  /** A week from now by default, like a code an administrator issues. */
  expiresAt?: Date;
  /** Already spent at this time. */
  usedAt?: Date;
  /** The administrator who issued it; nobody by default. */
  issuedBy?: string;
}

/**
 * A partner code of 32 hex characters written straight to the database, its hash made by the
 * server's code. Returns the code itself, for `partner.code` at sign-up.
 */
export async function createPartnerCode(
  db: Db,
  options: TestPartnerCodeOptions = {},
): Promise<string> {
  const code = randomBytes(16).toString('hex');
  await db.insert(partnerCodes).values({
    codeHash: hashPartnerCode(code),
    issuedBy: options.issuedBy ?? null,
    expiresAt: options.expiresAt ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    usedAt: options.usedAt ?? null,
  });
  return code;
}
