import { personalDataConsentVersion as consentVersion } from '@unicore/shared';
import { eq } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import { hashPartnerCode } from '../src/admin/partner-codes.service.js';
import { TokensService } from '../src/auth/tokens.service.js';
import { emailTokens, partnerCodes, profiles, refreshTokens, users } from '../src/db/schema.js';
import { createTestApp, type TestApp } from './app.js';
import { createPartnerCode } from './partner-codes.js';
import { createUser, testPassword } from './users.js';

describe('/v1/auth', () => {
  let t: TestApp;
  let tokens: TokensService;

  beforeAll(async () => {
    t = await createTestApp();
    tokens = t.app.get(TokensService);
  });

  afterAll(async () => {
    await t.close();
  });

  const post = (path: string, body?: object) => {
    const req = t.http().post(`/v1/auth/${path}`);
    return body ? req.send(body) : req;
  };

  const sessionsOf = (userId: string) =>
    t.db.select().from(refreshTokens).where(eq(refreshTokens.userId, userId));

  const tokensShape = {
    accessToken: expect.any(String) as string,
    refreshToken: expect.any(String) as string,
    expiresIn: 900,
  };

  describe('sign-up', () => {
    it('creates a student and answers 201 with a session for them', async () => {
      const response = await post('sign-up', {
        consentVersion,
        email: ' New@Example.TEST ',
        password: 'correct horse',
        name: ' Аня ',
      }).expect(201);
      expect(response.body).toEqual(tokensShape);

      const userId = decodeJwt(response.body.accessToken as string).sub as string;
      const [user] = await t.db.select().from(users).where(eq(users.id, userId));
      expect(user.email).toBe('new@example.test');
      // The consent to the processing of personal data: its edition and when it was given.
      expect(user.consentVersion).toBe(consentVersion);
      expect(user.consentAcceptedAt).toBeInstanceOf(Date);
      const [profile] = await t.db.select().from(profiles).where(eq(profiles.id, userId));
      expect(profile).toMatchObject({ accountKind: 'student', name: 'Аня' });

      // AUTH_REQUIRE_EMAIL_VERIFICATION is off by default: no confirmation link, no mail.
      expect(await t.db.select().from(emailTokens).where(eq(emailTokens.userId, userId))).toEqual(
        [],
      );
      expect(t.mailbox.mails).toEqual([]);
    });

    it('refuses sign-up without the consent or with an older edition: 422 UNICORE_CONSENT_REQUIRED, no account', async () => {
      const account = { password: 'correct horse', name: 'Аня' };
      const cases = {
        'no-consent@example.test': {},
        'old-consent@example.test': { consentVersion: '2000-01-01' },
      };
      for (const [email, consent] of Object.entries(cases)) {
        const response = await post('sign-up', { ...account, ...consent, email }).expect(422);
        expect(response.body.error.code).toBe('UNICORE_CONSENT_REQUIRED');
        expect(await t.db.select().from(users).where(eq(users.email, email))).toEqual([]);
      }
    });

    it('rejects a short password: 422 UNICORE_WEAK_PASSWORD', async () => {
      const response = await post('sign-up', {
        consentVersion,
        email: 'short@example.test',
        password: '1234567',
        name: 'Аня',
      }).expect(422);
      expect(response.body.error.code).toBe('UNICORE_WEAK_PASSWORD');
    });

    it('rejects a taken email: 409 UNICORE_EMAIL_TAKEN', async () => {
      const user = await createUser(t.db);
      const response = await post('sign-up', {
        consentVersion,
        email: user.email.toUpperCase(),
        password: 'correct horse',
        name: 'Боря',
      }).expect(409);
      expect(response.body.error.code).toBe('UNICORE_EMAIL_TAKEN');
    });

    describe('with a partner code', () => {
      const partnerSignUp = (email: string, code: string) =>
        post('sign-up', {
          consentVersion,
          email,
          password: 'correct horse',
          name: ' Боря ',
          partner: { company: ' Компания ', code: ` ${code.toUpperCase()} ` },
        });

      it('creates a partner who signs in only through the partner portal: 201', async () => {
        const code = await createPartnerCode(t.db);
        const response = await partnerSignUp('company@example.test', code).expect(201);
        expect(response.body).toEqual(tokensShape);

        const userId = decodeJwt(response.body.accessToken as string).sub as string;
        const [profile] = await t.db.select().from(profiles).where(eq(profiles.id, userId));
        expect(profile).toMatchObject({
          accountKind: 'partner',
          name: 'Боря',
          company: 'Компания',
        });
        const [spent] = await t.db
          .select()
          .from(partnerCodes)
          .where(eq(partnerCodes.codeHash, hashPartnerCode(code)));
        expect(spent.usedBy).toBe(userId);

        const credentials = { email: 'company@example.test', password: 'correct horse' };
        await post('sign-in', { ...credentials, portal: 'partner' }).expect(200);
        const student = await post('sign-in', { ...credentials, portal: 'student' }).expect(403);
        expect(student.body.error.code).toBe('UNICORE_WRONG_PORTAL');
      });

      it('takes a code once; a spent, expired or made-up code is 422 UNICORE_INVALID_CODE, no account', async () => {
        const once = await createPartnerCode(t.db);
        await partnerSignUp('once@example.test', once).expect(201);
        const invalid = {
          'again@example.test': once,
          'spent@example.test': await createPartnerCode(t.db, { usedAt: new Date() }),
          'expired@example.test': await createPartnerCode(t.db, {
            expiresAt: new Date(Date.now() - 1000),
          }),
          'made-up@example.test': '0123456789abcdef0123456789abcdef',
        };

        for (const [email, code] of Object.entries(invalid)) {
          const response = await partnerSignUp(email, code).expect(422);
          expect(response.body.error.code).toBe('UNICORE_INVALID_CODE');
          expect(await t.db.select().from(users).where(eq(users.email, email))).toEqual([]);
        }
      });
    });

    it('rejects a request without a body: 422 UNICORE_INVALID_INPUT', async () => {
      const response = await post('sign-up').expect(422);
      expect(response.body.error.code).toBe('UNICORE_INVALID_INPUT');
    });
  });

  describe('sign-in', () => {
    it('answers 200 with a session of the user', async () => {
      const user = await createUser(t.db);
      const response = await post('sign-in', {
        email: user.email,
        password: testPassword,
        portal: 'student',
      }).expect(200);
      expect(response.body).toEqual(tokensShape);
      expect(await tokens.verifyAccessToken(response.body.accessToken as string)).toBe(user.id);
    });

    it('answers a wrong password and an unknown email with the same 401', async () => {
      const user = await createUser(t.db);
      const wrongPassword = await post('sign-in', {
        email: user.email,
        password: 'wrong-password',
        portal: 'student',
      }).expect(401);
      const unknownEmail = await post('sign-in', {
        email: 'nobody@example.test',
        password: testPassword,
        portal: 'student',
      }).expect(401);
      expect(wrongPassword.body.error.code).toBe('UNICORE_INVALID_CREDENTIALS');
      expect(unknownEmail.body).toEqual(wrongPassword.body);
    });

    it('turns a student away from the partner portal: 403 UNICORE_WRONG_PORTAL, no tokens', async () => {
      const student = await createUser(t.db);
      const response = await post('sign-in', {
        email: student.email,
        password: testPassword,
        portal: 'partner',
      }).expect(403);
      expect(response.body).toEqual({
        error: { code: 'UNICORE_WRONG_PORTAL', message: expect.any(String) as string },
      });
      expect(await sessionsOf(student.id)).toEqual([]);
    });

    it('lets a partner in only through the partner portal', async () => {
      const partner = await createUser(t.db, { kind: 'partner' });
      const credentials = { email: partner.email, password: testPassword };
      await post('sign-in', { ...credentials, portal: 'partner' }).expect(200);
      const response = await post('sign-in', { ...credentials, portal: 'student' }).expect(403);
      expect(response.body.error.code).toBe('UNICORE_WRONG_PORTAL');
    });
  });

  describe('refresh and sign-out', () => {
    async function signIn() {
      const user = await createUser(t.db);
      const response = await post('sign-in', {
        email: user.email,
        password: testPassword,
        portal: 'student',
      }).expect(200);
      return response.body as { accessToken: string; refreshToken: string };
    }

    it('exchanges a refresh token for a new pair; the old one then revokes the session', async () => {
      const first = await signIn();
      const response = await post('refresh', { refreshToken: first.refreshToken }).expect(200);
      expect(response.body).toEqual(tokensShape);
      const second = response.body as typeof first;
      expect(second.refreshToken).not.toBe(first.refreshToken);

      const reused = await post('refresh', { refreshToken: first.refreshToken }).expect(401);
      expect(reused.body.error.code).toBe('UNICORE_AUTH_REQUIRED');
      await post('refresh', { refreshToken: second.refreshToken }).expect(401);
    });

    it('signs out with 204, after which the refresh token no longer works', async () => {
      const session = await signIn();
      const response = await post('sign-out', { refreshToken: session.refreshToken }).expect(204);
      expect(response.text).toBe('');

      const refresh = await post('refresh', { refreshToken: session.refreshToken }).expect(401);
      expect(refresh.body.error.code).toBe('UNICORE_AUTH_REQUIRED');
    });

    it('answers 204 to a repeated sign-out and to an unknown token', async () => {
      const session = await signIn();
      await post('sign-out', { refreshToken: session.refreshToken }).expect(204);
      await post('sign-out', { refreshToken: session.refreshToken }).expect(204);
      await post('sign-out', { refreshToken: 'not-a-token' }).expect(204);
    });

    it('rejects an empty refresh token: 422 UNICORE_INVALID_INPUT', async () => {
      const response = await post('refresh', { refreshToken: '' }).expect(422);
      expect(response.body.error.code).toBe('UNICORE_INVALID_INPUT');
    });
  });
});
