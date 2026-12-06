import { Module } from '@nestjs/common';
import { LegalController } from './legal.controller.js';
import { LegalService } from './legal.service.js';

/**
 * The consent to the processing of personal data and the privacy policy as open pages. The
 * consent edition itself is checked at sign-up by AuthModule (personalDataConsentVersion).
 */
@Module({
  controllers: [LegalController],
  providers: [LegalService],
})
export class LegalModule {}
