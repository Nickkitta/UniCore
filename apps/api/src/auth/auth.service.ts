import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  personalDataConsentVersion,
  type SignInRequest,
  type SignUpRequest,
  type SignUpResponse,
  type Tokens,
} from '@unicore/shared';
import { PartnerCodesService } from '../admin/partner-codes.service.js';
import { DomainError } from '../common/domain-error.js';
import type { Env } from '../config/env.js';
import { EmailVerificationService } from './email-verification.service.js';
import { TokensService } from './tokens.service.js';
import { UsersService } from './users.service.js';

/** Sign-up and sign-in: an account and a session, one method per route of AuthController. */
@Injectable()
export class AuthService {
  private readonly requireVerifiedEmail: boolean;

  constructor(
    private readonly users: UsersService,
    private readonly tokens: TokensService,
    private readonly verification: EmailVerificationService,
    private readonly partnerCodes: PartnerCodesService,
    config: ConfigService<Env, true>,
  ) {
    this.requireVerifiedEmail = config.get('AUTH_REQUIRE_EMAIL_VERIFICATION', { infer: true });
  }

  /**
   * A student account, or a partner account with a code from an administrator. With
   * AUTH_REQUIRE_EMAIL_VERIFICATION it gets a confirmation email and no session yet;
   * otherwise a session right away. Only with the consent to the processing of personal data
   * in its current edition (152-FZ): otherwise UNICORE_CONSENT_REQUIRED, before anything else.
   */
  async signUp(request: SignUpRequest): Promise<SignUpResponse> {
    if (request.consentVersion !== personalDataConsentVersion) {
      throw new DomainError('UNICORE_CONSENT_REQUIRED');
    }
    const { partner } = request;
    const account = {
      email: request.email,
      password: request.password,
      name: request.name,
      company: partner?.company,
      consentVersion: request.consentVersion,
    };

    /** The confirmation link token, issued only with AUTH_REQUIRE_EMAIL_VERIFICATION. */
    let linkToken: string | undefined;
    // One transaction: the code is spent and the link is stored with the account. An invalid
    // code leaves no account, a taken email leaves the code unspent.
    const user = await this.users.create(account, async (tx, userId) => {
      // After the user row: used_by refers to it.
      if (partner) await this.partnerCodes.redeem(tx, partner.code, userId);
      if (this.requireVerifiedEmail) linkToken = await this.verification.issue(tx, userId);
    });

    if (linkToken === undefined) return this.tokens.issue(user.id);
    this.verification.sendLink(user, linkToken);
    return { verificationRequired: true };
  }

  /**
   * A new session once the password, the portal and, when required, the confirmed email
   * check out; in that order, so that each answer reveals no more than the previous one.
   */
  async signIn(request: SignInRequest): Promise<Tokens> {
    const user = await this.users.authenticate(request);
    if (this.requireVerifiedEmail && !user.emailVerified) {
      throw new DomainError('UNICORE_EMAIL_NOT_CONFIRMED');
    }
    return this.tokens.issue(user.id);
  }
}
