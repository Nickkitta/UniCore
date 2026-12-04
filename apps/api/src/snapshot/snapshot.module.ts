import { Module } from '@nestjs/common';
import { PhotosModule } from '../photos/photos.module.js';
import { SnapshotController } from './snapshot.controller.js';
import { SnapshotService } from './snapshot.service.js';

/** The snapshot: reads the tables of the other modules and writes none; signs photo links. */
@Module({
  imports: [PhotosModule],
  controllers: [SnapshotController],
  providers: [SnapshotService],
})
export class SnapshotModule {}
