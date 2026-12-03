import { Module } from '@nestjs/common';
import { PartnerCodesService } from './partner-codes.service.js';

/**
 * Administrators and partner codes: the only module that writes `admins` and `partner_codes`.
 * AuthModule takes PartnerCodesService from it to spend a code at a partner's sign-up.
 */
@Module({
  providers: [PartnerCodesService],
  exports: [PartnerCodesService],
})
export class AdminModule {}
