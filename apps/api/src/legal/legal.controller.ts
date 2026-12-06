import { Controller, Get, Res } from '@nestjs/common';
import type { LegalDocument } from '@unicore/shared';
import type { Response } from 'express';
import { Public } from '../common/public.decorator.js';
import { LegalService } from './legal.service.js';

/**
 * The consent to the processing of personal data and the privacy policy: open pages, as the
 * law wants the policy published without restrictions and the consent readable before sign-up.
 */
@Controller('legal')
@Public()
export class LegalController {
  constructor(private readonly legal: LegalService) {}

  @Get('consent')
  consent(@Res({ passthrough: true }) response: Response): string {
    return this.send(response, 'consent');
  }

  @Get('privacy')
  privacy(@Res({ passthrough: true }) response: Response): string {
    return this.send(response, 'privacy');
  }

  private send(response: Response, document: LegalDocument) {
    response.set({
      'Content-Type': 'text/html; charset=utf-8',
      // A new edition must reach the readers soon, a short cache spares repeat visits.
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    });
    return this.legal.page(document);
  }
}
