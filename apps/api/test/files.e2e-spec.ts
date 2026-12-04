import { randomUUID } from 'node:crypto';
import {
  createActivityResponseSchema,
  snapshotSchema,
  uploadPhotoResponseSchema,
} from '@unicore/shared';
import { envSchema } from '../src/config/env.js';
import { linkExpiry, signPhotoLink } from '../src/photos/photo-links.js';
import { createTestApp, type TestApp } from './app.js';
import { authHeader, createUser, type TestUser } from './users.js';

/** A small JPEG: the signature, then some bytes. */
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

describe('GET /v1/files/:id', () => {
  let t: TestApp;
  let author: TestUser;
  let viewer: TestUser;
  /** The link from the snapshot to the photo of an event. */
  let link: URL;
  let photo: string;
  let unattached: string;
  const { FILES_SECRET: secret } = envSchema.parse(process.env);

  beforeAll(async () => {
    t = await createTestApp();
    author = await createUser(t.db);
    viewer = await createUser(t.db);
    photo = await upload(author);
    unattached = await upload(author);

    const created = await t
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
        photoIds: [photo],
      });
    expect(created.status).toBe(201);
    const { id } = createActivityResponseSchema.parse(created.body);
    const event = (await snapshotOf(author)).activities.find((activity) => activity.id === id);
    expect(event?.photoUrls).toHaveLength(1);
    link = new URL(event?.photoUrls?.[0] ?? '');
  });

  afterAll(async () => {
    await t.close();
  });

  async function upload(user: TestUser) {
    const response = await t
      .http()
      .post('/v1/photos')
      .set(await authHeader(user))
      .attach('file', jpeg, { filename: 'photo.jpg', contentType: 'image/jpeg' });
    expect(response.status).toBe(201);
    return uploadPhotoResponseSchema.parse(response.body).id;
  }

  async function snapshotOf(user: TestUser) {
    const response = await t
      .http()
      .get('/v1/snapshot')
      .set(await authHeader(user));
    expect(response.status).toBe(200);
    return snapshotSchema.parse(response.body);
  }

  /** GET of the path and query of a link, without a token. */
  const fetch = (path: string) => t.http().get(path).buffer(true);

  /** The path with a query signed with the test FILES_SECRET. */
  const signed = (id: string, exp = linkExpiry(new Date())) =>
    `/v1/files/${id}?exp=${exp}&sig=${signPhotoLink(secret, id, exp)}`;

  it('links the photo of an event from the snapshot, under PUBLIC_BASE_URL', () => {
    expect(link.origin).toBe('http://localhost:3000');
    const exp = Number(link.searchParams.get('exp'));
    expect(`${link.pathname}${link.search}`).toBe(signed(photo, exp));
    // From 1 to 2 hours ahead (the snapshot was a moment ago); the hour rule is unit-tested.
    const left = exp - Date.now() / 1000;
    expect(left).toBeGreaterThan(3500);
    expect(left).toBeLessThanOrEqual(7200);
  });

  it('serves the JPEG by the link, without a token, for the private cache', async () => {
    const response = await fetch(`${link.pathname}${link.search}`);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers['content-length']).toBe(String(jpeg.length));
    expect(response.headers['cache-control']).toBe('private, max-age=3600');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-disposition']).toBeUndefined();
    expect(Buffer.compare(response.body as Buffer, jpeg)).toBe(0);
  });

  it('serves the photo to anyone with the link: another user too, still without a token', async () => {
    const seen = (await snapshotOf(viewer)).activities.flatMap((a) => a.photoUrls ?? []);
    expect(seen).toHaveLength(1);
    const url = new URL(seen[0]);
    expect(url.pathname).toBe(`/v1/files/${photo}`);
    expect((await fetch(`${url.pathname}${url.search}`)).status).toBe(200);
  });

  it('answers 403 UNICORE_BAD_SIGNATURE to a changed or expired link', async () => {
    const exp = Number(link.searchParams.get('exp'));
    const sig = link.searchParams.get('sig') ?? '';
    const tampered = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
    const expired = Math.floor(Date.now() / 1000) - 1;
    for (const path of [
      `/v1/files/${photo}?exp=${exp}&sig=${tampered}`,
      // The signature of the other photo, and of another expiry.
      `/v1/files/${photo}?exp=${exp}&sig=${signPhotoLink(secret, unattached, exp)}`,
      `/v1/files/${photo}?exp=${exp + 3600}&sig=${sig}`,
      // Signed right, but expired.
      signed(photo, expired),
    ]) {
      const response = await fetch(path);
      expect(response.status, path).toBe(403);
      expect(response.body.error.code).toBe('UNICORE_BAD_SIGNATURE');
    }
  });

  it('answers 404 to a photo not attached and to a missing one, even signed', async () => {
    for (const id of [unattached, randomUUID()]) {
      const response = await fetch(signed(id));
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('UNICORE_NOT_FOUND');
    }
  });

  it('answers 422 without exp and sig, and to an id that is not a UUID', async () => {
    for (const path of [`/v1/files/${photo}`, `/v1/files/${photo}?exp=1`, '/v1/files/photo.jpg']) {
      const response = await fetch(path);
      expect(response.status, path).toBe(422);
      expect(response.body.error.code).toBe('UNICORE_INVALID_INPUT');
    }
  });
});
