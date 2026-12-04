import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PhotosService, unattachedPhotoTtlMs } from './photos.service.js';

/** The name of the job in SchedulerRegistry. */
export const photoCleanupJob = 'photos-cleanup';

/**
 * Every hour on the hour the server deletes the photos never attached to an event, so a photo
 * goes within an hour after its day is over. `npm -w apps/api run photos:cleanup` does the same
 * by hand. A run that is still going makes the next one wait.
 */
@Injectable()
export class PhotoCleanupTask {
  private readonly logger = new Logger('PhotoCleanup');

  constructor(private readonly photos: PhotosService) {}

  @Cron(CronExpression.EVERY_HOUR, { name: photoCleanupJob, waitForCompletion: true })
  async run(): Promise<number> {
    const deleted = await this.photos.cleanup();
    if (deleted > 0) {
      const hours = unattachedPhotoTtlMs / 3_600_000;
      this.logger.log(`Deleted ${deleted} photos not attached for ${hours} hours`);
    }
    return deleted;
  }
}
