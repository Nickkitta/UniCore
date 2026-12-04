import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { CreateActivityRequest } from '@unicore/shared';
import { count, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import { createUser } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { activities, participants, photos } from '../db/schema.js';
import { PhotoLinks } from '../photos/photo-links.js';
import { PhotosService, unattachedPhotoTtlMs } from '../photos/photos.service.js';
import { MemoryFileStorage } from '../storage/memory-file-storage.js';
import { ActivitiesService } from './activities.service.js';

/**
 * A Postgres server, e.g. postgres://unicore:unicore@localhost:5432/unicore from
 * docker-compose.dev.yml. PGlite has a single connection, so its locks never compete: the
 * seat lock of `setJoined` and the photo attachment of `create` are checked on a real server only.
 */
const serverUrl = process.env.TEST_DATABASE_URL;

// The default reporter names no skipped test, but it prints the output of a skipped file.
if (!serverUrl) {
  console.info(
    'Skipped: concurrent joins and photo attachments are checked on Postgres only. Set TEST_DATABASE_URL, e.g.\n' +
      'postgres://unicore:unicore@localhost:5432/unicore from apps/api/docker-compose.dev.yml.',
  );
}

/** Runs one statement on the server through the database of TEST_DATABASE_URL. */
async function onServer(statement: string) {
  const client = new Client({ connectionString: serverUrl, connectionTimeoutMillis: 3000 });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

describe.skipIf(!serverUrl)(
  'ActivitiesService on Postgres (skipped without TEST_DATABASE_URL)',
  { timeout: 30_000 },
  () => {
    // A throwaway database of its own: the one in TEST_DATABASE_URL stays untouched, and
    // runs don't collide. The role needs the right to create databases.
    const name = `unicore_test_${randomBytes(4).toString('hex')}`;
    let pool: Pool | undefined;
    let db: Db;
    let service: ActivitiesService;
    let photosService: PhotosService;

    beforeAll(async () => {
      await onServer(`create database ${name}`);
      const url = new URL(serverUrl!);
      url.pathname = `/${name}`;
      // A connection for each join, so all twenty transactions run at once.
      pool = new Pool({ connectionString: url.href, max: 20, connectionTimeoutMillis: 3000 });
      const postgres = drizzle({ client: pool });
      await migrate(postgres, { migrationsFolder });
      db = postgres;
      service = new ActivitiesService(db);
      const links = new PhotoLinks(
        new ConfigService({ FILES_SECRET: 'x'.repeat(32), PUBLIC_BASE_URL: 'http://localhost' }),
      );
      photosService = new PhotosService(db, new MemoryFileStorage(), links);
    });

    afterAll(async () => {
      await pool?.end();
      await onServer(`drop database if exists ${name} with (force)`);
    });

    it('lets 4 of 20 parallel joins into an event for 5 with a student host', async () => {
      const host = await createUser(db);
      const students = await Promise.all(Array.from({ length: 20 }, () => createUser(db)));
      const [event] = await db
        .insert(activities)
        .values({
          hostId: host.id,
          title: 'Вечер настолок',
          description: 'Играем в настольные игры и знакомимся',
          category: 'Общение',
          location: 'Корпус Г, 2-12',
          startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          // The host takes one seat: four are free.
          capacity: 5,
        })
        .returning({ id: activities.id });

      const results = await Promise.allSettled(
        students.map((student) => service.setJoined(student.id, event.id, true)),
      );

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(4);
      const errors = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason as unknown] : [],
      );
      expect(errors).toHaveLength(16);
      for (const error of errors) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('UNICORE_FULL');
      }
      const [members] = await db
        .select({ value: count() })
        .from(participants)
        .where(eq(participants.activityId, event.id));
      expect(members.value).toBe(4);
    });

    it('attaches a photo to one of 10 events created with it at once', async () => {
      const host = await createUser(db);
      const [photo] = await db
        .insert(photos)
        .values({ ownerId: host.id, sizeBytes: 100 })
        .returning({ id: photos.id });
      const event: CreateActivityRequest = {
        title: 'Вечер настолок',
        description: 'Играем в настольные игры и знакомимся',
        category: 'Общение',
        location: 'Корпус Г, 2-12',
        startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        capacity: 5,
        priceRub: 0,
        coordinates: null,
        tags: [],
        photoIds: [photo.id],
      };

      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () => service.create(host.id, event)),
      );

      const created = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value.id] : [],
      );
      expect(created).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect((result.reason as DomainError).code).toBe('UNICORE_INVALID_PHOTOS');
        }
      }
      const events = await db
        .select({ id: activities.id })
        .from(activities)
        .where(eq(activities.hostId, host.id));
      expect(events).toEqual([{ id: created[0] }]);
      const [attached] = await db.select().from(photos).where(eq(photos.id, photo.id));
      expect(attached).toMatchObject({ activityId: created[0], position: 0 });
    });

    // Which one wins is up to the race (in trial runs both did, in every run of 10 rounds);
    // the check holds either way.
    it('never both attaches a photo and cleans it up, when the two race', async () => {
      const host = await createUser(db);
      for (let round = 0; round < 10; round++) {
        // Uploaded more than a day ago and never attached: the cleanup wants it.
        const [photo] = await db
          .insert(photos)
          .values({
            ownerId: host.id,
            sizeBytes: 100,
            createdAt: new Date(Date.now() - unattachedPhotoTtlMs - 60_000),
          })
          .returning({ id: photos.id });
        const [created] = await Promise.allSettled([
          service.create(host.id, {
            title: 'Вечер настолок',
            description: 'Играем в настольные игры и знакомимся',
            category: 'Общение',
            location: 'Корпус Г, 2-12',
            startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
            capacity: 5,
            priceRub: 0,
            coordinates: null,
            tags: [],
            photoIds: [photo.id],
          }),
          photosService.cleanup(),
        ]);

        const [row] = await db.select().from(photos).where(eq(photos.id, photo.id));
        if (created.status === 'fulfilled') {
          // Attached first: the cleanup saw activity_id set and left the photo alone.
          expect(row).toMatchObject({ activityId: created.value.id, position: 0 });
        } else {
          // Cleaned up first: the event found no photo and was rolled back.
          expect((created.reason as DomainError).code).toBe('UNICORE_INVALID_PHOTOS');
          expect(row).toBeUndefined();
        }
      }
    });
  },
);
