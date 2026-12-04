import { Module } from '@nestjs/common';
import { FilesController } from './files.controller.js';
import { PhotoCleanupTask } from './photo-cleanup.task.js';
import { PhotoLinks } from './photo-links.js';
import { PhotosController } from './photos.controller.js';
import { PhotosService } from './photos.service.js';

/**
 * Photos of events: upload, the files by signed links and the hourly cleanup of photos never
 * attached. Writes `photos` and the files in FileStorage (the global StorageModule); the
 * snapshot takes PhotoLinks to sign its links.
 */
@Module({
  controllers: [PhotosController, FilesController],
  providers: [PhotosService, PhotoLinks, PhotoCleanupTask],
  exports: [PhotoLinks],
})
export class PhotosModule {}
