import { PGlite } from '@electric-sql/pglite';
import { errorStatus, maxPhotoBytes } from '@unicore/shared';
import { count, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { photos, users } from '../db/schema.js';
import { MemoryFileStorage } from '../storage/memory-file-storage.js';
import { PhotosService } from './photos.service.js';

let client: PGlite;
let db: Db;
let files: MemoryFileStorage;
let service: PhotosService;

// The service on its own, without Nest: an in-memory PGlite and files in memory.
beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
});

beforeEach(() => {
  files = new MemoryFileStorage();
  service = new PhotosService(db, files);
});

afterAll(async () => {
  await client.close();
});

/** A JPEG of the given size: the signature, then zeros. */
function jpeg(size = 64) {
  const data = Buffer.alloc(size);
  data.set([0xff, 0xd8, 0xff, 0xe0]);
  return data;
}

const png = () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

async function photoCount() {
  const [row] = await db.select({ value: count() }).from(photos);
  return row.value;
}

/** The code of the DomainError the promise rejects with; checks that nothing was stored. */
async function errorCode(promise: Promise<unknown>) {
  const before = await photoCount();
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DomainError);
  expect(await photoCount()).toBe(before);
  expect(files.keys()).toEqual([]);
  return (error as DomainError).code;
}

describe('PhotosService.upload', () => {
  it('stores the file under the new id and a row of the owner, not attached', async () => {
    const user = await createUser(db);
    const { id } = await service.upload(user.id, jpeg(1000));

    expect(files.keys()).toEqual([id]);
    expect(await files.get(id)).toEqual(jpeg(1000));
    const [row] = await db.select().from(photos).where(eq(photos.id, id));
    expect(row).toMatchObject({
      ownerId: user.id,
      sizeBytes: 1000,
      activityId: null,
      position: null,
    });
  });

  it('takes a photo from a partner too', async () => {
    const partner = await createUser(db, { kind: 'partner' });
    const { id } = await service.upload(partner.id, jpeg());
    expect(files.keys()).toEqual([id]);
  });

  it('takes a photo of exactly the largest size', async () => {
    const user = await createUser(db);
    const { id } = await service.upload(user.id, jpeg(maxPhotoBytes));
    expect((await files.get(id))?.length).toBe(maxPhotoBytes);
  });

  it('turns away no file, an empty one and a PNG: UNICORE_INVALID_INPUT, 422', async () => {
    const user = await createUser(db);
    for (const data of [undefined, Buffer.alloc(0), png()]) {
      expect(await errorCode(service.upload(user.id, data))).toBe('UNICORE_INVALID_INPUT');
    }
    expect(errorStatus.UNICORE_INVALID_INPUT).toBe(422);
  });

  it('turns away a file over the limit: UNICORE_FILE_TOO_LARGE, 413', async () => {
    const user = await createUser(db);
    expect(await errorCode(service.upload(user.id, jpeg(maxPhotoBytes + 1)))).toBe(
      'UNICORE_FILE_TOO_LARGE',
    );
    expect(errorStatus.UNICORE_FILE_TOO_LARGE).toBe(413);
  });

  it('answers UNICORE_AUTH_REQUIRED to a deleted account', async () => {
    const user = await createUser(db);
    await db.delete(users).where(eq(users.id, user.id));
    expect(await errorCode(service.upload(user.id, jpeg()))).toBe('UNICORE_AUTH_REQUIRED');
  });

  it('deletes the file when the row could not be written', async () => {
    const user = await createUser(db);
    const failure = new Error('the database went away');
    const insert = vi.spyOn(db, 'insert').mockImplementationOnce(() => {
      throw failure;
    });
    try {
      await expect(service.upload(user.id, jpeg())).rejects.toBe(failure);
    } finally {
      insert.mockRestore();
    }
    expect(files.keys()).toEqual([]);
  });
});
