import { Controller, Post } from '@nestjs/common';
import type { PartnerCodeResponse } from '@unicore/shared';
import { type AuthUser, CurrentUser } from '../common/current-user.decorator.js';
import { AdminOnly } from './admin.guard.js';
import { PartnerCodesService } from './partner-codes.service.js';

/** /v1/admin/*: administrators only, anyone else gets 403 UNICORE_FORBIDDEN. */
@Controller('admin')
@AdminOnly()
export class AdminController {
  constructor(private readonly partnerCodes: PartnerCodesService) {}

  /** 201 with a new partner code; it is shown only here, the database keeps its hash. */
  @Post('partner-codes')
  issuePartnerCode(@CurrentUser() user: AuthUser): Promise<PartnerCodeResponse> {
    return this.partnerCodes.issue(user.userId);
  }
}
