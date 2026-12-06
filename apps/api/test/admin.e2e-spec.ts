import {
  errorMessages,
  partnerCodeResponseSchema,
  personalDataConsentVersion as consentVersion,
} from '@unicore/shared';
import { count, eq } from 'drizzle-orm';
import { AdminsService } from '../src/admin/admins.service.js';
import { partnerCodes, profiles, users } from '../src/db/schema.js';
import { createTestApp, type TestApp } from './app.js';
import { authHeader, createUser, type TestUser } from './users.js';

describe('POST /v1/admin/partner-codes', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  const issue = async (user: TestUser) =>
    t
      .http()
      .post('/v1/admin/partner-codes')
      .set(await authHeader(user));

  async function codeCount() {
    const [row] = await t.db.select({ value: count() }).from(partnerCodes);
    return row.value;
  }

  const forbidden = {
    error: { code: 'UNICORE_FORBIDDEN', message: errorMessages.UNICORE_FORBIDDEN },
  };

  it('gives an administrator a code that signs a partner up once', async () => {
    const admin = await createUser(t.db, { admin: true });
    const response = await issue(admin);
    expect(response.status).toBe(201);
    const { code } = partnerCodeResponseSchema.parse(response.body);
    expect(code).toMatch(/^[0-9a-f]{32}$/);

    const signUp = (email: string) =>
      t
        .http()
        .post('/v1/auth/sign-up')
        .send({
          consentVersion,
          email,
          password: 'correct horse',
          name: 'Лена',
          partner: { company: 'Студия', code },
        });
    const first = await signUp('studio@example.test');
    expect(first.status).toBe(201);
    const [partner] = await t.db
      .select({ accountKind: profiles.accountKind, company: profiles.company })
      .from(profiles)
      .innerJoin(users, eq(users.id, profiles.id))
      .where(eq(users.email, 'studio@example.test'));
    expect(partner).toEqual({ accountKind: 'partner', company: 'Студия' });

    const second = await signUp('studio2@example.test');
    expect(second.status).toBe(422);
    expect(second.body.error.code).toBe('UNICORE_INVALID_CODE');
  });

  it('answers 403 UNICORE_FORBIDDEN to anyone else, and issues nothing', async () => {
    const before = await codeCount();
    for (const user of [await createUser(t.db), await createUser(t.db, { kind: 'partner' })]) {
      const response = await issue(user);
      expect(response.status).toBe(403);
      expect(response.body).toEqual(forbidden);
    }
    expect(await codeCount()).toBe(before);
  });

  it('follows admin:revoke at once, with the same token', async () => {
    const admin = await createUser(t.db, { admin: true });
    expect((await issue(admin)).status).toBe(201);
    await t.app.get(AdminsService).revoke(admin.email);
    const response = await issue(admin);
    expect(response.status).toBe(403);
    expect(response.body).toEqual(forbidden);
  });
});
