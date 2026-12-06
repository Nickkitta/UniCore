import {
  createActivityResponseSchema,
  errorBodySchema,
  tokensSchema,
  uploadPhotoResponseSchema,
} from '@unicore/shared';
import { eq, inArray } from 'drizzle-orm';
import {
  activities,
  messages,
  participants,
  photos,
  profiles,
  refreshTokens,
  saved,
  users,
} from '../src/db/schema.js';
import { createTestApp, type TestApp } from './app.js';
import { authHeader, createUser, testPassword, type TestUser } from './users.js';

/** A small JPEG: the signature, then some bytes. */
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

describe('DELETE /v1/account', () => {
  let t: TestApp;
  /** Deletes the account. */
  let leaving: TestUser;
  /** Stays, with an event the leaving user joined, saved and wrote in. */
  let staying: TestUser;
  let ownEvent: string;
  let othersEvent: string;
  let attachedPhoto: string;
  let loosePhoto: string;
  let refreshToken: string;

  beforeAll(async () => {
    t = await createTestApp();
    leaving = await createUser(t.db);
    staying = await createUser(t.db);

    attachedPhoto = await upload(leaving);
    loosePhoto = await upload(leaving);
    ownEvent = await createEvent(leaving, [attachedPhoto]);
    othersEvent = await createEvent(staying);

    await call(leaving, 'put', `/v1/activities/${othersEvent}/membership`, { joined: true });
    await call(leaving, 'put', `/v1/activities/${othersEvent}/saved`, { saved: true });
    await call(leaving, 'post', `/v1/activities/${othersEvent}/messages`, { body: 'Я приду' });
    await call(staying, 'post', `/v1/activities/${othersEvent}/messages`, { body: 'Ждём' });
    await call(staying, 'put', `/v1/activities/${ownEvent}/membership`, { joined: true });
    await call(staying, 'post', `/v1/activities/${ownEvent}/messages`, { body: 'Иду' });

    const signedIn = await t
      .http()
      .post('/v1/auth/sign-in')
      .send({ email: leaving.email, password: testPassword, portal: 'student' })
      .expect(200);
    refreshToken = tokensSchema.parse(signedIn.body).refreshToken;
  });

  afterAll(async () => {
    await t.close();
  });

  async function call(user: TestUser, method: 'put' | 'post', path: string, body: object) {
    const response = await t
      .http()
      [method](path)
      .set(await authHeader(user))
      .send(body);
    expect(response.status, `${method} ${path}`).toBeLessThan(300);
    return response;
  }

  async function upload(user: TestUser) {
    const response = await t
      .http()
      .post('/v1/photos')
      .set(await authHeader(user))
      .attach('file', jpeg, { filename: 'photo.jpg', contentType: 'image/jpeg' })
      .expect(201);
    return uploadPhotoResponseSchema.parse(response.body).id;
  }

  async function createEvent(user: TestUser, photoIds: string[] = []) {
    const response = await call(user, 'post', '/v1/activities', {
      title: 'Вечер настолок',
      description: 'Играем в настольные игры и знакомимся',
      category: 'Общение',
      location: 'Корпус Г',
      startsAt: tomorrow(),
      capacity: 6,
      photoIds,
    });
    return createActivityResponseSchema.parse(response.body).id;
  }

  const deleteAccount = async (user: TestUser, password: string) =>
    t
      .http()
      .delete('/v1/account')
      .set(await authHeader(user))
      .send({ password });

  it('keeps everything on a wrong password: 403 UNICORE_WRONG_PASSWORD, not 401', async () => {
    const response = await deleteAccount(leaving, 'not the password');
    expect(response.status).toBe(403);
    expect(errorBodySchema.parse(response.body).error.code).toBe('UNICORE_WRONG_PASSWORD');
    expect(await t.db.select().from(users).where(eq(users.id, leaving.id))).toHaveLength(1);
  });

  it('refuses a request without a password: 422', async () => {
    await t
      .http()
      .delete('/v1/account')
      .set(await authHeader(leaving))
      .expect(422);
  });

  it('deletes the account and everything that is the person’s: 204', async () => {
    await deleteAccount(leaving, testPassword).then((response) =>
      expect(response.status).toBe(204),
    );

    expect(await t.db.select().from(users).where(eq(users.id, leaving.id))).toEqual([]);
    expect(await t.db.select().from(profiles).where(eq(profiles.id, leaving.id))).toEqual([]);
    expect(
      await t.db.select().from(refreshTokens).where(eq(refreshTokens.userId, leaving.id)),
    ).toEqual([]);
    // The hosted event with its participants and chat.
    expect(await t.db.select().from(activities).where(eq(activities.id, ownEvent))).toEqual([]);
    expect(
      await t.db.select().from(participants).where(eq(participants.activityId, ownEvent)),
    ).toEqual([]);
    expect(await t.db.select().from(messages).where(eq(messages.activityId, ownEvent))).toEqual([]);
    // The photos: rows and files.
    expect(
      await t.db
        .select()
        .from(photos)
        .where(inArray(photos.id, [attachedPhoto, loosePhoto])),
    ).toEqual([]);
    expect(t.files.keys()).not.toContain(attachedPhoto);
    expect(t.files.keys()).not.toContain(loosePhoto);
  });

  it('leaves the event of another person, without the participation, bookmark and message', async () => {
    expect(await t.db.select().from(activities).where(eq(activities.id, othersEvent))).toHaveLength(
      1,
    );
    expect(
      await t.db.select().from(participants).where(eq(participants.userId, leaving.id)),
    ).toEqual([]);
    expect(await t.db.select().from(saved).where(eq(saved.userId, leaving.id))).toEqual([]);
    const chat = await t.db
      .select({ body: messages.body })
      .from(messages)
      .where(eq(messages.activityId, othersEvent));
    expect(chat).toEqual([{ body: 'Ждём' }]);
  });

  it('ends the session: no refresh, no sign-in, no request with the old access token', async () => {
    const refresh = await t.http().post('/v1/auth/refresh').send({ refreshToken }).expect(401);
    expect(errorBodySchema.parse(refresh.body).error.code).toBe('UNICORE_AUTH_REQUIRED');
    await t
      .http()
      .post('/v1/auth/sign-in')
      .send({ email: leaving.email, password: testPassword, portal: 'student' })
      .expect(401);
    // The access token is still signed for a few minutes; the account behind it is gone.
    const snapshot = await t
      .http()
      .get('/v1/snapshot')
      .set(await authHeader(leaving));
    expect(snapshot.status).toBe(401);
    const again = await deleteAccount(leaving, testPassword);
    expect(again.status).toBe(401);
  });
});
