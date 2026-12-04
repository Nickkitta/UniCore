import { Body, Controller, Post } from '@nestjs/common';
import {
  type CreateActivityRequest,
  type CreateActivityResponse,
  createActivityRequestSchema,
} from '@unicore/shared';
import { type AuthUser, CurrentUser } from '../common/current-user.decorator.js';
import { ActivitiesService } from './activities.service.js';

/**
 * /v1/activities. Creating an event answers 201 with its id; the author is the user of the
 * access token, and the schema drops fields the client may not set (hostId, kind, featured).
 */
@Controller('activities')
export class ActivitiesController {
  constructor(private readonly activities: ActivitiesService) {}

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createActivityRequestSchema }) body: CreateActivityRequest,
  ): Promise<CreateActivityResponse> {
    return this.activities.create(user.userId, body);
  }
}
