import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller.js';
import { AdminGuard } from './admin.guard.js';
import { AdminsService } from './admins.service.js';
import { PartnerCodesService } from './partner-codes.service.js';

/**
 * Administrators and partner codes: the only module that writes `admins` and `partner_codes`.
 * Administrators issue codes at /v1/admin/partner-codes (AdminGuard); AuthModule takes
 * PartnerCodesService from it to spend a code at a partner's sign-up; the admin:grant and
 * admin:revoke commands use AdminsService.
 */
@Module({
  controllers: [AdminController],
  providers: [AdminsService, PartnerCodesService, AdminGuard],
  exports: [AdminsService, PartnerCodesService],
})
export class AdminModule {}
