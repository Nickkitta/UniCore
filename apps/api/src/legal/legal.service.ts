import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { LegalDocument } from '@unicore/shared';
import type { Env } from '../config/env.js';
import {
  consentText,
  type Operator,
  operatorPlaceholders,
  privacyText,
} from './legal-documents.js';
import { legalPage } from './legal-page.js';

/** The pages of the consent and the privacy policy, rendered once at startup. */
@Injectable()
export class LegalService {
  private readonly logger = new Logger('Legal');
  private readonly pages: Record<LegalDocument, string>;

  constructor(config: ConfigService<Env, true>) {
    const operator: Operator = {
      name: config.get('OPERATOR_NAME', { infer: true }) ?? operatorPlaceholders.name,
      address: config.get('OPERATOR_ADDRESS', { infer: true }) ?? operatorPlaceholders.address,
      email: config.get('OPERATOR_EMAIL', { infer: true }) ?? operatorPlaceholders.email,
    };
    if (
      Object.values(operator).some((value) => Object.values(operatorPlaceholders).includes(value))
    ) {
      this.logger.warn(
        'OPERATOR_NAME, OPERATOR_ADDRESS or OPERATOR_EMAIL is not set: the consent and the privacy policy show placeholders',
      );
    }
    const baseUrl = config.get('PUBLIC_BASE_URL', { infer: true });
    this.pages = {
      consent: legalPage(consentText(operator, baseUrl)),
      privacy: legalPage(privacyText(operator, baseUrl)),
    };
  }

  page(document: LegalDocument): string {
    return this.pages[document];
  }
}
