import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { html, Mailer } from '@nestjs/mail';
import { apiPrefix, minPasswordLength, normalizeEmail } from '@unicore/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import type { Db, Tx } from '../db/database.js';
import { emailTokens, users } from '../db/schema.js';
import { type EmailTokenPurpose, hashEmailToken, issueEmailToken } from './email-tokens.js';
import { hashPassword } from './password.js';
import { TokensService } from './tokens.service.js';

const purpose = 'reset_password' satisfies EmailTokenPurpose;

/** A link to set a new password works for an hour: shorter than a confirmation link. */
export const passwordResetLinkTtlMs = 60 * 60 * 1000;

/** request-password-reset sends at most one email a minute to an account. */
export const passwordResetIntervalMs = 60 * 1000;

/** Whether the link from the email can still set a password; the pages are in reset-password-page.ts. */
export type ResetLinkState = 'valid' | 'expired' | 'invalid';

/** What sending the form did. */
export type ResetOutcome = 'done' | 'weak' | 'mismatch' | Exclude<ResetLinkState, 'valid'>;

/**
 * A new password by a link from the email (roadmap 2.1): the link works once and for an hour,
 * the form is a page of this server. Mail goes out in the background, so the answer to a
 * request never waits for SMTP and doesn't tell whether an account exists. A new password
 * revokes every session of the account.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);
  private readonly resetUrl: string;

  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly mailer: Mailer,
    private readonly tokens: TokensService,
    config: ConfigService<Env, true>,
  ) {
    this.resetUrl = `${config.get('PUBLIC_BASE_URL', { infer: true })}/${apiPrefix}/auth/reset-password`;
  }

  /** A new link token for the user; only its hash is stored. */
  issue(db: Db | Tx, userId: string, now = new Date()): Promise<string> {
    return issueEmailToken(db, { userId, purpose, ttlMs: passwordResetLinkTtlMs, now });
  }

  /** The link from the email: PUBLIC_BASE_URL/v1/auth/reset-password?token=… */
  link(token: string): string {
    return `${this.resetUrl}?token=${token}`;
  }

  /**
   * Sends a link to the account with this email, at most once a minute; an unconfirmed email
   * gets one too, since opening the link proves the mailbox. Does nothing for an unknown
   * email, and the caller answers the same either way. Older links keep working until they
   * expire or a new password is set.
   */
  async request(email: string, now = new Date()): Promise<void> {
    const issued = await this.db.transaction(async (tx) => {
      // The user row lock makes parallel requests take turns, so they can't both send.
      const rows = await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(eq(users.email, normalizeEmail(email)))
        .for('update');
      const user = rows.at(0);
      if (!user) return undefined;

      const [last] = await tx
        .select({ createdAt: emailTokens.createdAt })
        .from(emailTokens)
        .where(and(eq(emailTokens.userId, user.id), eq(emailTokens.purpose, purpose)))
        .orderBy(desc(emailTokens.createdAt))
        .limit(1);
      if (last && now.getTime() - last.createdAt.getTime() < passwordResetIntervalMs) {
        return undefined;
      }

      return { user, token: await this.issue(tx, user.id, now) };
    });

    if (issued) this.sendLink(issued.user, issued.token);
  }

  /**
   * Whether the link opens the form. Only looks: a mail scanner that opens the link first
   * spends nothing. A used link and an unknown one are the same to the person: invalid.
   */
  async check(token: string, now = new Date()): Promise<ResetLinkState> {
    const [row] = await this.db
      .select({ expiresAt: emailTokens.expiresAt, usedAt: emailTokens.usedAt })
      .from(emailTokens)
      .where(
        and(eq(emailTokens.tokenHash, hashEmailToken(token)), eq(emailTokens.purpose, purpose)),
      );
    if (!row || row.usedAt) return 'invalid';
    if (row.expiresAt <= now) return 'expired';
    return 'valid';
  }

  /**
   * Sets the new password from the form. The link comes first: an expired one says so whatever
   * the password. Then the password: at least minPasswordLength characters (the rule of
   * sign-up) and typed twice the same. On success, in one transaction: the new hash, the email
   * confirmed (the link came to that mailbox), every reset link of the account spent and every
   * session revoked.
   */
  async reset(
    token: string,
    password: string,
    passwordRepeat: string,
    now = new Date(),
  ): Promise<ResetOutcome> {
    const state = await this.check(token, now);
    if (state !== 'valid') return state;
    if (password.length < minPasswordLength) return 'weak';
    if (password !== passwordRepeat) return 'mismatch';

    // Hashing takes tens of milliseconds: done before the transaction, not under its locks.
    const passwordHash = await hashPassword(password);
    const outcome = await this.db.transaction(async (tx) => {
      // Locks the token: two sends of the form take turns, and only the first one sets it.
      const rows = await tx
        .select({
          userId: emailTokens.userId,
          expiresAt: emailTokens.expiresAt,
          usedAt: emailTokens.usedAt,
        })
        .from(emailTokens)
        .where(
          and(eq(emailTokens.tokenHash, hashEmailToken(token)), eq(emailTokens.purpose, purpose)),
        )
        .for('update');
      const row = rows.at(0);
      if (!row || row.usedAt) return 'invalid' as const;
      if (row.expiresAt <= now) return 'expired' as const;

      await tx.update(users).set({ passwordHash }).where(eq(users.id, row.userId));
      await tx
        .update(users)
        .set({ emailVerifiedAt: now })
        .where(and(eq(users.id, row.userId), isNull(users.emailVerifiedAt)));
      await tx
        .update(emailTokens)
        .set({ usedAt: now })
        .where(
          and(
            eq(emailTokens.userId, row.userId),
            eq(emailTokens.purpose, purpose),
            isNull(emailTokens.usedAt),
          ),
        );
      await this.tokens.revokeAll(tx, row.userId, now);
      return { userId: row.userId };
    });

    if (typeof outcome === 'string') return outcome;
    this.logger.log({ userId: outcome.userId }, 'Password reset');
    return 'done';
  }

  /**
   * Starts sending the email with the link and returns at once. A failure is logged with the
   * user id, never with the link: the person can ask for another one.
   */
  private sendLink(user: { id: string; email: string }, token: string): void {
    const link = this.link(token);
    void this.mailer
      .send({
        to: user.email,
        subject: 'Сброс пароля в UniCore',
        html: html`<p>Привет!</p>
          <p>
            Чтобы задать новый пароль для UniCore, открой ссылку:
            <a href="${link}">задать новый пароль</a>.
          </p>
          <p>Ссылка действует 1 час и сработает один раз.</p>
          <p>Если ты не просил сбросить пароль, просто удали это письмо — пароль не изменится.</p>`,
        text: [
          'Привет!',
          '',
          'Чтобы задать новый пароль для UniCore, открой ссылку:',
          link,
          '',
          'Ссылка действует 1 час и сработает один раз.',
          'Если ты не просил сбросить пароль, просто удали это письмо — пароль не изменится.',
        ].join('\n'),
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        this.logger.error(`Could not send the password reset email to user ${user.id}: ${reason}`);
      });
  }
}
