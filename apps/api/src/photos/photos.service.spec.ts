import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { ConfigService } from '@nestjs/config';
import { errorStatus, maxPhotoBytes } from '@unicore/shared';
import { count, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { activities, photos, users } from '../db/schema.js';
import { MemoryFileStorage } from '../storage/memory-file-storage.js';
import { linkExpiry, PhotoLinks, signPhotoLink } from './photo-links.js';
import { PhotosService } from './photos.service.js';

let client: PGlite;
let db: Db;
let files: MemoryFileStorage;
let service: PhotosService;
const secret = 'photos-test-files-secret-of-32-characters';
const links = new PhotoLinks(
  new ConfigService({ FILES_SECRET: secret, PUBLIC_BASE_URL: 'http://localhost:3000' }),
);

// The service on its own, without Nest: an in-memory PGlite and files in memory.
beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
});

beforeEach(() => {
  files = new MemoryFileStorage();
  service = new PhotosService(db, files, links);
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

describe('PhotosService.read', () => {
  const now = new Date('2026-12-05T14:00:15Z');

  /** A signed query for the photo, valid at `now` unless `exp` says otherwise. */
  const query = (id: string, exp = linkExpiry(now)) => ({
    exp,
    sig: signPhotoLink(secret, id, exp),
  });

  /** A photo of a new event with its file; `attached: false` leaves it unattached. */
  async function storedPhoto({ attached = true } = {}) {
    const user = await createUser(db);
    const { id } = await service.upload(user.id, jpeg(500));
    if (attached) {
      const [event] = await db
        .insert(activities)
        .values({
          hostId: user.id,
          title: 'Вечер настолок',
          description: 'Играем в настольные игры и знакомимся',
          category: 'Общение',
          location: 'Корпус Г, 2-12',
          startsAt: new Date('2026-12-06T15:30:00Z'),
          capacity: 8,
        })
        .returning({ id: activities.id });
      await db.update(photos).set({ activityId: event.id, position: 0 }).where(eq(photos.id, id));
    }
    return id;
  }

  async function readCode(promise: Promise<unknown>) {
    const error = await promise.then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(DomainError);
    return (error as DomainError).code;
  }

  it('gives the file of an attached photo by a signed link', async () => {
    const id = await storedPhoto();
    expect(await service.read(id, query(id), now)).toEqual(jpeg(500));
  });

  it('answers UNICORE_BAD_SIGNATURE, 403, to a wrong signature and an expired link', async () => {
    const id = await storedPhoto();
    const other = await storedPhoto();
    const { exp, sig } = query(id);
    const tampered = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
    for (const bad of [
      { exp, sig: tampered },
      // The signature of another photo, of another expiry, of another secret.
      { exp, sig: query(other).sig },
      { exp: exp + 3600, sig },
      { exp, sig: signPhotoLink('another-secret-that-is-32-characters-long', id, exp) },
      // A real signature of a link that has expired.
      query(id, Math.floor(now.getTime() / 1000)),
    ]) {
      expect(await readCode(service.read(id, bad, now))).toBe('UNICORE_BAD_SIGNATURE');
    }
    expect(errorStatus.UNICORE_BAD_SIGNATURE).toBe(403);
  });

  it('answers UNICORE_NOT_FOUND to a photo not attached, a missing one and a lost file', async () => {
    const unattached = await storedPhoto({ attached: false });
    const missing = randomUUID();
    const lost = await storedPhoto();
    await files.delete(lost);
    for (const id of [unattached, missing, lost]) {
      expect(await readCode(service.read(id, query(id), now))).toBe('UNICORE_NOT_FOUND');
    }
  });
});
