import { snapshotSchema } from '@unicore/shared';
import { AdminsService } from '../src/admin/admins.service.js';
import { createTestApp, type TestApp } from './app.js';
import { authHeader, createUser, type TestUser } from './users.js';

describe('GET /v1/snapshot', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  async function snapshotOf(user: TestUser) {
    const response = await t
      .http()
      .get('/v1/snapshot')
      .set(await authHeader(user));
    expect(response.status).toBe(200);
    return snapshotSchema.parse(response.body);
  }

  it('answers 200 with the snapshot of the user of the token', async () => {
    const user = await createUser(t.db, { name: 'Аня' });
    const snapshot = await snapshotOf(user);
    expect(snapshot).toMatchObject({
      version: 1,
      session: true,
      profile: { id: user.id, name: 'Аня', email: user.email, isAdmin: false },
      joinedIds: [],
      savedIds: [],
    });
  });

  it('answers 401 without a token', async () => {
    const response = await t.http().get('/v1/snapshot');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNICORE_AUTH_REQUIRED');
  });

  it('follows admin:grant and admin:revoke without a new token', async () => {
    const user = await createUser(t.db);
    // The service behind the admin:grant and admin:revoke commands.
    const admins = t.app.get(AdminsService);
    await admins.grant(user.email);
    expect((await snapshotOf(user)).profile.isAdmin).toBe(true);
    await admins.revoke(user.email);
    expect((await snapshotOf(user)).profile.isAdmin).toBe(false);
  });

  it('shows what the other routes changed', async () => {
    const host = await createUser(t.db);
    const student = await createUser(t.db);
    const send = async (user: TestUser, method: 'post' | 'put', path: string, body: object) =>
      t
        .http()
        [method](`/v1${path}`)
        .set(await authHeader(user))
        .send(body);

    const created = await send(host, 'post', '/activities', {
      title: 'Вечер настолок',
      description: 'Играем в настольные игры и знакомимся',
      location: 'Корпус Г, 2-12',
      category: 'Общение',
      startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      capacity: 8,
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect(
      (await send(student, 'put', `/activities/${id}/membership`, { joined: true })).status,
    ).toBe(204);
    expect((await send(student, 'put', `/activities/${id}/saved`, { saved: true })).status).toBe(
      204,
    );

    const own = await snapshotOf(student);
    expect(own.joinedIds).toEqual([id]);
    expect(own.savedIds).toEqual([id]);
    // The host's seat; the student's own is added by the app.
    expect(own.activities.find((activity) => activity.id === id)?.attendees).toBe(1);

    const hosts = await snapshotOf(host);
    expect(hosts.joinedIds).toEqual([]);
    expect(hosts.savedIds).toEqual([]);
    expect(hosts.activities.find((activity) => activity.id === id)?.attendees).toBe(2);
  });
});
