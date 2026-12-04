import { Module } from '@nestjs/common';
import { ActivitiesController } from './activities.controller.js';
import { ActivitiesService } from './activities.service.js';

/**
 * Events: creation, joining and bookmarks. The only module that writes `activities`,
 * `participants` and `saved`, and attaches photos to an event.
 */
@Module({
  controllers: [ActivitiesController],
  providers: [ActivitiesService],
})
export class ActivitiesModule {}
