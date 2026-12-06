import type { EventRoomResponse } from '@unicore/shared';
import { activities } from '../src/db/schema.js';
import { createTestApp, type TestApp } from './app.js';
import { authHeader, createUser, type TestUser } from './users.js';

// Two scenarios of the SQL tests of the former backend (removed at stage 9) over HTTP, step by
// step: the server keeps the rules the SQL functions kept.
describe('cohosts and removals', () => {
  let t: TestApp;
  const users: TestUser[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    for (let i = 0; i < 3; i++) users.push(await createUser(t.db, { name: `Пользователь ${i}` }));
  });

  afterAll(async () => {
    await t.close();
  });

  /** An event of users[0] straight in the database, like `invite(capacity)` in the old test. */
  async function invite(capacity: number) {
    const [row] = await t.db
      .insert(activities)
      .values({
        hostId: users[0].id,
        title: 'Вечер настолок',
        description: 'Играем в настольные игры и знакомимся',
        category: 'Общение',
        location: 'Корпус Г, 2-12',
        startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        capacity,
      })
      .returning({ id: activities.id });
    return row.id;
  }

  /** A request of users[actor]. */
  async function call(
    actor: number,
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    body?: object,
  ) {
    const request = t
      .http()
      [method](`/v1${path}`)
      .set(await authHeader(users[actor]));
    return body ? request.send(body) : request;
  }

  /** `ok` for a success, otherwise the error code. */
  async function outcome(response: ReturnType<typeof call>) {
    const { status, body } = await response;
    return status < 300 ? 'ok' : (body as { error: { code: string } }).error.code;
  }

  const setJoined = (actor: number, event: string, joined: boolean) =>
    outcome(call(actor, 'put', `/activities/${event}/membership`, { joined }));
  const setSaved = (actor: number, event: string) =>
    outcome(call(actor, 'put', `/activities/${event}/saved`, { saved: true }));
  const post = (actor: number, event: string, text: string) =>
    outcome(call(actor, 'post', `/activities/${event}/messages`, { body: text }));
  const assign = (actor: number, event: string, target: number, enabled: boolean) =>
    outcome(
      call(actor, 'put', `/activities/${event}/members/${users[target].id}/cohost`, { enabled }),
    );
  const kick = (actor: number, event: string, target: number) =>
    outcome(call(actor, 'delete', `/activities/${event}/members/${users[target].id}`));

  /** The room as users[actor] sees it; throws the error code if denied. */
  async function room(actor: number, event: string): Promise<EventRoomResponse> {
    const response = await call(actor, 'get', `/activities/${event}/room`);
    if (response.status !== 200) {
      throw new Error((response.body as { error: { code: string } }).error.code);
    }
    return response.body as EventRoomResponse;
  }

  it('limits delegated moderation to one event and removes it on revocation or departure', async () => {
    const first = await invite(4);
    const second = await invite(4);
    for (const event of [first, second]) {
      for (const person of [1, 2]) expect(await setJoined(person, event, true)).toBe('ok');
    }
    const read = () => room(1, first);

    expect(await assign(1, first, 1, true)).toBe('UNICORE_ROOM_DENIED');
    expect(await assign(0, first, 1, true)).toBe('ok');
    expect((await read()).members).toHaveLength(2);
    expect(await assign(1, first, 2, true)).toBe('UNICORE_ROOM_DENIED');
    // A cohost of the first event is nobody special in the second.
    expect(await kick(1, second, 2)).toBe('UNICORE_ROOM_DENIED');
    expect(await kick(1, first, 0)).toBe('UNICORE_ROOM_DENIED');
    expect(await assign(0, first, 2, true)).toBe('ok');
    expect(await kick(1, first, 2)).toBe('UNICORE_ROOM_DENIED');
    expect(await assign(0, first, 2, false)).toBe('ok');
    expect(await assign(0, first, 1, false)).toBe('ok');
    expect((await read()).members).toEqual([]);
    expect(await kick(1, first, 2)).toBe('UNICORE_ROOM_DENIED');
    expect(await assign(0, first, 1, true)).toBe('ok');
    expect(await kick(1, first, 2)).toBe('ok');
    // Leaving and joining again doesn't bring the role back.
    expect(await setJoined(1, first, false)).toBe('ok');
    expect(await setJoined(1, first, true)).toBe('ok');
    expect((await read()).isCohost).toBe(false);
  });

  it('keeps the roster private and revokes event, chat, save and join access after removal', async () => {
    const id = await invite(3);
    expect(await setJoined(1, id, true)).toBe('ok');
    expect(await setSaved(1, id)).toBe('ok');
    expect(await post(1, id, 'Встречаемся у входа?')).toBe('ok');

    expect((await room(0, id)).members.map((member) => member.id)).toEqual([users[1].id]);
    expect((await room(1, id)).members).toEqual([]);
    expect((await room(1, id)).messages[0].body).toBe('Встречаемся у входа?');
    await expect(room(2, id)).rejects.toThrow('UNICORE_ROOM_DENIED');
    expect(await kick(2, id, 1)).toBe('UNICORE_ROOM_DENIED');

    expect(await kick(0, id, 1)).toBe('ok');
    expect((await room(0, id)).members).toEqual([]);
    await expect(room(1, id)).rejects.toThrow('UNICORE_ROOM_DENIED');
    expect(await post(1, id, 'После удаления')).toBe('UNICORE_ROOM_DENIED');
    expect(await setJoined(1, id, true)).toBe('UNICORE_NOT_FOUND');
    expect(await setSaved(1, id)).toBe('UNICORE_NOT_FOUND');
    const snapshot = await call(1, 'get', '/snapshot');
    expect(snapshot.status).toBe(200);
    expect(JSON.stringify(snapshot.body)).not.toContain(id);
    // Someone else still joins.
    expect(await setJoined(2, id, true)).toBe('ok');
  });

  it('answers 422 UNICORE_INVALID_INPUT to a user id that is not a UUID and to a bad body', async () => {
    const id = await invite(4);
    const target = users[1].id;
    const responses = [
      await call(0, 'put', `/activities/${id}/members/not-a-uuid/cohost`, { enabled: true }),
      await call(0, 'put', `/activities/${id}/members/${target}/cohost`, { enabled: 'yes' }),
      await call(0, 'put', `/activities/${id}/members/${target}/cohost`, {}),
      await call(0, 'delete', `/activities/${id}/members/not-a-uuid`),
    ];
    for (const response of responses) {
      expect(response.status).toBe(422);
      expect((response.body as { error: { code: string } }).error.code).toBe(
        'UNICORE_INVALID_INPUT',
      );
    }
  });
});
