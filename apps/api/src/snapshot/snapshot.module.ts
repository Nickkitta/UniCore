import { Module } from '@nestjs/common';
import { SnapshotController } from './snapshot.controller.js';
import { SnapshotService } from './snapshot.service.js';

/** The snapshot: reads the tables of the other modules and writes none. */
@Module({
  controllers: [SnapshotController],
  providers: [SnapshotService],
})
export class SnapshotModule {}
