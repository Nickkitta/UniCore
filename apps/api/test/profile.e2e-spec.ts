import { errorMessages } from '@unicore/shared';
import { eq } from 'drizzle-orm';
import { admins, groups, profiles, users } from '../src/db/schema.js';
import { createTestApp, type TestApp } from './app.js';
import { authHeader, createUser, type TestUser } from './users.js';

describe('PATCH /v1/profile', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
    // The list of groups is filled by the seeder (6.3).
    await t.db.insert(groups).values({ faculty: 'ИМИТ', groupName: 'ПИ-231' });
  });

  afterAll(async () => {
    await t.close();
  });

  const patch = async (user: TestUser, body: object) =>
    t
      .http()
      .patch('/v1/profile')
      .set(await authHeader(user))
      .send(body);

  async function profileOf(id: string) {
    const [row] = await t.db.select().from(profiles).where(eq(profiles.id, id));
    return row;
  }

  it('answers 204 and changes the profile', async () => {
    const user = await createUser(t.db);
    const response = await patch(user, {
      name: '  Аня ',
      faculty: 'ИМИТ',
      course: '2',
      group: 'ПИ-231',
      bio: 'Люблю хакатоны',
      interests: ['Спорт'],
      theme: 'light',
    });
    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    expect(await profileOf(user.id)).toMatchObject({
      name: 'Аня',
      faculty: 'ИМИТ',
      course: '2',
      groupName: 'ПИ-231',
      bio: 'Люблю хакатоны',
      interests: ['Спорт'],
      theme: 'light',
    });
  });

  it('answers 401 without a token', async () => {
    const response = await t.http().patch('/v1/profile').send({ theme: 'light' });
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNICORE_AUTH_REQUIRED');
  });

  it.each([
    ['an empty name', { name: '   ' }],
    ['a name of 41 characters', { name: 'я'.repeat(41) }],
    ['an institute of 81 characters', { faculty: 'я'.repeat(81) }],
    ['course 7', { course: '7' }],
    ['a group of 21 characters', { group: 'я'.repeat(21) }],
    ['a bio of 301 characters', { bio: 'я'.repeat(301) }],
    ['an unknown interest', { interests: ['Шахматы'] }],
    ['the filter "Все" as an interest', { interests: ['Все'] }],
    ['an unknown theme', { theme: 'dark' }],
    ['a company of 81 characters', { company: 'я'.repeat(81) }],
    ['a company description of 401 characters', { companyAbout: 'я'.repeat(401) }],
  ])('answers 422 UNICORE_INVALID_INPUT for %s', async (_label, body) => {
    const user = await createUser(t.db, { kind: 'partner' });
    const before = await profileOf(user.id);
    const response = await patch(user, body);
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('UNICORE_INVALID_INPUT');
    expect(await profileOf(user.id)).toEqual(before);
  });

  it('ignores the account kind, the admin role, the id and the email in the body', async () => {
    const user = await createUser(t.db);
    const other = await createUser(t.db);
    const otherBefore = await profileOf(other.id);

    const response = await patch(user, {
      name: 'Аня',
      id: other.id,
      email: 'hijack@example.test',
      accountKind: 'partner',
      isAdmin: true,
    });
    expect(response.status).toBe(204);

    expect(await profileOf(user.id)).toMatchObject({ name: 'Аня', accountKind: 'student' });
    expect(await profileOf(other.id)).toEqual(otherBefore);
    const [account] = await t.db.select().from(users).where(eq(users.id, user.id));
    expect(account.email).toBe(user.email);
    expect(await t.db.select().from(admins).where(eq(admins.userId, user.id))).toEqual([]);
  });

  it('answers 422 UNICORE_INVALID_GROUP for a pair not in the list', async () => {
    const user = await createUser(t.db);
    const response = await patch(user, { faculty: 'ИМИТ', group: 'ПИ-999' });
    expect(response.status).toBe(422);
    expect(response.body).toEqual({
      error: { code: 'UNICORE_INVALID_GROUP', message: errorMessages.UNICORE_INVALID_GROUP },
    });
  });

  it('answers 422 UNICORE_INVALID_INPUT for a field of the other kind of account', async () => {
    const partner = await createUser(t.db, { kind: 'partner' });
    const student = await createUser(t.db);
    for (const [user, body] of [
      [partner, { faculty: 'ИМИТ', group: 'ПИ-231' }],
      [partner, { company: '  ' }],
      [student, { company: 'Студия' }],
    ] as const) {
      const response = await patch(user, body);
      expect(response.status, JSON.stringify(body)).toBe(422);
      expect(response.body.error.code).toBe('UNICORE_INVALID_INPUT');
    }
  });
});
