import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type { CreateActivityRequest } from '@unicore/shared';
import { count, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import {
  activities,
  exclusions,
  organizations,
  participants,
  photos,
  saved,
} from '../db/schema.js';
import { ActivitiesService } from './activities.service.js';

let client: PGlite;
let db: Db;
let service: ActivitiesService;

// The service on its own, without Nest: an in-memory PGlite with the migrations applied.
beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
  service = new ActivitiesService(db);
});

afterAll(async () => {
  await client.close();
});

const now = new Date('2026-12-04T12:00:00Z');
const tomorrow = '2026-12-05T15:30:00.000Z';

/** A valid request as the schema passes it on: trimmed strings, defaults filled in. */
function input(overrides: Partial<CreateActivityRequest> = {}): CreateActivityRequest {
  return {
    title: 'Вечер настолок',
    description: 'Играем в настольные игры и знакомимся',
    location: 'Корпус Г, 2-12',
    category: 'Общение',
    startsAt: tomorrow,
    capacity: 8,
    priceRub: 0,
    coordinates: null,
    tags: [],
    photoIds: [],
    ...overrides,
  };
}

async function activityOf(id: string) {
  const [row] = await db.select().from(activities).where(eq(activities.id, id));
  return row;
}

async function activityCount() {
  const [row] = await db.select({ value: count() }).from(activities);
  return row.value;
}

/** The code of the DomainError the promise rejects with; checks that no event was written. */
async function errorCode(promise: Promise<unknown>) {
  const before = await activityCount();
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DomainError);
  expect(await activityCount()).toBe(before);
  return (error as DomainError).code;
}

async function createOrganization(ownerId: string) {
  const [organization] = await db
    .insert(organizations)
    .values({ ownerId, name: 'Клуб настольных игр' })
    .returning({ id: organizations.id });
  return organization.id;
}

/** An event straight in the database: any start, including one in the past. */
async function createEvent(hostId: string, options: { capacity?: number; startsAt?: Date } = {}) {
  const [event] = await db
    .insert(activities)
    .values({
      hostId,
      title: 'Вечер настолок',
      description: 'Играем в настольные игры и знакомимся',
      category: 'Общение',
      location: 'Корпус Г, 2-12',
      startsAt: options.startsAt ?? new Date(tomorrow),
      capacity: options.capacity ?? 8,
    })
    .returning({ id: activities.id });
  return event.id;
}

describe('ActivitiesService.create for a student', () => {
  it('publishes an event of the user', async () => {
    const user = await createUser(db);
    const { id } = await service.create(
      user.id,
      input({
        priceRub: 300,
        coordinates: { latitude: 48.66, longitude: 44.43 },
        tags: ['Настолки', 'Знакомства'],
      }),
      now,
    );
    expect(await activityOf(id)).toMatchObject({
      hostId: user.id,
      organizationId: null,
      kind: 'event',
      title: 'Вечер настолок',
      description: 'Играем в настольные игры и знакомимся',
      category: 'Общение',
      startsAt: new Date(tomorrow),
      location: 'Корпус Г, 2-12',
      capacity: 8,
      priceRub: 300,
      latitude: 48.66,
      longitude: 44.43,
      tags: ['Настолки', 'Знакомства'],
      featured: false,
      partnerBadge: null,
      seedKey: null,
    });
  });

  it('stores no coordinates without a point', async () => {
    const user = await createUser(db);
    const { id } = await service.create(user.id, input(), now);
    expect(await activityOf(id)).toMatchObject({ latitude: null, longitude: null, tags: [] });
  });

  it('accepts four different tags from the list, in their order', async () => {
    const user = await createUser(db);
    const tags = ['Кино', 'Музыка', 'Книги', 'Для новичков'];
    const { id } = await service.create(user.id, input({ tags }), now);
    expect((await activityOf(id)).tags).toEqual(tags);
  });

  it.each([
    ['five tags', ['Кино', 'Музыка', 'Книги', 'Дизайн', 'Наука']],
    ['a repeated tag', ['Кино', 'Кино']],
    ['a tag not from the list', ['произвольный тег']],
  ])('rejects %s with UNICORE_INVALID_TAGS', async (_label, tags) => {
    const user = await createUser(db);
    expect(await errorCode(service.create(user.id, input({ tags }), now))).toBe(
      'UNICORE_INVALID_TAGS',
    );
  });

  it('rejects a start now or in the past with UNICORE_PAST', async () => {
    const user = await createUser(db);
    for (const startsAt of [now.toISOString(), '2026-12-04T11:59:00.000Z']) {
      expect(await errorCode(service.create(user.id, input({ startsAt }), now)), startsAt).toBe(
        'UNICORE_PAST',
      );
    }
    const { id } = await service.create(
      user.id,
      input({ startsAt: '2026-12-04T12:01:00.000Z' }),
      now,
    );
    expect((await activityOf(id)).startsAt).toEqual(new Date('2026-12-04T12:01:00Z'));
  });

  it('compares the start with an offset as an instant', async () => {
    const user = await createUser(db);
    // 14:30 in Volgograd (+03:00) is 11:30 UTC: already past.
    expect(
      await errorCode(
        service.create(user.id, input({ startsAt: '2026-12-04T14:30:00+03:00' }), now),
      ),
    ).toBe('UNICORE_PAST');
  });

  it('publishes on behalf of an own community', async () => {
    const user = await createUser(db);
    const organizationId = await createOrganization(user.id);
    const { id } = await service.create(user.id, input({ organizationId }), now);
    expect((await activityOf(id)).organizationId).toBe(organizationId);
  });

  it("rejects another's or a missing community with UNICORE_ORGANIZATION_FORBIDDEN", async () => {
    const user = await createUser(db);
    const owner = await createUser(db);
    const organizationId = await createOrganization(owner.id);
    for (const id of [organizationId, randomUUID()]) {
      expect(await errorCode(service.create(user.id, input({ organizationId: id }), now)), id).toBe(
        'UNICORE_ORGANIZATION_FORBIDDEN',
      );
    }
  });

  it('accepts a null community', async () => {
    const user = await createUser(db);
    const { id } = await service.create(user.id, input({ organizationId: null }), now);
    expect((await activityOf(id)).organizationId).toBeNull();
  });

  it('rejects a partner badge with UNICORE_FORBIDDEN', async () => {
    const user = await createUser(db);
    expect(
      await errorCode(service.create(user.id, input({ partnerBadge: 'Стажировка' }), now)),
    ).toBe('UNICORE_FORBIDDEN');
  });
});

describe('ActivitiesService.create for a partner', () => {
  it('publishes an event with a badge', async () => {
    const partner = await createUser(db, { kind: 'partner' });
    const { id } = await service.create(
      partner.id,
      input({ partnerBadge: 'Экскурсия', tags: ['Наука'] }),
      now,
    );
    expect(await activityOf(id)).toMatchObject({
      hostId: partner.id,
      kind: 'event',
      partnerBadge: 'Экскурсия',
      organizationId: null,
      tags: ['Наука'],
    });
  });

  it('requires a badge', async () => {
    const partner = await createUser(db, { kind: 'partner' });
    expect(await errorCode(service.create(partner.id, input(), now))).toBe('UNICORE_INVALID_INPUT');
  });

  it('rejects a community with UNICORE_ORGANIZATION_FORBIDDEN, even an own one', async () => {
    const partner = await createUser(db, { kind: 'partner' });
    const organizationId = await createOrganization(partner.id);
    expect(
      await errorCode(
        service.create(partner.id, input({ partnerBadge: 'Стажировка', organizationId }), now),
      ),
    ).toBe('UNICORE_ORGANIZATION_FORBIDDEN');
  });

  it('checks tags and the date like for a student', async () => {
    const partner = await createUser(db, { kind: 'partner' });
    const badge = { partnerBadge: 'Мастер-класс' } as const;
    expect(
      await errorCode(service.create(partner.id, input({ ...badge, tags: ['Кино', 'Кино'] }), now)),
    ).toBe('UNICORE_INVALID_TAGS');
    expect(
      await errorCode(
        service.create(partner.id, input({ ...badge, startsAt: now.toISOString() }), now),
      ),
    ).toBe('UNICORE_PAST');
  });
});

describe('ActivitiesService.create with photos', () => {
  /** An uploaded photo of the user straight in the database; the file isn't needed to attach it. */
  async function upload(ownerId: string, attachTo?: { activityId: string; position: number }) {
    const [photo] = await db
      .insert(photos)
      .values({ ownerId, sizeBytes: 100, ...attachTo })
      .returning({ id: photos.id });
    return photo.id;
  }

  async function photosOf(ids: string[]) {
    const rows = await db
      .select({ id: photos.id, activityId: photos.activityId, position: photos.position })
      .from(photos)
      .where(inArray(photos.id, ids));
    return ids.map((id) => rows.find((row) => row.id === id));
  }

  it('attaches the own photos in the order of photoIds', async () => {
    const user = await createUser(db);
    const photoIds = [await upload(user.id), await upload(user.id), await upload(user.id)];
    const { id } = await service.create(user.id, input({ photoIds }), now);
    expect(await photosOf(photoIds)).toEqual(
      photoIds.map((photoId, position) => ({ id: photoId, activityId: id, position })),
    );
  });

  it('attaches the photos of a partner too', async () => {
    const partner = await createUser(db, { kind: 'partner' });
    const photoIds = [await upload(partner.id)];
    const { id } = await service.create(
      partner.id,
      input({ partnerBadge: 'Экскурсия', photoIds }),
      now,
    );
    expect((await photosOf(photoIds))[0]?.activityId).toBe(id);
  });

  it('takes five photos and turns away six: UNICORE_INVALID_PHOTOS', async () => {
    const user = await createUser(db);
    const six = [];
    for (let i = 0; i < 6; i++) six.push(await upload(user.id));
    expect(await errorCode(service.create(user.id, input({ photoIds: six }), now))).toBe(
      'UNICORE_INVALID_PHOTOS',
    );
    expect((await photosOf(six)).every((photo) => photo?.activityId === null)).toBe(true);

    const { id } = await service.create(user.id, input({ photoIds: six.slice(0, 5) }), now);
    expect((await photosOf(six.slice(0, 5))).map((photo) => photo?.activityId)).toEqual(
      Array(5).fill(id),
    );
  });

  it('turns away a photo of someone else and attaches none of the request', async () => {
    const user = await createUser(db);
    const other = await createUser(db);
    const own = await upload(user.id);
    const foreign = await upload(other.id);
    expect(await errorCode(service.create(user.id, input({ photoIds: [own, foreign] }), now))).toBe(
      'UNICORE_INVALID_PHOTOS',
    );
    expect(await photosOf([own, foreign])).toEqual([
      { id: own, activityId: null, position: null },
      { id: foreign, activityId: null, position: null },
    ]);
  });

  it('turns away a photo attached to another event', async () => {
    const user = await createUser(db);
    const first = await upload(user.id);
    const { id } = await service.create(user.id, input({ photoIds: [first] }), now);
    expect(await errorCode(service.create(user.id, input({ photoIds: [first] }), now))).toBe(
      'UNICORE_INVALID_PHOTOS',
    );
    expect(await photosOf([first])).toEqual([{ id: first, activityId: id, position: 0 }]);
  });

  it('turns away an unknown photo and a repeated one', async () => {
    const user = await createUser(db);
    const photo = await upload(user.id);
    for (const photoIds of [[randomUUID()], [photo, photo]]) {
      expect(await errorCode(service.create(user.id, input({ photoIds }), now))).toBe(
        'UNICORE_INVALID_PHOTOS',
      );
    }
    expect(await photosOf([photo])).toEqual([{ id: photo, activityId: null, position: null }]);
  });
});

describe('ActivitiesService.create', () => {
  it('answers UNICORE_AUTH_REQUIRED for a deleted account', async () => {
    expect(await errorCode(service.create(randomUUID(), input(), now))).toBe(
      'UNICORE_AUTH_REQUIRED',
    );
  });
});

describe('ActivitiesService.setJoined', () => {
  async function membersOf(activityId: string) {
    return db
      .select({ userId: participants.userId, isCohost: participants.isCohost })
      .from(participants)
      .where(eq(participants.activityId, activityId));
  }

  it('joins once, however many times it is asked', async () => {
    const host = await createUser(db);
    const user = await createUser(db);
    const event = await createEvent(host.id);
    await service.setJoined(user.id, event, true, now);
    await service.setJoined(user.id, event, true, now);
    expect(await membersOf(event)).toEqual([{ userId: user.id, isCohost: false }]);
  });

  it('leaves with the cohost role, and leaving again changes nothing', async () => {
    const host = await createUser(db);
    const user = await createUser(db);
    const stranger = await createUser(db);
    const event = await createEvent(host.id);
    await db.insert(participants).values({ activityId: event, userId: user.id, isCohost: true });

    await service.setJoined(user.id, event, false, now);
    expect(await membersOf(event)).toEqual([]);
    await service.setJoined(user.id, event, false, now);
    await service.setJoined(stranger.id, event, false, now);

    // Joining again doesn't bring the role back.
    await service.setJoined(user.id, event, true, now);
    expect(await membersOf(event)).toEqual([{ userId: user.id, isCohost: false }]);
  });

  it('answers UNICORE_NOT_FOUND for a missing event and for a removed user', async () => {
    const host = await createUser(db);
    const user = await createUser(db);
    const event = await createEvent(host.id);
    await db.insert(exclusions).values({ activityId: event, userId: user.id });
    for (const joined of [true, false]) {
      expect(await errorCode(service.setJoined(user.id, randomUUID(), joined, now))).toBe(
        'UNICORE_NOT_FOUND',
      );
      expect(await errorCode(service.setJoined(user.id, event, joined, now))).toBe(
        'UNICORE_NOT_FOUND',
      );
    }
    expect(await membersOf(event)).toEqual([]);
  });

  it('answers UNICORE_HOST to the host, joining or leaving', async () => {
    const host = await createUser(db);
    const event = await createEvent(host.id);
    for (const joined of [true, false]) {
      expect(await errorCode(service.setJoined(host.id, event, joined, now))).toBe('UNICORE_HOST');
    }
    expect(await membersOf(event)).toEqual([]);
  });

  it('answers UNICORE_PARTNER_JOIN to a partner, who may still leave', async () => {
    const host = await createUser(db);
    const partner = await createUser(db, { kind: 'partner' });
    const event = await createEvent(host.id);
    expect(await errorCode(service.setJoined(partner.id, event, true, now))).toBe(
      'UNICORE_PARTNER_JOIN',
    );
    await service.setJoined(partner.id, event, false, now);
    expect(await membersOf(event)).toEqual([]);
  });

  it('answers UNICORE_PAST once the event has started, but lets members stay and leave', async () => {
    const host = await createUser(db);
    const member = await createUser(db);
    const late = await createUser(db);
    const event = await createEvent(host.id, { startsAt: new Date('2026-12-04T18:00:00Z') });
    await service.setJoined(member.id, event, true, now);

    const started = new Date('2026-12-04T18:00:00Z');
    const later = new Date('2026-12-04T19:00:00Z');
    for (const moment of [started, later]) {
      expect(await errorCode(service.setJoined(late.id, event, true, moment))).toBe('UNICORE_PAST');
    }
    await service.setJoined(member.id, event, true, later);
    expect(await membersOf(event)).toEqual([{ userId: member.id, isCohost: false }]);
    await service.setJoined(member.id, event, false, later);
    expect(await membersOf(event)).toEqual([]);
  });

  it('counts the seat of a student host and answers UNICORE_FULL', async () => {
    const host = await createUser(db);
    const [first, second, third] = await Promise.all([
      createUser(db),
      createUser(db),
      createUser(db),
    ]);
    const event = await createEvent(host.id, { capacity: 3 });
    await service.setJoined(first.id, event, true, now);
    await service.setJoined(second.id, event, true, now);
    expect(await errorCode(service.setJoined(third.id, event, true, now))).toBe('UNICORE_FULL');
    expect(await membersOf(event)).toHaveLength(2);

    await service.setJoined(first.id, event, false, now);
    await service.setJoined(third.id, event, true, now);
    expect((await membersOf(event)).map((member) => member.userId).sort()).toEqual(
      [second.id, third.id].sort(),
    );
  });

  it('gives every seat of a partner event to students (4.3)', async () => {
    const partner = await createUser(db, { kind: 'partner' });
    const [first, second, third] = await Promise.all([
      createUser(db),
      createUser(db),
      createUser(db),
    ]);
    const { id: event } = await service.create(
      partner.id,
      input({ capacity: 2, partnerBadge: 'Стажировка' }),
      now,
    );
    await service.setJoined(first.id, event, true, now);
    await service.setJoined(second.id, event, true, now);
    expect(await errorCode(service.setJoined(third.id, event, true, now))).toBe('UNICORE_FULL');
    expect(await membersOf(event)).toHaveLength(2);
  });

  it('answers UNICORE_AUTH_REQUIRED for a deleted account', async () => {
    const host = await createUser(db);
    const event = await createEvent(host.id);
    expect(await errorCode(service.setJoined(randomUUID(), event, true, now))).toBe(
      'UNICORE_AUTH_REQUIRED',
    );
  });
});

describe('ActivitiesService.setSaved', () => {
  async function bookmarksOf(activityId: string) {
    return db.select({ userId: saved.userId }).from(saved).where(eq(saved.activityId, activityId));
  }

  it('bookmarks once and takes the bookmark off, however many times it is asked', async () => {
    const host = await createUser(db);
    const user = await createUser(db);
    const event = await createEvent(host.id);
    await service.setSaved(user.id, event, true);
    await service.setSaved(user.id, event, true);
    expect(await bookmarksOf(event)).toEqual([{ userId: user.id }]);

    await service.setSaved(user.id, event, false);
    await service.setSaved(user.id, event, false);
    expect(await bookmarksOf(event)).toEqual([]);
  });

  it("changes only the user's own bookmark", async () => {
    const host = await createUser(db);
    const user = await createUser(db);
    const other = await createUser(db);
    const event = await createEvent(host.id);
    await service.setSaved(other.id, event, true);
    await service.setSaved(user.id, event, true);
    await service.setSaved(user.id, event, false);
    expect(await bookmarksOf(event)).toEqual([{ userId: other.id }]);
  });

  it('lets the host, a partner and anyone on a started event bookmark it', async () => {
    const host = await createUser(db);
    const partner = await createUser(db, { kind: 'partner' });
    const student = await createUser(db);
    const started = await createEvent(host.id, { startsAt: new Date('2020-01-01T10:00:00Z') });
    for (const user of [host, partner, student]) await service.setSaved(user.id, started, true);
    expect((await bookmarksOf(started)).map((row) => row.userId).sort()).toEqual(
      [host.id, partner.id, student.id].sort(),
    );
  });

  it('answers UNICORE_NOT_FOUND for a missing event and for a removed user', async () => {
    const host = await createUser(db);
    const user = await createUser(db);
    const event = await createEvent(host.id);
    await db.insert(exclusions).values({ activityId: event, userId: user.id });
    for (const isSaved of [true, false]) {
      expect(await errorCode(service.setSaved(user.id, randomUUID(), isSaved))).toBe(
        'UNICORE_NOT_FOUND',
      );
      expect(await errorCode(service.setSaved(user.id, event, isSaved))).toBe('UNICORE_NOT_FOUND');
    }
    expect(await bookmarksOf(event)).toEqual([]);
  });

  it('answers UNICORE_AUTH_REQUIRED for a deleted account', async () => {
    const host = await createUser(db);
    const event = await createEvent(host.id);
    expect(await errorCode(service.setSaved(randomUUID(), event, true))).toBe(
      'UNICORE_AUTH_REQUIRED',
    );
  });
});
