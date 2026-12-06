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

/**
 * The pages of the consent and the privacy policy, rendered on the first request and kept.
 * Not at startup: the CLI commands start the same app and would warn about OPERATOR_* too.
 */
@Injectable()
export class LegalService {
  private readonly logger = new Logger('Legal');
  private readonly operator: Operator;
  private readonly baseUrl: string;
  private pages?: Record<LegalDocument, string>;

  constructor(config: ConfigService<Env, true>) {
    this.operator = {
      name: config.get('OPERATOR_NAME', { infer: true }) ?? operatorPlaceholders.name,
      address: config.get('OPERATOR_ADDRESS', { infer: true }) ?? operatorPlaceholders.address,
      email: config.get('OPERATOR_EMAIL', { infer: true }) ?? operatorPlaceholders.email,
    };
    this.baseUrl = config.get('PUBLIC_BASE_URL', { infer: true });
  }

  page(document: LegalDocument): string {
    this.pages ??= this.render();
    return this.pages[document];
  }

  private render(): Record<LegalDocument, string> {
    const placeholders = Object.values(operatorPlaceholders);
    if (Object.values(this.operator).some((value) => placeholders.includes(value))) {
      this.logger.warn(
        'OPERATOR_NAME, OPERATOR_ADDRESS or OPERATOR_EMAIL is not set: the consent and the privacy policy show placeholders',
      );
    }
    return {
      consent: legalPage(consentText(this.operator, this.baseUrl)),
      privacy: legalPage(privacyText(this.operator, this.baseUrl)),
    };
  }
}
