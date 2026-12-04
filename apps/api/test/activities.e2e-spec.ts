import { randomUUID } from 'node:crypto';
import { uploadPhotoResponseSchema } from '@unicore/shared';
import { count, eq, inArray } from 'drizzle-orm';
import {
  activities,
  exclusions,
  organizations,
  participants,
  photos,
  saved,
} from '../src/db/schema.js';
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

  /** POST /v1/photos with a small JPEG of the user; the id of the photo. */
  async function uploadPhoto(user: TestUser) {
    const response = await t
      .http()
      .post('/v1/photos')
      .set(await authHeader(user))
      .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), {
        filename: 'photo.jpg',
        contentType: 'image/jpeg',
      });
    expect(response.status).toBe(201);
    return uploadPhotoResponseSchema.parse(response.body).id;
  }

  async function photosOf(ids: string[]) {
    const rows = await t.db
      .select({ id: photos.id, activityId: photos.activityId, position: photos.position })
      .from(photos)
      .where(inArray(photos.id, ids));
    return ids.map((id) => rows.find((row) => row.id === id));
  }

  it('attaches the uploaded photos in their order, each to one event of their owner', async () => {
    const author = await createUser(t.db);
    const other = await createUser(t.db);
    const photoIds = [await uploadPhoto(author), await uploadPhoto(author)];

    const created = await post(author, body({ photoIds }));
    expect(created.status).toBe(201);
    const { id } = created.body as { id: string };
    expect(await photosOf(photoIds)).toEqual([
      { id: photoIds[0], activityId: id, position: 0 },
      { id: photoIds[1], activityId: id, position: 1 },
    ]);

    const six = [];
    for (let i = 0; i < 6; i++) six.push(await uploadPhoto(author));
    const before = await activityCount();
    for (const [user, ids] of [
      // Already attached, someone else's, six of them.
      [author, [photoIds[0]]],
      [other, [six[0]]],
      [author, six],
    ] as [TestUser, string[]][]) {
      const response = await post(user, body({ photoIds: ids }));
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('UNICORE_INVALID_PHOTOS');
    }
    expect(await activityCount()).toBe(before);
    expect((await photosOf(six)).every((photo) => photo?.activityId === null)).toBe(true);
  });
});

describe('PUT /v1/activities/:id/membership', () => {
  let t: TestApp;
  let host: TestUser;
  let student: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    host = await createUser(t.db);
    student = await createUser(t.db);
  });

  afterAll(async () => {
    await t.close();
  });

  const put = async (user: TestUser, id: string, payload: object) =>
    t
      .http()
      .put(`/v1/activities/${id}/membership`)
      .set(await authHeader(user))
      .send(payload);

  /** An event straight in the database, so its start may be in the past. */
  async function createEvent(options: { capacity?: number; startsAt?: Date } = {}) {
    const [event] = await t.db
      .insert(activities)
      .values({
        hostId: host.id,
        title: 'Вечер настолок',
        description: 'Играем в настольные игры и знакомимся',
        category: 'Общение',
        location: 'Корпус Г, 2-12',
        startsAt: options.startsAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000),
        capacity: options.capacity ?? 8,
      })
      .returning({ id: activities.id });
    return event.id;
  }

  const membersOf = (id: string) =>
    t.db
      .select({ userId: participants.userId })
      .from(participants)
      .where(eq(participants.activityId, id));

  it('answers 204 to joining and leaving, and a repeat changes nothing', async () => {
    const event = await createEvent();
    for (let i = 0; i < 2; i++) {
      const response = await put(student, event, { joined: true });
      expect(response.status).toBe(204);
      expect(response.text).toBe('');
    }
    expect(await membersOf(event)).toEqual([{ userId: student.id }]);

    for (let i = 0; i < 2; i++) {
      expect((await put(student, event, { joined: false })).status).toBe(204);
    }
    expect(await membersOf(event)).toEqual([]);
  });

  it.each([
    ['an id that is not a UUID', 'not-a-uuid', { joined: true }],
    ['a missing "joined"', undefined, {}],
    ['a "joined" that is not a boolean', undefined, { joined: 'yes' }],
  ])('answers 422 UNICORE_INVALID_INPUT for %s', async (_label, id, payload) => {
    const event = await createEvent();
    const response = await put(student, id ?? event, payload);
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('UNICORE_INVALID_INPUT');
    expect(await membersOf(event)).toEqual([]);
  });

  it('answers the rules of the service with their codes and statuses', async () => {
    const partner = await createUser(t.db, { kind: 'partner' });
    const removed = await createUser(t.db);
    const event = await createEvent();
    await t.db.insert(exclusions).values({ activityId: event, userId: removed.id });
    // The host takes one of the two seats, the student the other.
    const full = await createEvent({ capacity: 2 });
    expect((await put(student, full, { joined: true })).status).toBe(204);
    const started = await createEvent({ startsAt: new Date(Date.now() - 60_000) });

    const cases: [TestUser, string, number, string][] = [
      [student, randomUUID(), 404, 'UNICORE_NOT_FOUND'],
      [removed, event, 404, 'UNICORE_NOT_FOUND'],
      [host, event, 409, 'UNICORE_HOST'],
      [partner, event, 409, 'UNICORE_PARTNER_JOIN'],
      [removed, full, 409, 'UNICORE_FULL'],
      [student, started, 409, 'UNICORE_PAST'],
    ];
    for (const [user, id, status, code] of cases) {
      const response = await put(user, id, { joined: true });
      expect(response.status, code).toBe(status);
      expect(response.body.error.code).toBe(code);
    }
    expect(await membersOf(event)).toEqual([]);
    expect(await membersOf(full)).toEqual([{ userId: student.id }]);
    expect(await membersOf(started)).toEqual([]);
  });
});

describe('PUT /v1/activities/:id/saved', () => {
  let t: TestApp;
  let host: TestUser;
  let student: TestUser;
  let event: string;

  beforeAll(async () => {
    t = await createTestApp();
    host = await createUser(t.db);
    student = await createUser(t.db);
    const created = await t
      .http()
      .post('/v1/activities')
      .set(await authHeader(host))
      .send(body());
    event = created.body.id as string;
  });

  afterAll(async () => {
    await t.close();
  });

  const put = async (user: TestUser, id: string, payload: object) =>
    t
      .http()
      .put(`/v1/activities/${id}/saved`)
      .set(await authHeader(user))
      .send(payload);

  const bookmarksOf = (id: string) =>
    t.db.select({ userId: saved.userId }).from(saved).where(eq(saved.activityId, id));

  it('answers 204 to saving and unsaving, and a repeat changes nothing', async () => {
    for (let i = 0; i < 2; i++) {
      const response = await put(student, event, { saved: true });
      expect(response.status).toBe(204);
      expect(response.text).toBe('');
    }
    expect(await bookmarksOf(event)).toEqual([{ userId: student.id }]);

    for (let i = 0; i < 2; i++) {
      expect((await put(student, event, { saved: false })).status).toBe(204);
    }
    expect(await bookmarksOf(event)).toEqual([]);
  });

  it.each([
    ['an id that is not a UUID', 'not-a-uuid', { saved: true }],
    ['a missing "saved"', undefined, {}],
    ['a "saved" that is not a boolean', undefined, { saved: 'yes' }],
  ])('answers 422 UNICORE_INVALID_INPUT for %s', async (_label, id, payload) => {
    const response = await put(student, id ?? event, payload);
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('UNICORE_INVALID_INPUT');
    expect(await bookmarksOf(event)).toEqual([]);
  });

  it('answers 404 UNICORE_NOT_FOUND for a missing event and for a removed user', async () => {
    const removed = await createUser(t.db);
    await t.db.insert(exclusions).values({ activityId: event, userId: removed.id });
    for (const [user, id] of [
      [student, randomUUID()],
      [removed, event],
    ] as const) {
      const response = await put(user, id, { saved: true });
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('UNICORE_NOT_FOUND');
    }
    expect(await bookmarksOf(event)).toEqual([]);
  });
});
