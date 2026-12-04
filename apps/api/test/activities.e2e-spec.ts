import { randomUUID } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { activities, organizations } from '../src/db/schema.js';
import { createTestApp, type TestApp } from './app.js';
import { authHeader, createUser, type TestUser } from './users.js';

/** A valid body; the start is a day ahead of the real clock, which the server uses. */
function body(overrides: object = {}) {
  return {
    title: 'Вечер настолок',
    description: 'Играем в настольные игры и знакомимся',
    location: 'Корпус Г, 2-12',
    category: 'Общение',
    startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    capacity: 8,
    ...overrides,
  };
}

describe('POST /v1/activities', () => {
  let t: TestApp;
  let student: TestUser;
  let partner: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    student = await createUser(t.db);
    partner = await createUser(t.db, { kind: 'partner' });
  });

  afterAll(async () => {
    await t.close();
  });

  const post = async (user: TestUser, payload: object) =>
    t
      .http()
      .post('/v1/activities')
      .set(await authHeader(user))
      .send(payload);

  async function activityCount() {
    const [row] = await t.db.select({ value: count() }).from(activities);
    return row.value;
  }

  it('answers 201 with the id of the new event', async () => {
    const response = await post(
      student,
      body({
        title: '  Вечер настолок ',
        location: ' Корпус Г, 2-12 ',
        priceRub: 150,
        coordinates: { latitude: 48.66, longitude: 44.43 },
        tags: ['Настолки'],
      }),
    );
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ id: expect.any(String) });

    const [row] = await t.db
      .select()
      .from(activities)
      .where(eq(activities.id, response.body.id as string));
    expect(row).toMatchObject({
      hostId: student.id,
      kind: 'event',
      title: 'Вечер настолок',
      location: 'Корпус Г, 2-12',
      priceRub: 150,
      latitude: 48.66,
      longitude: 44.43,
      tags: ['Настолки'],
      partnerBadge: null,
    });
  });

  it('answers 401 without a token', async () => {
    const response = await t.http().post('/v1/activities').send(body());
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNICORE_AUTH_REQUIRED');
  });

  it.each([
    ['a title of 4 characters', { title: 'Кино' }],
    ['a title of 81 characters', { title: 'я'.repeat(81) }],
    ['a description of 14 characters', { description: 'я'.repeat(14) }],
    ['a description of 1501 characters', { description: 'я'.repeat(1501) }],
    ['a location of 2 characters', { location: '  Г2 ' }],
    ['a location of 121 characters', { location: 'я'.repeat(121) }],
    ['an unknown category', { category: 'Шахматы' }],
    ['the filter "Все" as a category', { category: 'Все' }],
    ['capacity 1', { capacity: 1 }],
    ['capacity 101', { capacity: 101 }],
    ['a fractional capacity', { capacity: 2.5 }],
    ['a negative price', { priceRub: -1 }],
    ['a price over a million', { priceRub: 1_000_001 }],
    ['latitude 91', { coordinates: { latitude: 91, longitude: 44 } }],
    ['longitude 181', { coordinates: { latitude: 48, longitude: 181 } }],
    ['a latitude without a longitude', { coordinates: { latitude: 48 } }],
    ['a date not in ISO 8601', { startsAt: '05.12.2026 18:00' }],
    ['a date without an offset', { startsAt: '2030-12-05T18:00:00' }],
    ['an unknown badge', { partnerBadge: 'Вечеринка' }],
    ['a photo id that is not a UUID', { photoIds: ['photo.jpg'] }],
  ])('answers 422 UNICORE_INVALID_INPUT for %s', async (_label, overrides) => {
    const before = await activityCount();
    const response = await post(student, body(overrides));
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('UNICORE_INVALID_INPUT');
    expect(await activityCount()).toBe(before);
  });

  it('answers the rules of the service with their codes and statuses', async () => {
    const owner = await createUser(t.db);
    const [organization] = await t.db
      .insert(organizations)
      .values({ ownerId: owner.id, name: 'Клуб настольных игр' })
      .returning({ id: organizations.id });

    const cases: [TestUser, object, number, string][] = [
      [student, { startsAt: new Date(Date.now() - 60_000).toISOString() }, 409, 'UNICORE_PAST'],
      [student, { tags: ['произвольный тег'] }, 422, 'UNICORE_INVALID_TAGS'],
      [student, { organizationId: organization.id }, 403, 'UNICORE_ORGANIZATION_FORBIDDEN'],
      [student, { partnerBadge: 'Стажировка' }, 403, 'UNICORE_FORBIDDEN'],
      [student, { photoIds: [randomUUID()] }, 422, 'UNICORE_INVALID_PHOTOS'],
      [partner, {}, 422, 'UNICORE_INVALID_INPUT'],
    ];
    const before = await activityCount();
    for (const [user, overrides, status, code] of cases) {
      const response = await post(user, body(overrides));
      expect(response.status, code).toBe(status);
      expect(response.body.error.code).toBe(code);
    }
    expect(await activityCount()).toBe(before);

    const own = await post(owner, body({ organizationId: organization.id }));
    expect(own.status).toBe(201);
  });

  it('publishes a partner event with a badge', async () => {
    const response = await post(partner, body({ partnerBadge: 'Экскурсия' }));
    expect(response.status).toBe(201);
    const [row] = await t.db
      .select()
      .from(activities)
      .where(eq(activities.id, response.body.id as string));
    expect(row).toMatchObject({ hostId: partner.id, partnerBadge: 'Экскурсия' });
  });

  it('ignores the host, the kind, the featured flag and the seed key in the body', async () => {
    const other = await createUser(t.db);
    const response = await post(
      student,
      body({ hostId: other.id, kind: 'invite', featured: true, seedKey: 'claim' }),
    );
    expect(response.status).toBe(201);
    const [row] = await t.db
      .select()
      .from(activities)
      .where(eq(activities.id, response.body.id as string));
    expect(row).toMatchObject({
      hostId: student.id,
      kind: 'event',
      featured: false,
      seedKey: null,
    });
  });
});
