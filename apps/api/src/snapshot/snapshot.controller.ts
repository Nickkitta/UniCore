import { Controller, Get } from '@nestjs/common';
import type { SnapshotResponse } from '@unicore/shared';
import { type AuthUser, CurrentUser } from '../common/current-user.decorator.js';
import { SnapshotService } from './snapshot.service.js';

/** GET /v1/snapshot: the app loads it at start, after every change and every 15 seconds. */
@Controller('snapshot')
export class SnapshotController {
  constructor(private readonly snapshot: SnapshotService) {}

  @Get()
  load(@CurrentUser() user: AuthUser): Promise<SnapshotResponse> {
    return this.snapshot.load(user.userId);
  }
}
