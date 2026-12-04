import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { PartnerCodeResponse } from '@unicore/shared';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db, Tx } from '../db/database.js';
import { partnerCodes } from '../db/schema.js';

/** How long an issued code works: a week. */
export const partnerCodeTtlMs = 7 * 24 * 60 * 60 * 1000;

/**
 * The database keeps only sha256 of lower(trim(code)): a code typed with capitals or stray
 * spaces still matches.
 */
export function hashPartnerCode(code: string): Buffer {
  return createHash('sha256').update(code.trim().toLowerCase()).digest();
}

/** Partner codes: an administrator issues one, a company signs up with it once. */
@Injectable()
export class PartnerCodesService {
  constructor(@InjectDrizzle() private readonly db: Db) {}

  /**
   * A new code from the administrator: 32 random hex characters, valid for a week. Only its
   * hash is stored, so the code is shown once, in this answer. The caller checks the role
   * (AdminGuard).
   */
  async issue(adminId: string, now = new Date()): Promise<PartnerCodeResponse> {
    const code = randomBytes(16).toString('hex');
    await this.db.insert(partnerCodes).values({
      codeHash: hashPartnerCode(code),
      issuedBy: adminId,
      expiresAt: new Date(now.getTime() + partnerCodeTtlMs),
    });
    return { code };
  }

  /**
   * Spends the code for the new partner in the sign-up transaction: marks it used by
   * `userId`. An unknown, spent or expired code throws UNICORE_INVALID_CODE, and the error
   * rolls the account back with it.
   */
  async redeem(tx: Tx, code: string, userId: string, now = new Date()): Promise<void> {
    // One statement: of two sign-ups with one code the second waits for the row lock, then
    // Postgres checks `used_at is null` again, and the second gets no row.
    const redeemed = await tx
      .update(partnerCodes)
      .set({ usedAt: now, usedBy: userId })
      .where(
        and(
          eq(partnerCodes.codeHash, hashPartnerCode(code)),
          isNull(partnerCodes.usedAt),
          gt(partnerCodes.expiresAt, now),
        ),
      )
      .returning({ codeHash: partnerCodes.codeHash });
    if (redeemed.length === 0) throw new DomainError('UNICORE_INVALID_CODE');
  }
}
