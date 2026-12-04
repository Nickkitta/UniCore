import { eventRoomSchema } from '@unicore/shared';
import { eq } from 'drizzle-orm';
import { activities, messages, participants } from '../src/db/schema.js';
import { createTestApp, type TestApp } from './app.js';
import { authHeader, createUser, type TestUser } from './users.js';

describe('event rooms', () => {
  let t: TestApp;
  let host: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let event: string;

  beforeAll(async () => {
    t = await createTestApp();
    host = await createUser(t.db, { name: 'Организатор' });
    member = await createUser(t.db, { name: 'Участник' });
    outsider = await createUser(t.db);
    const [row] = await t.db
      .insert(activities)
      .values({
        hostId: host.id,
        title: 'Вечер настолок',
        description: 'Играем в настольные игры и знакомимся',
        category: 'Общение',
        location: 'Корпус Г, 2-12',
        startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        capacity: 8,
      })
      .returning({ id: activities.id });
    event = row.id;
    await t.db.insert(participants).values({ activityId: event, userId: member.id });
  });

  afterAll(async () => {
    await t.close();
  });

  const getRoom = async (user: TestUser, id = event) =>
    t
      .http()
      .get(`/v1/activities/${id}/room`)
      .set(await authHeader(user));
  const post = async (user: TestUser, body: object, id = event) =>
    t
      .http()
      .post(`/v1/activities/${id}/messages`)
      .set(await authHeader(user))
      .send(body);
  const bodies = async () =>
    (
      await t.db
        .select({ body: messages.body })
        .from(messages)
        .where(eq(messages.activityId, event))
    ).map((row) => row.body);

  it('answers 204 to a message and shows it in the room, trimmed', async () => {
    const response = await post(member, { body: '  Привет всем!  ' });
    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    expect(await bodies()).toEqual(['Привет всем!']);

    const room = await getRoom(host);
    expect(room.status).toBe(200);
    const parsed = eventRoomSchema.parse(room.body);
    expect(parsed).toEqual(room.body);
    expect(parsed.messages).toEqual([
      {
        id: expect.any(String),
        name: 'Участник',
        body: 'Привет всем!',
        sentAt: expect.any(String),
      },
    ]);
    expect(parsed.members).toEqual([{ id: member.id, name: 'Участник', isCohost: false }]);
  });

  it.each([
    ['an id that is not a UUID', { body: 'Привет' }, 'not-a-uuid'],
    ['an empty message', { body: '   ' }, undefined],
    ['a message of 1001 characters', { body: 'я'.repeat(1001) }, undefined],
    ['a missing body', {}, undefined],
  ])('answers 422 UNICORE_INVALID_INPUT for %s', async (_label, body, id) => {
    const before = await bodies();
    const response = await post(member, body, id);
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('UNICORE_INVALID_INPUT');
    expect(await bodies()).toEqual(before);
  });

  it('answers 422 to a room id that is not a UUID', async () => {
    const response = await getRoom(member, 'not-a-uuid');
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('UNICORE_INVALID_INPUT');
  });

  it('answers 403 UNICORE_ROOM_DENIED to an outsider on both routes', async () => {
    const before = await bodies();
    for (const response of [await getRoom(outsider), await post(outsider, { body: 'Можно?' })]) {
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('UNICORE_ROOM_DENIED');
    }
    expect(await bodies()).toEqual(before);
  });
});
