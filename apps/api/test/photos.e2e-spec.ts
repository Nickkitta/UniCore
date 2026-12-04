import { maxPhotoBytes, uploadPhotoResponseSchema } from '@unicore/shared';
import { count, eq } from 'drizzle-orm';
import { photos } from '../src/db/schema.js';
import { createTestApp, type TestApp } from './app.js';
import { authHeader, createUser, type TestUser } from './users.js';

/** A JPEG of the given size: the signature, then zeros. */
function jpeg(size = 256) {
  const data = Buffer.alloc(size);
  data.set([0xff, 0xd8, 0xff, 0xe0]);
  return data;
}

const png = () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

const asJpeg = { filename: 'photo.jpg', contentType: 'image/jpeg' };

describe('POST /v1/photos', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  async function photoCount() {
    const [row] = await t.db.select({ value: count() }).from(photos);
    return row.value;
  }

  /** Uploads `data` as the field `file` for the user. */
  const upload = async (user: TestUser, data: Buffer) =>
    t
      .http()
      .post('/v1/photos')
      .set(await authHeader(user))
      .attach('file', data, asJpeg);

  /**
   * The error of a response with the given status; checks that nothing was stored. Takes the
   * request unsent: supertest sends it when it is awaited, here.
   */
  async function rejected(request: PromiseLike<{ status: number; body: unknown }>, status: number) {
    const before = { rows: await photoCount(), files: t.files.keys() };
    const { status: actual, body } = await request;
    expect(actual).toBe(status);
    expect(await photoCount()).toBe(before.rows);
    expect(t.files.keys()).toEqual(before.files);
    return (body as { error: { code: string; message: string } }).error;
  }

  it('stores a JPEG of a student or a partner and answers 201 { id }', async () => {
    for (const user of [await createUser(t.db), await createUser(t.db, { kind: 'partner' })]) {
      const response = await upload(user, jpeg(1000));
      expect(response.status).toBe(201);
      const { id } = uploadPhotoResponseSchema.parse(response.body);

      expect(await t.files.get(id)).toEqual(jpeg(1000));
      const [row] = await t.db.select().from(photos).where(eq(photos.id, id));
      expect(row).toMatchObject({ ownerId: user.id, sizeBytes: 1000, activityId: null });
    }
  });

  it('takes 5 MiB and answers 413 UNICORE_FILE_TOO_LARGE to a byte more', async () => {
    const user = await createUser(t.db);
    expect((await upload(user, jpeg(maxPhotoBytes))).status).toBe(201);
    const headers = await authHeader(user);
    const tooLarge = t
      .http()
      .post('/v1/photos')
      .set(headers)
      .attach('file', jpeg(maxPhotoBytes + 1), asJpeg);
    expect((await rejected(tooLarge, 413)).code).toBe('UNICORE_FILE_TOO_LARGE');
  });

  it('answers 422 UNICORE_INVALID_INPUT to a PNG sent as a JPEG', async () => {
    const user = await createUser(t.db);
    const headers = await authHeader(user);
    const request = t.http().post('/v1/photos').set(headers).attach('file', png(), asJpeg);
    expect(await rejected(request, 422)).toEqual({
      code: 'UNICORE_INVALID_INPUT',
      message: 'Фотография должна быть в формате JPEG',
    });
  });

  it('answers 401 UNICORE_AUTH_REQUIRED without a token, and stores nothing', async () => {
    const request = t.http().post('/v1/photos').attach('file', jpeg(), asJpeg);
    expect((await rejected(request, 401)).code).toBe('UNICORE_AUTH_REQUIRED');
  });

  it('answers 422 to no file, another field and two files', async () => {
    const user = await createUser(t.db);
    const headers = await authHeader(user);
    // Built one by one when awaited: supertest sends a request when it is awaited.
    const requests = [
      () => t.http().post('/v1/photos').set(headers).field('note', 'без файла'),
      () => t.http().post('/v1/photos').set(headers).send({ file: 'not a file' }),
      () => t.http().post('/v1/photos').set(headers).attach('photo', jpeg(), asJpeg),
      () =>
        t
          .http()
          .post('/v1/photos')
          .set(headers)
          .attach('file', jpeg(), asJpeg)
          .attach('file', jpeg(), { filename: 'second.jpg', contentType: 'image/jpeg' }),
    ];
    for (const request of requests) {
      expect((await rejected(request(), 422)).code).toBe('UNICORE_INVALID_INPUT');
    }
  });
});
