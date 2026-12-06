import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { type AccountKind, normalizeEmail } from '@unicore/shared';
import { eq, sql } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db, Tx } from '../db/database.js';
import { profiles, users } from '../db/schema.js';
import {
  assertStrongPassword,
  dummyPasswordHash,
  hashPassword,
  verifyPassword,
  verifyPasswordOrDummy,
} from './password.js';

/** A new account. The name and the company come checked by the schema (after trim). */
export interface NewAccount {
  email: string;
  password: string;
  name: string;
  /** A partner account of this company; a student account without it. */
  company?: string;
  /** The edition of the consent to the processing of personal data the person accepted. */
  consentVersion: string;
}

/** What a sign-in presents: the portal is the kind of account the user chose on the screen. */
export interface Credentials {
  email: string;
  password: string;
  portal: AccountKind;
}

@Injectable()
export class UsersService implements OnModuleInit {
  constructor(@InjectDrizzle() private readonly db: Db) {}

  /** The dummy hash is ready before the app takes requests: see verifyPasswordOrDummy. */
  async onModuleInit() {
    await dummyPasswordHash();
  }

  /**
   * Creates a student, or a partner when there is a company, with a profile in one transaction.
   * Throws UNICORE_WEAK_PASSWORD and UNICORE_EMAIL_TAKEN; the email is stored normalized.
   * `inTransaction` runs in the same transaction after the profile (the partner code, the email
   * confirmation link): if it throws, there is no account.
   */
  async create(
    account: NewAccount,
    inTransaction?: (tx: Tx, userId: string) => Promise<void>,
  ): Promise<{ id: string; email: string }> {
    const email = normalizeEmail(account.email);
    assertStrongPassword(account.password);
    // Hashing takes tens of milliseconds: done before the transaction, not inside it.
    const passwordHash = await hashPassword(account.password);

    const id = await this.db.transaction(async (tx) => {
      // No "check, then insert" race: a parallel sign-up with the same email waits for the
      // unique index and gets no row back.
      const [user] = await tx
        .insert(users)
        .values({
          email,
          passwordHash,
          consentVersion: account.consentVersion,
          consentAcceptedAt: sql`now()`,
        })
        .onConflictDoNothing({ target: users.email })
        .returning({ id: users.id });
      if (!user) throw new DomainError('UNICORE_EMAIL_TAKEN');
      // A partner without a company is turned away by the CHECK profiles_partner_check.
      await tx
        .insert(profiles)
        .values(
          account.company === undefined
            ? { id: user.id, accountKind: 'student', name: account.name }
            : { id: user.id, accountKind: 'partner', name: account.name, company: account.company },
        );
      await inTransaction?.(tx, user.id);
      return user.id;
    });

    return { id, email };
  }

  /**
   * The user the credentials belong to. A wrong password and an unknown email both throw
   * UNICORE_INVALID_CREDENTIALS and take the same time; an account of another kind than the
   * portal throws UNICORE_WRONG_PORTAL. Whether an unconfirmed email may sign in is up to the caller.
   */
  async authenticate(credentials: Credentials): Promise<{ id: string; emailVerified: boolean }> {
    const rows = await this.db
      .select({
        id: users.id,
        passwordHash: users.passwordHash,
        emailVerifiedAt: users.emailVerifiedAt,
        accountKind: profiles.accountKind,
      })
      .from(users)
      .innerJoin(profiles, eq(profiles.id, users.id))
      .where(eq(users.email, normalizeEmail(credentials.email)));
    const user = rows.at(0);

    const valid = await verifyPasswordOrDummy(user?.passwordHash, credentials.password);
    if (!user || !valid) throw new DomainError('UNICORE_INVALID_CREDENTIALS');
    // Only after the password: otherwise anyone could learn the kind of an account by its email.
    if (user.accountKind !== credentials.portal) throw new DomainError('UNICORE_WRONG_PORTAL');
    return { id: user.id, emailVerified: user.emailVerifiedAt !== null };
  }

  /**
   * The password of a signed-in user, once more before an irreversible step: a wrong one is
   * UNICORE_WRONG_PASSWORD (403, not 401: the app would take 401 for an expired session). An
   * account deleted meanwhile is UNICORE_AUTH_REQUIRED: its session is gone too.
   */
  async confirmPassword(userId: string, password: string): Promise<void> {
    const [user] = await this.db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw new DomainError('UNICORE_AUTH_REQUIRED', 'The account no longer exists');
    if (!(await verifyPassword(user.passwordHash, password))) {
      throw new DomainError('UNICORE_WRONG_PASSWORD');
    }
  }

  /** The id of the account with the email, normalized like the API does; null if none. */
  async idByEmail(email: string): Promise<string | null> {
    const [user] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalizeEmail(email)));
    return user?.id ?? null;
  }
}
