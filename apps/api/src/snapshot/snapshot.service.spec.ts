import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { ConfigService } from '@nestjs/config';
import { snapshotSchema, starterGroups } from '@unicore/shared';
import { asc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser, type TestUser } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import {
  activities,
  exclusions,
  groups,
  organizations,
  participants,
  photos,
  saved,
} from '../db/schema.js';
import { PhotoLinks } from '../photos/photo-links.js';
import { attendees, hostInfo, SnapshotService } from './snapshot.service.js';

let client: PGlite;
let db: Db;
let service: SnapshotService;
const links = new PhotoLinks(
  new ConfigService({
    FILES_SECRET: 'snapshot-test-files-secret-of-32-characters',
    PUBLIC_BASE_URL: 'https://unicore.example',
  }),
);
/** The moment of the snapshots that check links: 15 seconds into an hour. */
const now = new Date('2026-12-05T14:00:15Z');
/** The photos of `events.club` in their order, and one of the hidden event. */
let clubPhotos: string[];
let hiddenPhoto: string;

// One set of data for the whole file: the snapshot shows every event in the database, so
// the tests below add no events of their own.
let host: TestUser;
let partner: TestUser;
let viewer: TestUser;
let stranger: TestUser;
let hostClub: string;
let viewerClubs: { a: string; b: string };
const events = {} as Record<'own' | 'club' | 'badge' | 'noBadge' | 'hidden', string>;

const event = {
  description: 'Играем в настольные игры и знакомимся',
  category: 'Общение',
  location: 'Корпус Г, 2-12',
  startsAt: new Date('2026-12-05T15:30:00Z'),
  capacity: 8,
};

beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
  service = new SnapshotService(db, links);

  host = await createUser(db, {
    name: 'Аня',
    profile: {
      faculty: 'ИМИТ',
      course: '4',
      groupName: 'ПИ-231',
      bio: 'Секретное описание организатора',
      interests: ['Творчество'],
    },
  });
  partner = await createUser(db, {
    kind: 'partner',
    name: 'Лена',
    profile: { company: 'Студия', companyAbout: 'Делаем игры', bio: 'Секрет партнёра' },
  });
  viewer = await createUser(db, {
    name: 'Зритель',
    profile: {
      faculty: 'ИЕН',
      course: '2',
      groupName: 'БИО-231',
      bio: 'Моё описание',
      interests: ['Учёба', 'Спорт'],
      theme: 'light',
    },
  });
  stranger = await createUser(db, {
    name: 'Посторонний',
    profile: { bio: 'Описание постороннего', interests: ['Карьера'] },
  });

  [{ id: hostClub }] = await db
    .insert(organizations)
    .values({ ownerId: host.id, name: 'Клуб настольных игр', description: 'Чужой клуб' })
    .returning({ id: organizations.id });
  const [b, a] = await db
    .insert(organizations)
    .values([
      { ownerId: viewer.id, name: 'Б-клуб', description: 'Второй' },
      { ownerId: viewer.id, name: 'А-клуб', description: 'Первый' },
    ])
    .returning({ id: organizations.id });
  viewerClubs = { a: a.id, b: b.id };

  const insert = async (values: Partial<typeof activities.$inferInsert>) => {
    const [row] = await db
      .insert(activities)
      .values({ ...event, hostId: host.id, title: 'Событие', ...values })
      .returning({ id: activities.id });
    return row.id;
  };
  // Oldest first; the feed shows them newest first.
  events.own = await insert({
    hostId: viewer.id,
    title: 'Моё событие',
    createdAt: new Date('2026-12-01T10:00:00Z'),
  });
  events.club = await insert({
    title: 'Вечер настолок',
    organizationId: hostClub,
    priceRub: 200,
    latitude: 48.66,
    longitude: 44.43,
    tags: ['Настолки', 'Знакомства'],
    featured: true,
    createdAt: new Date('2026-12-02T10:00:00Z'),
  });
  events.badge = await insert({
    hostId: partner.id,
    title: 'Экскурсия в студию',
    capacity: 2,
    partnerBadge: 'Экскурсия',
    createdAt: new Date('2026-12-03T10:00:00Z'),
  });
  events.noBadge = await insert({
    hostId: partner.id,
    title: 'Встреча без бейджа',
    createdAt: new Date('2026-12-04T10:00:00Z'),
  });
  events.hidden = await insert({
    title: 'Событие без зрителя',
    createdAt: new Date('2026-12-05T10:00:00Z'),
  });

  await db.insert(participants).values([
    { activityId: events.club, userId: viewer.id },
    { activityId: events.club, userId: stranger.id, isCohost: true },
    { activityId: events.badge, userId: stranger.id },
    { activityId: events.hidden, userId: stranger.id },
  ]);
  await db.insert(saved).values([
    { activityId: events.badge, userId: viewer.id },
    { activityId: events.badge, userId: stranger.id },
    { activityId: events.hidden, userId: stranger.id },
  ]);
  await db.insert(exclusions).values({ activityId: events.hidden, userId: viewer.id });

  // Inserted out of order: the snapshot sorts them by position. One photo isn't attached.
  const photo = async (values: Partial<typeof photos.$inferInsert> = {}) => {
    const [row] = await db
      .insert(photos)
      .values({ ownerId: host.id, sizeBytes: 100, ...values })
      .returning({ id: photos.id });
    return row.id;
  };
  const second = await photo({ activityId: events.club, position: 1 });
  const first = await photo({ activityId: events.club, position: 0 });
  clubPhotos = [first, second];
  hiddenPhoto = await photo({ activityId: events.hidden, position: 0 });
  await photo();
});

afterAll(async () => {
  await client.close();
});

describe('SnapshotService.load', () => {
  it("builds the viewer's snapshot", async () => {
    const common = {
      kind: 'event',
      description: event.description,
      category: event.category,
      startsAt: '2026-12-05T15:30:00.000Z',
      location: event.location,
      photoUrls: [],
    };
    // The list of groups the migrations fill in (6.3), sorted by institute, then group.
    const list = await db
      .select({ faculty: groups.faculty, group: groups.groupName })
      .from(groups)
      .orderBy(asc(groups.faculty), asc(groups.groupName));
    expect(list).toHaveLength(starterGroups.length);
    expect(list).toEqual(
      expect.arrayContaining([
        { faculty: 'ИЕН', group: 'БИО-231' },
        { faculty: 'ИМИТ', group: 'ПИ-231' },
      ]),
    );
    expect(await service.load(viewer.id, now)).toEqual({
      version: 1,
      session: true,
      profile: {
        id: viewer.id,
        accountKind: 'student',
        name: 'Зритель',
        email: viewer.email,
        faculty: 'ИЕН',
        course: '2',
        group: 'БИО-231',
        bio: 'Моё описание',
        interests: ['Учёба', 'Спорт'],
        theme: 'light',
        company: '',
        companyAbout: '',
        isAdmin: false,
      },
      groups: list,
      organizations: [
        { id: viewerClubs.a, name: 'А-клуб', description: 'Первый' },
        { id: viewerClubs.b, name: 'Б-клуб', description: 'Второй' },
      ],
      activities: [
        {
          ...common,
          id: events.noBadge,
          title: 'Встреча без бейджа',
          capacity: 8,
          priceRub: 0,
          coordinates: null,
          tags: [],
          featured: false,
          host: 'Лена',
          hostId: partner.id,
          hostInfo: '',
          // A partner host takes no seat.
          attendees: 0,
          organizationId: null,
          organizationName: 'Студия',
          partnerBadge: 'Партнёрская встреча',
          companyAbout: 'Делаем игры',
        },
        {
          ...common,
          id: events.badge,
          title: 'Экскурсия в студию',
          capacity: 2,
          priceRub: 0,
          coordinates: null,
          tags: [],
          featured: false,
          host: 'Лена',
          hostId: partner.id,
          hostInfo: '',
          attendees: 1,
          organizationId: null,
          organizationName: 'Студия',
          partnerBadge: 'Экскурсия',
          companyAbout: 'Делаем игры',
        },
        {
          ...common,
          id: events.club,
          title: 'Вечер настолок',
          capacity: 8,
          priceRub: 200,
          coordinates: { latitude: 48.66, longitude: 44.43 },
          tags: ['Настолки', 'Знакомства'],
          featured: true,
          host: 'Аня',
          hostId: host.id,
          hostInfo: 'ИМИТ · 4 курс',
          // The host and the stranger; the viewer's own seat is added by the app.
          attendees: 2,
          organizationId: hostClub,
          organizationName: 'Клуб настольных игр',
          partnerBadge: null,
          companyAbout: null,
          photoUrls: clubPhotos.map((id) => links.url(id, now)),
        },
        {
          ...common,
          id: events.own,
          title: 'Моё событие',
          capacity: 8,
          priceRub: 0,
          coordinates: null,
          tags: [],
          featured: false,
          host: 'Зритель',
          hostId: viewer.id,
          hostInfo: 'ИЕН · 2 курс',
          attendees: 1,
          organizationId: null,
          organizationName: null,
          partnerBadge: null,
          companyAbout: null,
        },
      ],
      joinedIds: [events.club],
      savedIds: [events.badge],
    });
  });

  it('fits the API contract', async () => {
    for (const user of [viewer, partner, stranger, host]) {
      const loaded = await service.load(user.id);
      expect(snapshotSchema.parse(loaded)).toEqual(loaded);
    }
  });

  it('sends nothing private of other people: emails, bios, interests, joins, bookmarks', async () => {
    const text = JSON.stringify(await service.load(viewer.id));
    for (const secret of [
      host.email,
      partner.email,
      stranger.email,
      'Секретное описание организатора',
      'Секрет партнёра',
      'Описание постороннего',
      'Творчество',
      'Карьера',
      'Чужой клуб',
      events.hidden,
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("lists only the user's own joins and bookmarks", async () => {
    const own = await service.load(stranger.id);
    expect(own.joinedIds).toEqual([events.club, events.badge, events.hidden].sort());
    expect(own.savedIds).toEqual([events.badge, events.hidden].sort());
    // The stranger sees the event the viewer was removed from, and the viewer as a member.
    expect(own.activities.map((activity) => activity.id)).toContain(events.hidden);
    expect(own.activities.find((activity) => activity.id === events.club)?.attendees).toBe(2);
    expect(own.organizations).toEqual([]);
  });

  it("shows a partner the partner's own profile", async () => {
    const own = await service.load(partner.id);
    expect(own.profile).toMatchObject({
      accountKind: 'partner',
      company: 'Студия',
      companyAbout: 'Делаем игры',
      faculty: '',
      course: '',
      group: '',
    });
  });

  it('marks an administrator', async () => {
    const admin = await createUser(db, { admin: true });
    expect((await service.load(admin.id)).profile.isAdmin).toBe(true);
  });

  it('answers UNICORE_AUTH_REQUIRED for a deleted account', async () => {
    const error = await service.load(randomUUID()).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe('UNICORE_AUTH_REQUIRED');
  });
});

describe('photo links in the snapshot', () => {
  const photoUrlsOf = async (at: Date) => {
    const snapshot = await service.load(viewer.id, at);
    return snapshot.activities.find((activity) => activity.id === events.club)?.photoUrls;
  };

  it('signs every photo of an event, in their order', async () => {
    const urls = (await photoUrlsOf(now)) ?? [];
    expect(urls).toHaveLength(2);
    urls.forEach((value, index) => {
      const url = new URL(value);
      expect(url.origin + url.pathname).toBe(
        `https://unicore.example/v1/files/${clubPhotos[index]}`,
      );
      const exp = Number(url.searchParams.get('exp'));
      expect(links.verify(clubPhotos[index], exp, url.searchParams.get('sig') ?? '', now)).toBe(
        true,
      );
    });
  });

  it('gives every user the same links: they sign the photo, not the viewer', async () => {
    const seen = await service.load(stranger.id, now);
    expect(seen.activities.find((activity) => activity.id === events.club)?.photoUrls).toEqual(
      await photoUrlsOf(now),
    );
  });

  it('gives the same links for snapshots 15 seconds apart, and new ones the next hour', async () => {
    const first = await photoUrlsOf(now);
    expect(await photoUrlsOf(new Date(now.getTime() + 15_000))).toEqual(first);
    expect(await photoUrlsOf(new Date('2026-12-05T14:59:59Z'))).toEqual(first);
    expect(await photoUrlsOf(new Date('2026-12-05T15:00:00Z'))).not.toEqual(first);
  });

  it('shows no photo of a hidden event and none that is not attached', async () => {
    const text = JSON.stringify(await service.load(viewer.id, now));
    expect(text).not.toContain(hiddenPhoto);
    const urls = (await service.load(viewer.id, now)).activities.flatMap((a) => a.photoUrls ?? []);
    expect(urls).toHaveLength(2);
  });
});

describe('hostInfo', () => {
  it.each([
    ['ИМИТ', '4', 'ИМИТ · 4 курс'],
    ['ИМИТ', '', 'ИМИТ'],
    ['', '4', '4 курс'],
    ['', '', ''],
  ])('makes %j and %j into %j', (faculty, course, expected) => {
    expect(hostInfo(faculty, course)).toBe(expected);
  });
});

describe('attendees', () => {
  it('counts a student host and not a partner host', () => {
    expect(attendees('student', 3)).toBe(4);
    expect(attendees('partner', 3)).toBe(3);
  });
});
