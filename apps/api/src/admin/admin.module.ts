import { Module } from '@nestjs/common';
import { AdminsService } from './admins.service.js';
import { PartnerCodesService } from './partner-codes.service.js';

/**
 * Administrators and partner codes: the only module that writes `admins` and `partner_codes`.
 * AuthModule takes PartnerCodesService from it to spend a code at a partner's sign-up;
 * the admin:grant and admin:revoke commands use AdminsService.
 */
@Module({
  providers: [AdminsService, PartnerCodesService],
  exports: [AdminsService, PartnerCodesService],
})
export class AdminModule {}
