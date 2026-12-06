import {
  createActivityResponseSchema,
  snapshotSchema,
  uploadPhotoResponseSchema,
} from '@unicore/shared';
import { count, eq } from 'drizzle-orm';
import { activities, photos } from '../src/db/schema.js';
import { createTestApp, type TestApp } from './app.js';
import { listRoutes, routeParamValue } from './routes.js';
import { authHeader, createUser, type TestUser } from './users.js';

/** A small JPEG: the signature, then some bytes. */
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

/**
 * The routes under /v1/photos and /v1/files, and the DELETE routes of the whole app. No client
 * request deletes a photo because no route does: an attached photo goes only with its event or
 * its account, by the cascade, and neither has a route either. A new route here fails the first
 * test until it is added, so it is always a deliberate change that decides what becomes of the
 * photos.
 */
const expectedPhotoRoutes = ['POST /v1/photos', `GET /v1/files/${routeParamValue}`];
const expectedDeleteRoutes = [
  `DELETE /v1/activities/${routeParamValue}/members/${routeParamValue}`,
  // Deleting the whole account (task 8.10) takes the person's photos with it, attached or not:
  // the only way a client request removes an attached photo.
  'DELETE /v1/account',
];

// Task 5.6: an attached photo can't be deleted by any request of a client. The former backend let
// the owner delete their photo until it was attached; here unattached photos are left to the
// cleanup (5.5).
describe('Attached photos', () => {
  let t: TestApp;
  let author: TestUser;
  let viewer: TestUser;
  let event: string;
  let photo: string;

  beforeAll(async () => {
    t = await createTestApp();
    author = await createUser(t.db);
    viewer = await createUser(t.db);

    const upload = await t
      .http()
      .post('/v1/photos')
      .set(await authHeader(author))
      .attach('file', jpeg, { filename: 'photo.jpg', contentType: 'image/jpeg' });
    expect(upload.status).toBe(201);
    photo = uploadPhotoResponseSchema.parse(upload.body).id;

    const created = await publish([photo]);
    expect(created.status).toBe(201);
    event = createActivityResponseSchema.parse(created.body).id;
  });

  afterAll(async () => {
    await t.close();
  });

  /** POST /v1/activities by the author with the given photos. */
  async function publish(photoIds: string[]) {
    return t
      .http()
      .post('/v1/activities')
      .set(await authHeader(author))
      .send({
        title: 'Фотопрогулка',
        description: 'Гуляем по набережной и фотографируем',
        category: 'Творчество',
        location: 'Набережная',
        startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        capacity: 6,
        photoIds,
      });
  }

  /** The photo is still attached to the event, first, and its file is unchanged. */
  async function expectPhotoKept() {
    const [row] = await t.db.select().from(photos).where(eq(photos.id, photo));
    expect(row).toMatchObject({ activityId: event, position: 0 });
    expect(await t.files.get(photo)).toEqual(jpeg);
  }

  async function activityCount() {
    const [row] = await t.db.select({ value: count() }).from(activities);
    return row.value;
  }

  it('has no route that deletes or changes a photo', () => {
    const routes = listRoutes(t.app).map((route) => `${route.method} ${route.path}`);
    const photoRoutes = routes.filter((route) => / \/v1\/(photos|files)(\/|$)/.test(route));
    expect(photoRoutes.sort()).toEqual([...expectedPhotoRoutes].sort());
    const deleteRoutes = routes.filter((route) => route.startsWith('DELETE '));
    expect(deleteRoutes.sort()).toEqual([...expectedDeleteRoutes].sort());
  });

  it('answers 404 UNICORE_NOT_FOUND to its owner deleting or changing it, and keeps it', async () => {
    const snapshot = await t
      .http()
      .get('/v1/snapshot')
      .set(await authHeader(author));
    const link = new URL(
      snapshotSchema.parse(snapshot.body).activities.find((a) => a.id === event)?.photoUrls?.[0] ??
        '',
    );
    expect(link.pathname).toBe(`/v1/files/${photo}`);
    const headers = await authHeader(author);
    // Built one by one when awaited: supertest sends a request when it is awaited.
    const requests = {
      'DELETE /v1/photos/:id': () => t.http().delete(`/v1/photos/${photo}`),
      'PUT /v1/photos/:id': () => t.http().put(`/v1/photos/${photo}`).send({ activityId: null }),
      'PATCH /v1/photos/:id': () =>
        t.http().patch(`/v1/photos/${photo}`).send({ activityId: null }),
      'POST /v1/photos/:id': () =>
        t.http().post(`/v1/photos/${photo}`).attach('file', jpeg, 'photo.jpg'),
      'DELETE /v1/files/:id': () => t.http().delete(`/v1/files/${photo}`),
      'DELETE of the signed link': () => t.http().delete(`${link.pathname}${link.search}`),
    };
    for (const [label, request] of Object.entries(requests)) {
      const response = await request().set(headers);
      expect(response.status, label).toBe(404);
      expect(response.body.error.code, label).toBe('UNICORE_NOT_FOUND');
    }
    await expectPhotoKept();
  });

  it('keeps it on its event when the owner puts it on another one: 422 UNICORE_INVALID_PHOTOS', async () => {
    const before = await activityCount();
    const response = await publish([photo]);
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('UNICORE_INVALID_PHOTOS');
    expect(await activityCount()).toBe(before);
    await expectPhotoKept();
  });

  it('still serves it to others by the link of their snapshot', async () => {
    const snapshot = await t
      .http()
      .get('/v1/snapshot')
      .set(await authHeader(viewer));
    const urls = snapshotSchema
      .parse(snapshot.body)
      .activities.find((a) => a.id === event)?.photoUrls;
    expect(urls).toHaveLength(1);
    const link = new URL(urls?.[0] ?? '');
    const response = await t.http().get(`${link.pathname}${link.search}`).buffer(true);
    expect(response.status).toBe(200);
    expect(Buffer.compare(response.body as Buffer, jpeg)).toBe(0);
  });
});
