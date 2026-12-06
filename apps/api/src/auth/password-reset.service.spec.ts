import { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Mailer, MailSendOptions, MailSendResult } from '@nestjs/mail';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser, testPassword } from '../../test/users.js';
import type { Env } from '../config/env.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { emailTokens, refreshTokens, users } from '../db/schema.js';
import { hashEmailToken } from './email-tokens.js';
import { EmailVerificationService } from './email-verification.service.js';
import { verifyPassword } from './password.js';
import {
  passwordResetIntervalMs,
  passwordResetLinkTtlMs,
  PasswordResetService,
} from './password-reset.service.js';
import { TokensService } from './tokens.service.js';

let client: PGlite;
let db: Db;
let service: PasswordResetService;
let tokens: TokensService;
let verification: EmailVerificationService;
const send = vi.fn<(options: MailSendOptions) => Promise<MailSendResult>>();

const newPassword = 'a brand new password';

// The service on its own, without Nest: an in-memory PGlite and a stand-in Mailer.
beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
  const config = new ConfigService<Env, true>({
    PUBLIC_BASE_URL: 'https://api.unicore.example',
    JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
    ACCESS_TTL: 900,
    REFRESH_TTL: 30 * 86_400,
  });
  const mailer = { send } as unknown as Mailer;
  tokens = new TokensService(db, config);
  service = new PasswordResetService(db, mailer, tokens, config);
  verification = new EmailVerificationService(db, mailer, config);
});

afterAll(async () => {
  await client.close();
});

const log = vi.spyOn(Logger.prototype, 'log');

beforeEach(() => {
  send.mockReset();
  send.mockResolvedValue({} as MailSendResult);
  log.mockReset().mockImplementation(() => undefined);
});

const resetTokensOf = (userId: string) =>
  db
    .select()
    .from(emailTokens)
    .where(and(eq(emailTokens.userId, userId), eq(emailTokens.purpose, 'reset_password')));

const userRow = async (userId: string) =>
  (await db.select().from(users).where(eq(users.id, userId)))[0];

const sessionsOf = (userId: string) =>
  db.select().from(refreshTokens).where(eq(refreshTokens.userId, userId));

/** The token from the link in the n-th mail sent; the mail goes out in the background. */
async function tokenFromMail(index = 0) {
  await vi.waitFor(() => expect(send.mock.calls.length).toBeGreaterThan(index));
  const text = send.mock.calls[index][0].text ?? '';
  const link = /https:\/\/\S+/.exec(text)?.[0] ?? '';
  return new URL(link).searchParams.get('token') ?? '';
}

describe('PasswordResetService.request', () => {
  it('mails a link valid for an hour and stores only the hash of its token', async () => {
    const user = await createUser(db);
    const now = new Date('2026-12-07T10:00:00Z');
    await service.request(` ${user.email.toUpperCase()} `, now);

    const token = await tokenFromMail();
    const mail = send.mock.calls[0][0];
    expect(mail.to).toBe(user.email);
    expect(mail.subject).toBe('Сброс пароля в UniCore');
    expect(mail.text).toContain(
      `https://api.unicore.example/v1/auth/reset-password?token=${token}`,
    );
    expect(mail.text).toContain('Ссылка действует 1 час и сработает один раз.');

    const [row] = await resetTokensOf(user.id);
    expect(row.tokenHash.equals(hashEmailToken(token))).toBe(true);
    expect(row.expiresAt.getTime() - now.getTime()).toBe(passwordResetLinkTtlMs);
  });

  it('sends at most one email a minute to an account', async () => {
    const user = await createUser(db);
    const now = new Date('2026-12-07T10:00:00Z');
    await service.request(user.email, now);
    await service.request(user.email, new Date(now.getTime() + passwordResetIntervalMs - 1));
    expect(await resetTokensOf(user.id)).toHaveLength(1);

    await service.request(user.email, new Date(now.getTime() + passwordResetIntervalMs));
    expect(await resetTokensOf(user.id)).toHaveLength(2);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  });

  it('does nothing for an unknown email', async () => {
    await service.request('nobody@example.test');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).not.toHaveBeenCalled();
  });

  it('mails an account whose email is not confirmed yet', async () => {
    const user = await createUser(db, { verified: false });
    await service.request(user.email);
    expect(await tokenFromMail()).not.toBe('');
  });
});

describe('PasswordResetService.check', () => {
  it('opens the form for a fresh link without spending it', async () => {
    const user = await createUser(db);
    const token = await service.issue(db, user.id);
    expect(await service.check(token)).toBe('valid');
    expect(await service.check(token)).toBe('valid');
    expect((await resetTokensOf(user.id))[0].usedAt).toBeNull();
  });

  it('tells an expired link from an unknown one', async () => {
    const user = await createUser(db);
    const token = await service.issue(db, user.id, new Date(Date.now() - passwordResetLinkTtlMs));
    expect(await service.check(token)).toBe('expired');
    expect(await service.check('not-a-token')).toBe('invalid');
    expect(await service.check('')).toBe('invalid');
  });

  it('does not take a confirmation link, nor the confirmation a reset link', async () => {
    const user = await createUser(db, { verified: false });
    const confirmation = await verification.issue(db, user.id);
    expect(await service.check(confirmation)).toBe('invalid');
    expect(await service.reset(confirmation, newPassword, newPassword)).toBe('invalid');

    const reset = await service.issue(db, user.id);
    expect(await verification.verify(reset)).toBe('invalid');
    expect(await service.check(reset)).toBe('valid');
  });
});

describe('PasswordResetService.reset', () => {
  it('sets the password, spends every reset link, revokes every session and confirms the email', async () => {
    const user = await createUser(db, { verified: false });
    const phone = await tokens.issue(user.id);
    const laptop = await tokens.issue(user.id);
    const older = await service.issue(
      db,
      user.id,
      new Date(Date.now() - 2 * passwordResetIntervalMs),
    );
    const token = await service.issue(db, user.id);

    expect(await service.reset(token, newPassword, newPassword)).toBe('done');
    // The log keeps the account id and nothing of the password or the link.
    expect(log).toHaveBeenCalledWith({ userId: user.id }, 'Password reset');

    const row = await userRow(user.id);
    expect(await verifyPassword(row.passwordHash, newPassword)).toBe(true);
    expect(await verifyPassword(row.passwordHash, testPassword)).toBe(false);
    expect(row.emailVerifiedAt).not.toBeNull();
    expect((await resetTokensOf(user.id)).every((link) => link.usedAt !== null)).toBe(true);
    expect((await sessionsOf(user.id)).every((session) => session.revokedAt !== null)).toBe(true);
    await expect(tokens.refresh(phone.refreshToken)).rejects.toThrow();
    await expect(tokens.refresh(laptop.refreshToken)).rejects.toThrow();

    expect(await service.reset(token, 'yet another password', 'yet another password')).toBe(
      'invalid',
    );
    expect(await service.reset(older, 'yet another password', 'yet another password')).toBe(
      'invalid',
    );
  });

  it('keeps the confirmation time of an email confirmed before', async () => {
    const user = await createUser(db);
    const confirmed = (await userRow(user.id)).emailVerifiedAt;
    await service.reset(await service.issue(db, user.id), newPassword, newPassword);
    expect((await userRow(user.id)).emailVerifiedAt).toEqual(confirmed);
  });

  it('changes nothing for a weak or mistyped password, and the link keeps working', async () => {
    const user = await createUser(db);
    const session = await tokens.issue(user.id);
    const token = await service.issue(db, user.id);

    expect(await service.reset(token, 'short', 'short')).toBe('weak');
    expect(await service.reset(token, newPassword, `${newPassword}!`)).toBe('mismatch');

    expect(await verifyPassword((await userRow(user.id)).passwordHash, testPassword)).toBe(true);
    expect((await resetTokensOf(user.id))[0].usedAt).toBeNull();
    expect((await sessionsOf(user.id))[0].revokedAt).toBeNull();
    await expect(tokens.refresh(session.refreshToken)).resolves.toBeDefined();
    expect(await service.reset(token, newPassword, newPassword)).toBe('done');
  });

  it('says an expired link expired before looking at the password', async () => {
    const user = await createUser(db);
    const token = await service.issue(db, user.id, new Date(Date.now() - passwordResetLinkTtlMs));
    expect(await service.reset(token, 'short', 'other')).toBe('expired');
    expect(await verifyPassword((await userRow(user.id)).passwordHash, testPassword)).toBe(true);
  });
});
