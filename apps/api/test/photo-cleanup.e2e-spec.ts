import { CronExpression, SchedulerRegistry } from '@nestjs/schedule';
import { eq } from 'drizzle-orm';
import { photos } from '../src/db/schema.js';
import { photoCleanupJob, PhotoCleanupTask } from '../src/photos/photo-cleanup.task.js';
import { unattachedPhotoTtlMs } from '../src/photos/photos.service.js';
import { createTestApp, type TestApp } from './app.js';
import { createUser } from './users.js';

describe('the hourly photo cleanup', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it('is scheduled every hour on the hour while the app runs', () => {
    const job = t.app.get(SchedulerRegistry).getCronJob(photoCleanupJob);
    expect(job.cronTime.source).toBe(CronExpression.EVERY_HOUR);
    expect(job.isActive).toBe(true);
    const next = job.nextDate().toJSDate();
    expect([next.getMinutes(), next.getSeconds()]).toEqual([0, 0]);
    expect(next.getTime() - Date.now()).toBeLessThanOrEqual(60 * 60 * 1000);
  });

  it('removes a photo not attached for a day, from the database and from the files', async () => {
    const user = await createUser(t.db);
    const [old] = await t.db
      .insert(photos)
      .values({
        ownerId: user.id,
        sizeBytes: 3,
        createdAt: new Date(Date.now() - unattachedPhotoTtlMs - 60_000),
      })
      .returning({ id: photos.id });
    await t.files.put(old.id, Buffer.from([0xff, 0xd8, 0xff]));

    expect(await t.app.get(PhotoCleanupTask).run()).toBe(1);
    expect(await t.db.select().from(photos).where(eq(photos.id, old.id))).toEqual([]);
    expect(t.files.keys()).not.toContain(old.id);
  });
});
