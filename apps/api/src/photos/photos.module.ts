import { Module } from '@nestjs/common';
import { PhotosController } from './photos.controller.js';
import { PhotosService } from './photos.service.js';

/**
 * Photos of events: upload for now. Writes `photos` and the files in FileStorage (the global
 * StorageModule).
 */
@Module({
  controllers: [PhotosController],
  providers: [PhotosService],
})
export class PhotosModule {}
