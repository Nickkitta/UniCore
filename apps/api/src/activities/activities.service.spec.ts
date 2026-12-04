import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type { CreateActivityRequest } from '@unicore/shared';
import { count, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { activities, organizations } from '../db/schema.js';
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

describe('ActivitiesService.create', () => {
  it('rejects photos with UNICORE_INVALID_PHOTOS until they can be uploaded (5.3)', async () => {
    const user = await createUser(db);
    expect(await errorCode(service.create(user.id, input({ photoIds: [randomUUID()] }), now))).toBe(
      'UNICORE_INVALID_PHOTOS',
    );
  });

  it('answers UNICORE_AUTH_REQUIRED for a deleted account', async () => {
    expect(await errorCode(service.create(randomUUID(), input(), now))).toBe(
      'UNICORE_AUTH_REQUIRED',
    );
  });
});
