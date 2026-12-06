import { randomUUID } from 'node:crypto';
import {
  createActivityResponseSchema,
  partnerCodeResponseSchema,
  snapshotSchema,
  tokensSchema,
  uploadPhotoResponseSchema,
  personalDataConsentVersion as consentVersion,
} from '@unicore/shared';
import { count, eq } from 'drizzle-orm';
import { hashPartnerCode } from '../src/admin/partner-codes.service.js';
import {
  organizations,
  participants,
  partnerCodes,
  photos,
  profiles,
  saved,
} from '../src/db/schema.js';
import { createTestApp, type TestApp } from './app.js';
import { authHeader, createUser, type TestUser } from './users.js';

// The scenarios of the SQL tests of the former backend (removed at stage 9) over HTTP, step by
// step and under the same names: the server keeps the rules the SQL functions, the row-level
// security and the grants kept. The other two scenarios are in moderation.e2e-spec.ts. Steps that wrote
// to a table directly have no counterpart: the API has no such route. The mapping is in
// docs/backend-migration.md, the note to stage 4.
describe('PostgreSQL migration and permissions', () => {
  let t: TestApp;

  beforeAll(async () => {
    // The list of groups comes with the migrations, as it did in the former backend (6.3).
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  /** A user from the database (`createUser`) or a session from sign-up. */
  type Actor = TestUser | { accessToken: string };

  async function headers(actor: Actor) {
    return 'accessToken' in actor
      ? { Authorization: `Bearer ${actor.accessToken}` }
      : authHeader(actor);
  }

  /** A request of the actor. */
  async function call(
    actor: Actor,
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    body?: object,
  ) {
    const request = t
      .http()
      [method](`/v1${path}`)
      .set(await headers(actor));
    return body ? request.send(body) : request;
  }

  /** `ok` for a success, otherwise the error code. */
  async function outcome(response: ReturnType<typeof call>) {
    const { status, body } = await response;
    return status < 300 ? 'ok' : (body as { error: { code: string } }).error.code;
  }

  /** New students, one per name. */
  async function people(...names: string[]) {
    const created: TestUser[] = [];
    for (const name of names) created.push(await createUser(t.db, { name }));
    return created;
  }

  const inADay = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  /** POST /v1/activities: the event of `invite()` in the old test, with the given changes. */
  const publish = (actor: Actor, changes: object = {}) =>
    call(actor, 'post', '/activities', {
      title: 'Встреча студентов',
      description: 'Обсудим планы и познакомимся друг с другом',
      category: 'Общение',
      startsAt: inADay(),
      location: 'Главный корпус',
      capacity: 2,
      ...changes,
    });

  /** Publishes and returns the id of the new event. */
  async function invite(actor: Actor, changes: object = {}) {
    const response = await publish(actor, changes);
    expect(response.status).toBe(201);
    return createActivityResponseSchema.parse(response.body).id;
  }

  async function snapshotOf(actor: Actor) {
    const response = await call(actor, 'get', '/snapshot');
    expect(response.status).toBe(200);
    return snapshotSchema.parse(response.body);
  }

  const setJoined = (actor: Actor, event: string, joined: boolean) =>
    outcome(call(actor, 'put', `/activities/${event}/membership`, { joined }));
  const setSaved = (actor: Actor, event: string) =>
    outcome(call(actor, 'put', `/activities/${event}/saved`, { saved: true }));
  const patchProfile = (actor: Actor, patch: object) =>
    outcome(call(actor, 'patch', '/profile', patch));

  async function profileRow(userId: string) {
    const [row] = await t.db.select().from(profiles).where(eq(profiles.id, userId));
    return row;
  }

  it('restricts invites to admins, consumes them on signup and limits partner participation', async () => {
    const [student, second, third] = await people('Студент 0', 'Студент 1', 'Студент 2');
    const admin = await createUser(t.db, { admin: true });

    // A student issues no code and can't make themselves an administrator or a partner: the
    // profile drops these fields.
    expect(await outcome(call(student, 'post', '/admin/partner-codes'))).toBe('UNICORE_FORBIDDEN');
    expect(await patchProfile(student, { accountKind: 'partner', isAdmin: true })).toBe('ok');
    expect((await snapshotOf(student)).profile).toMatchObject({
      accountKind: 'student',
      isAdmin: false,
    });

    async function issue() {
      const response = await call(admin, 'post', '/admin/partner-codes');
      expect(response.status).toBe(201);
      return partnerCodeResponseSchema.parse(response.body).code;
    }
    const signUp = (email: string, code: string, company: string) =>
      outcome(
        t
          .http()
          .post('/v1/auth/sign-up')
          .send({
            consentVersion,
            email,
            password: 'correct horse',
            name: 'Лена',
            partner: { company, code },
          }),
      );

    const code = await issue();
    expect(await signUp('lena@example.test', 'wrong', 'Студия')).toBe('UNICORE_INVALID_CODE');
    expect(await signUp('lena@example.test', code, '')).toBe('UNICORE_INVALID_INPUT');
    const signedUp = await t
      .http()
      .post('/v1/auth/sign-up')
      .send({
        consentVersion,
        email: 'lena@example.test',
        password: 'correct horse',
        name: 'Лена',
        partner: { company: 'Студия', code },
      });
    expect(signedUp.status).toBe(201);
    const partner = { accessToken: tokensSchema.parse(signedUp.body).accessToken };
    expect(await signUp('club@example.test', code, 'Клуб')).toBe('UNICORE_INVALID_CODE');

    const expired = await issue();
    await t.db
      .update(partnerCodes)
      .set({ expiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000) })
      .where(eq(partnerCodes.codeHash, hashPartnerCode(expired)));
    expect(await signUp('club@example.test', expired, 'Клуб')).toBe('UNICORE_INVALID_CODE');

    const studentEvent = await invite(student);
    expect(await setJoined(partner, studentEvent, true)).toBe('UNICORE_PARTNER_JOIN');

    const partnerEvent = {
      title: 'Открытая студия',
      description: 'Встреча с дизайнерами компании',
      category: 'Карьера',
      location: 'Студия',
      capacity: 2,
      partnerBadge: 'Экскурсия',
    };
    expect(await outcome(publish(second, partnerEvent))).toBe('UNICORE_FORBIDDEN');
    const post = await invite(partner, partnerEvent);
    const snapshot = await snapshotOf(partner);
    expect(snapshot.profile).toMatchObject({
      accountKind: 'partner',
      company: 'Студия',
      group: '',
      isAdmin: false,
    });
    expect(snapshot.activities.find((item) => item.id === post)).toMatchObject({
      partnerBadge: 'Экскурсия',
      attendees: 0,
      organizationName: 'Студия',
    });
    // The partner takes no seat: two students fit into two seats.
    for (const person of [student, second]) expect(await setJoined(person, post, true)).toBe('ok');
    expect(await setJoined(third, post, true)).toBe('UNICORE_FULL');
  });

  it('validates the institute/group pair and the controlled tags on publication', async () => {
    const [host, reader] = await people('Организатор', 'Читатель');
    expect(await patchProfile(host, { faculty: 'ИМИТ', group: 'ПИ-231' })).toBe('ok');
    expect(await patchProfile(host, { faculty: 'ИЕН' })).toBe('UNICORE_INVALID_GROUP');

    const movieNight = {
      title: 'Вечер кино',
      description: 'Смотрим и обсуждаем фильмы',
      location: 'Актовый зал',
      capacity: 6,
    };
    const id = await invite(host, { ...movieNight, tags: ['Кино', 'Знакомства'] });
    expect((await snapshotOf(reader)).activities.find((item) => item.id === id)?.tags).toEqual([
      'Кино',
      'Знакомства',
    ]);
    expect(await outcome(publish(host, { ...movieNight, tags: ['произвольный тег'] }))).toBe(
      'UNICORE_INVALID_TAGS',
    );
  });

  it('allows only organization owners to publish on its behalf and protects seed markers', async () => {
    const [owner, stranger] = await people('Владелец', 'Посторонний');
    const [organization] = await t.db
      .insert(organizations)
      .values({ ownerId: owner.id, name: 'Студенческий клуб', seedKey: 'test:org' })
      .returning({ id: organizations.id });
    // A stranger creating a community has no counterpart: no route creates one (the seeder
    // will, stage 6). The seed marker of a profile can't be claimed: the profile drops it.
    expect(await patchProfile(owner, { seedKey: 'claim' })).toBe('ok');
    expect((await profileRow(owner.id)).seedKey).toBeNull();

    const meeting = {
      title: 'Встреча сообщества',
      description: 'Обсудим планы студенческого клуба',
      capacity: 8,
      organizationId: organization.id,
    };
    expect(await outcome(publish(stranger, meeting))).toBe('UNICORE_ORGANIZATION_FORBIDDEN');
    const id = await invite(owner, meeting);

    const seen = await snapshotOf(stranger);
    expect(seen.activities.find((item) => item.id === id)?.organizationName).toBe(
      'Студенческий клуб',
    );
    expect(seen.organizations).toEqual([]);
    expect((await snapshotOf(owner)).organizations).toEqual([
      expect.objectContaining({ id: organization.id }),
    ]);
  });

  it('stores price, optional coordinates, photos and account theme with ownership checks', async () => {
    const [author, other] = await people('Автор', 'Другой');
    const paid = {
      title: 'Платная встреча',
      description: 'Обсудим планы и познакомимся',
      capacity: 5,
      priceRub: 500,
      coordinates: { latitude: 48.7, longitude: 44.5 },
    };
    // The author uploads a photo; someone else can't put it on their event. Once attached, others
    // read it by the signed links of the snapshot (below), and nobody deletes it: no route does.
    const upload = await t
      .http()
      .post('/v1/photos')
      .set(await authHeader(author))
      .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), {
        filename: 'event-photo.jpg',
        contentType: 'image/jpeg',
      });
    expect(upload.status).toBe(201);
    const photo = uploadPhotoResponseSchema.parse(upload.body).id;
    expect(await outcome(publish(other, { ...paid, photoIds: [photo] }))).toBe(
      'UNICORE_INVALID_PHOTOS',
    );
    // The CHECK constraints of the former backend are the limits of the request schema here.
    expect(await outcome(publish(author, { ...paid, priceRub: -1, coordinates: null }))).toBe(
      'UNICORE_INVALID_INPUT',
    );
    expect(
      await outcome(publish(author, { ...paid, coordinates: { latitude: 91, longitude: 44.5 } })),
    ).toBe('UNICORE_INVALID_INPUT');
    expect(await outcome(publish(author, { ...paid, coordinates: { latitude: 48.7 } }))).toBe(
      'UNICORE_INVALID_INPUT',
    );
    expect(
      await outcome(
        publish(author, { ...paid, coordinates: null, photoIds: Array(6).fill(photo) }),
      ),
    ).toBe('UNICORE_INVALID_PHOTOS');
    const id = await invite(author, { ...paid, photoIds: [photo] });
    const [attached] = await t.db.select().from(photos).where(eq(photos.id, photo));
    expect(attached).toMatchObject({ activityId: id, position: 0 });
    // Deleting the attached photo deleted nothing; here there is no such route at all (5.6).
    expect(await outcome(call(author, 'delete', `/photos/${photo}`))).toBe('UNICORE_NOT_FOUND');
    const [kept] = await t.db.select().from(photos).where(eq(photos.id, photo));
    expect(kept).toMatchObject({ activityId: id, position: 0 });
    expect(await t.files.get(photo)).toBeDefined();

    expect(await patchProfile(author, { theme: 'light' })).toBe('ok');
    // Another user's theme goes to their own profile only: PATCH /v1/profile has no target.
    expect(await patchProfile(other, { theme: 'forest' })).toBe('ok');
    const snapshot = await snapshotOf(author);
    expect(snapshot.profile.theme).toBe('light');
    const event = snapshot.activities.find((item) => item.id === id);
    expect(event).toMatchObject({
      priceRub: 500,
      coordinates: { latitude: 48.7, longitude: 44.5 },
    });
    // The photo, once attached, can be read by others: by the signed link of their snapshot.
    expect(event?.photoUrls).toHaveLength(1);
    const seen = await snapshotOf(other);
    expect(seen.profile.theme).toBe('forest');
    const link = new URL(seen.activities.find((item) => item.id === id)?.photoUrls?.[0] ?? '');
    expect(link.pathname).toBe(`/v1/files/${photo}`);
    expect((await t.http().get(`${link.pathname}${link.search}`)).status).toBe(200);
  });

  it('denies anonymous reads and RPC calls', async () => {
    // test/auth-guard.e2e-spec.ts checks every route; here the two the old test called.
    const responses = [
      await t.http().get('/v1/snapshot'),
      await t.http().put(`/v1/activities/${randomUUID()}/membership`).send({ joined: true }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(401);
      expect((response.body as { error: { code: string } }).error.code).toBe(
        'UNICORE_AUTH_REQUIRED',
      );
    }
  });

  it('prevents reading or changing another profile and changing profile ownership', async () => {
    const owner = await createUser(t.db, { name: 'Владелец', profile: { bio: 'Тайна владельца' } });
    const intruder = await createUser(t.db, { name: 'Гость' });
    await invite(owner);

    // No route reads someone else's profile; the snapshot has the user's own one, and the
    // feed names the host without their email or bio.
    const seen = await snapshotOf(intruder);
    expect(seen.profile.id).toBe(intruder.id);
    expect(JSON.stringify(seen)).not.toContain(owner.email);
    expect(JSON.stringify(seen)).not.toContain('Тайна владельца');

    // The id in the body is dropped: the change goes to the author, the owner keeps their name.
    expect(await patchProfile(intruder, { id: owner.id, name: 'Чужое имя' })).toBe('ok');
    expect((await profileRow(owner.id)).name).toBe('Владелец');
    expect((await profileRow(intruder.id)).name).toBe('Чужое имя');

    expect(await patchProfile(intruder, { bio: 'Мой профиль' })).toBe('ok');
    expect((await snapshotOf(intruder)).profile.bio).toBe('Мой профиль');
  });

  it('enforces capacity, idempotent joins, cancellation and host ownership', async () => {
    const [host, first, second] = await people('Организатор', 'Первый', 'Второй');
    const id = await invite(host);
    const members = async () => {
      const [row] = await t.db
        .select({ value: count() })
        .from(participants)
        .where(eq(participants.activityId, id));
      return row.value;
    };

    expect(await setJoined(first, id, true)).toBe('ok');
    expect(await setJoined(first, id, true)).toBe('ok');
    expect(await setJoined(second, id, true)).toBe('UNICORE_FULL');
    expect(await setJoined(host, id, false)).toBe('UNICORE_HOST');
    expect(await members()).toBe(1);
    expect(await setJoined(first, id, false)).toBe('ok');
    expect(await setJoined(first, id, false)).toBe('ok');
    expect(await setJoined(second, id, true)).toBe('ok');
    expect(await members()).toBe(1);
    // A direct insert into the participants has no counterpart: membership is the only route.
  });

  it('returns accurate counts without leaking other users private details', async () => {
    const [host, member, stranger] = await people('Организатор', 'Участник', 'Посторонний');
    const id = await invite(host, { capacity: 4 });
    expect(await setJoined(member, id, true)).toBe('ok');

    const seen = await snapshotOf(member);
    // The host's seat; the member doesn't count themselves.
    expect(seen.activities.find((item) => item.id === id)?.attendees).toBe(1);
    expect(seen.joinedIds).toContain(id);
    expect(seen.profile.id).toBe(member.id);
    expect(JSON.stringify(seen)).not.toContain(host.email);
    // The roster lives in the room, closed to strangers.
    expect(await outcome(call(stranger, 'get', `/activities/${id}/room`))).toBe(
      'UNICORE_ROOM_DENIED',
    );
  });

  it('keeps saved items private and rejects invalid or past invitations', async () => {
    const [host, saver, other] = await people('Организатор', 'С закладкой', 'Другой');
    const id = await invite(host);
    expect(await setSaved(saver, id)).toBe('ok');
    expect(await setSaved(saver, id)).toBe('ok');
    const rows = await t.db
      .select({ userId: saved.userId })
      .from(saved)
      .where(eq(saved.activityId, id));
    expect(rows).toEqual([{ userId: saver.id }]);
    expect((await snapshotOf(saver)).savedIds).toContain(id);
    expect((await snapshotOf(other)).savedIds).not.toContain(id);

    expect(await outcome(publish(host, { capacity: 101 }))).toBe('UNICORE_INVALID_INPUT');
    expect(
      await outcome(
        publish(host, {
          title: 'Старая встреча',
          description: 'Достаточно длинное описание',
          category: 'Спорт',
          startsAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
          location: 'Корпус',
          capacity: 4,
        }),
      ),
    ).toBe('UNICORE_PAST');
    expect(
      await outcome(call(saver, 'put', `/activities/${id}/membership`, { joined: null })),
    ).toBe('UNICORE_INVALID_INPUT');
  });
});
