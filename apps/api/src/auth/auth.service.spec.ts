import { PGlite } from '@electric-sql/pglite';
import { ConfigService } from '@nestjs/config';
import type { Mailer, MailSendOptions, MailSendResult } from '@nestjs/mail';
import { errorStatus, personalDataConsentVersion as consentVersion } from '@unicore/shared';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createPartnerCode } from '../../test/partner-codes.js';
import { createUser, testPassword } from '../../test/users.js';
import { hashPartnerCode, PartnerCodesService } from '../admin/partner-codes.service.js';
import { DomainError } from '../common/domain-error.js';
import type { Env } from '../config/env.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { emailTokens, partnerCodes, profiles, refreshTokens, users } from '../db/schema.js';
import { AuthService } from './auth.service.js';
import { EmailVerificationService } from './email-verification.service.js';
import { TokensService } from './tokens.service.js';
import { UsersService } from './users.service.js';

let client: PGlite;
let db: Db;
let tokens: TokensService;
let verification: EmailVerificationService;
/** AUTH_REQUIRE_EMAIL_VERIFICATION=false, the default. */
let service: AuthService;
/** AUTH_REQUIRE_EMAIL_VERIFICATION=true. */
let strict: AuthService;
const send = vi.fn<(options: MailSendOptions) => Promise<MailSendResult>>();

// The services on their own, without Nest: an in-memory PGlite and a stand-in Mailer.
beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
  const env = {
    JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
    ACCESS_TTL: 900,
    REFRESH_TTL: 30 * 86_400,
    PUBLIC_BASE_URL: 'http://localhost:3000',
  };
  const config = (requireVerifiedEmail: boolean) =>
    new ConfigService<Env, true>({ ...env, AUTH_REQUIRE_EMAIL_VERIFICATION: requireVerifiedEmail });
  const users = new UsersService(db);
  tokens = new TokensService(db, config(false));
  verification = new EmailVerificationService(db, { send } as unknown as Mailer, config(false));
  const codes = new PartnerCodesService(db);
  service = new AuthService(users, tokens, verification, codes, config(false));
  strict = new AuthService(users, tokens, verification, codes, config(true));
});

beforeEach(() => {
  send.mockReset();
  send.mockResolvedValue({} as MailSendResult);
});

afterAll(async () => {
  await client.close();
});

/** The code of the DomainError the promise rejects with. */
async function errorCode(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DomainError);
  return (error as DomainError).code;
}

const sessionsOf = (userId: string) =>
  db.select().from(refreshTokens).where(eq(refreshTokens.userId, userId));

const usersWithEmail = (email: string) => db.select().from(users).where(eq(users.email, email));

const codeRow = async (code: string) => {
  const [row] = await db
    .select()
    .from(partnerCodes)
    .where(eq(partnerCodes.codeHash, hashPartnerCode(code)));
  return row;
};

/** A partner sign-up request with the given code. */
const partnerSignUp = (email: string, code: string) => ({
  consentVersion,
  email,
  password: 'correct horse',
  name: 'Боря',
  partner: { company: 'Компания', code },
});

describe('AuthService.signUp', () => {
  it('creates a student and opens a session for them', async () => {
    const result = await service.signUp({
      consentVersion,
      email: 'new@example.test',
      password: 'correct horse',
      name: 'Аня',
    });
    if (!('accessToken' in result)) throw new Error('expected tokens');

    const userId = await tokens.verifyAccessToken(result.accessToken);
    const [profile] = await db.select().from(profiles).where(eq(profiles.id, userId));
    expect(profile).toMatchObject({ accountKind: 'student', name: 'Аня' });
    expect(await sessionsOf(userId)).toHaveLength(1);
    expect(result.expiresIn).toBe(900);
  });

  it('refuses without the current consent before anything else: UNICORE_CONSENT_REQUIRED, 422', async () => {
    const account = { email: 'no-consent@example.test', password: '1234567', name: 'Аня' };
    for (const consent of [{}, { consentVersion: '2000-01-01' }]) {
      // Even a weak password is not checked first: the consent comes before the account.
      const code = await errorCode(service.signUp({ ...account, ...consent }));
      expect(code).toBe('UNICORE_CONSENT_REQUIRED');
      expect(errorStatus[code]).toBe(422);
    }
    expect(await db.select().from(users).where(eq(users.email, account.email))).toEqual([]);
  });
});

describe('AuthService.signUp with a partner code', () => {
  it('creates a partner with the company, spends the code and opens a session', async () => {
    const code = await createPartnerCode(db);
    const result = await service.signUp(partnerSignUp('partner@example.test', code));
    if (!('accessToken' in result)) throw new Error('expected tokens');

    const userId = await tokens.verifyAccessToken(result.accessToken);
    const [profile] = await db.select().from(profiles).where(eq(profiles.id, userId));
    expect(profile).toMatchObject({ accountKind: 'partner', name: 'Боря', company: 'Компания' });
    expect(await codeRow(code)).toMatchObject({ usedBy: userId, usedAt: expect.any(Date) });
    expect(await sessionsOf(userId)).toHaveLength(1);
  });

  it('takes a code once: the second sign-up is UNICORE_INVALID_CODE, 422, with no account', async () => {
    const code = await createPartnerCode(db);
    await service.signUp(partnerSignUp('first-partner@example.test', code));

    expect(
      await errorCode(service.signUp(partnerSignUp('second-partner@example.test', code))),
    ).toBe('UNICORE_INVALID_CODE');
    expect(errorStatus.UNICORE_INVALID_CODE).toBe(422);
    expect(await usersWithEmail('second-partner@example.test')).toEqual([]);
  });

  it.each([
    ['spent', () => createPartnerCode(db, { usedAt: new Date() })],
    ['expired', () => createPartnerCode(db, { expiresAt: new Date(Date.now() - 1000) })],
    ['made-up', () => Promise.resolve('0123456789abcdef0123456789abcdef')],
  ])('turns a %s code away and writes nothing', async (kind, makeCode) => {
    const email = `${kind}-code@example.test`;
    expect(await errorCode(service.signUp(partnerSignUp(email, await makeCode())))).toBe(
      'UNICORE_INVALID_CODE',
    );
    expect(await usersWithEmail(email)).toEqual([]);
  });

  it('leaves the code unspent when the email is taken: UNICORE_EMAIL_TAKEN', async () => {
    const user = await createUser(db);
    const code = await createPartnerCode(db);
    expect(await errorCode(service.signUp(partnerSignUp(user.email, code)))).toBe(
      'UNICORE_EMAIL_TAKEN',
    );
    expect(await codeRow(code)).toMatchObject({ usedAt: null, usedBy: null });
  });

  it('lets one of two parallel sign-ups with one code through', async () => {
    const code = await createPartnerCode(db);
    const results = await Promise.allSettled([
      service.signUp(partnerSignUp('race-a@example.test', code)),
      service.signUp(partnerSignUp('race-b@example.test', code)),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const [rejected] = results.filter((result) => result.status === 'rejected');
    expect((rejected.reason as DomainError).code).toBe('UNICORE_INVALID_CODE');

    const accounts = [
      ...(await usersWithEmail('race-a@example.test')),
      ...(await usersWithEmail('race-b@example.test')),
    ];
    expect(accounts).toHaveLength(1);
    expect((await codeRow(code)).usedBy).toBe(accounts[0].id);
  });
});

describe('AuthService.signIn', () => {
  it('opens a new session on every sign-in', async () => {
    const user = await createUser(db);
    const first = await service.signIn({
      email: user.email,
      password: testPassword,
      portal: 'student',
    });
    const second = await service.signIn({
      email: user.email,
      password: testPassword,
      portal: 'student',
    });
    expect(await tokens.verifyAccessToken(first.accessToken)).toBe(user.id);
    expect(second.refreshToken).not.toBe(first.refreshToken);

    const sessions = await sessionsOf(user.id);
    expect(new Set(sessions.map((row) => row.familyId)).size).toBe(2);
  });

  it('issues no tokens for a wrong password or the wrong portal', async () => {
    const user = await createUser(db);
    expect(
      await errorCode(
        service.signIn({ email: user.email, password: 'wrong-password', portal: 'student' }),
      ),
    ).toBe('UNICORE_INVALID_CREDENTIALS');
    expect(
      await errorCode(
        service.signIn({ email: user.email, password: testPassword, portal: 'partner' }),
      ),
    ).toBe('UNICORE_WRONG_PORTAL');
    expect(await sessionsOf(user.id)).toEqual([]);
  });
});

describe('with AUTH_REQUIRE_EMAIL_VERIFICATION', () => {
  const credentials = (email: string) => ({
    email,
    password: testPassword,
    portal: 'student' as const,
  });

  it('signs up without a session and mails a link stored with the account', async () => {
    const result = await strict.signUp({
      consentVersion,
      email: 'strict@example.test',
      password: 'correct horse',
      name: 'Аня',
    });
    expect(result).toEqual({ verificationRequired: true });

    const [user] = await db.select().from(users).where(eq(users.email, 'strict@example.test'));
    expect(user.emailVerifiedAt).toBeNull();
    expect(await sessionsOf(user.id)).toEqual([]);
    expect(await db.select().from(emailTokens).where(eq(emailTokens.userId, user.id))).toHaveLength(
      1,
    );
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].to).toBe('strict@example.test');
    expect(send.mock.calls[0][0].text).toContain('http://localhost:3000/v1/auth/verify?token=');
  });

  it('signs a partner up the same way, the code spent with the account', async () => {
    const code = await createPartnerCode(db);
    expect(await strict.signUp(partnerSignUp('strict-partner@example.test', code))).toEqual({
      verificationRequired: true,
    });

    const [user] = await usersWithEmail('strict-partner@example.test');
    expect(await sessionsOf(user.id)).toEqual([]);
    expect((await codeRow(code)).usedBy).toBe(user.id);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].to).toBe('strict-partner@example.test');
  });

  it('mails nothing and stores no link when the partner code is invalid', async () => {
    const email = 'strict-no-code@example.test';
    expect(
      await errorCode(strict.signUp(partnerSignUp(email, '0123456789abcdef0123456789abcdef'))),
    ).toBe('UNICORE_INVALID_CODE');
    expect(await usersWithEmail(email)).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it('turns an unconfirmed email away: UNICORE_EMAIL_NOT_CONFIRMED, 403, no session', async () => {
    const user = await createUser(db, { verified: false });
    expect(await errorCode(strict.signIn(credentials(user.email)))).toBe(
      'UNICORE_EMAIL_NOT_CONFIRMED',
    );
    expect(errorStatus.UNICORE_EMAIL_NOT_CONFIRMED).toBe(403);
    expect(await sessionsOf(user.id)).toEqual([]);
  });

  it('checks the password and the portal first', async () => {
    const user = await createUser(db, { verified: false });
    expect(
      await errorCode(strict.signIn({ ...credentials(user.email), password: 'wrong-password' })),
    ).toBe('UNICORE_INVALID_CREDENTIALS');
    expect(await errorCode(strict.signIn({ ...credentials(user.email), portal: 'partner' }))).toBe(
      'UNICORE_WRONG_PORTAL',
    );
  });

  it('lets a confirmed email in', async () => {
    const user = await createUser(db);
    const session = await strict.signIn(credentials(user.email));
    expect(await tokens.verifyAccessToken(session.accessToken)).toBe(user.id);
  });

  it('is off by default: an unconfirmed email signs in and sign-up mails nothing', async () => {
    const user = await createUser(db, { verified: false });
    await service.signIn(credentials(user.email));
    await service.signUp({
      consentVersion,
      email: 'relaxed@example.test',
      password: 'correct horse',
      name: 'Аня',
    });
    expect(send).not.toHaveBeenCalled();
  });
});
