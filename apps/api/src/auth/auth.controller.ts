import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  type RefreshTokenRequest,
  refreshTokenRequestSchema,
  type RequestPasswordResetRequest,
  requestPasswordResetRequestSchema,
  type ResendVerificationRequest,
  resendVerificationRequestSchema,
  type ResetPasswordForm,
  resetPasswordFormSchema,
  type ResetPasswordQuery,
  resetPasswordQuerySchema,
  type SignInRequest,
  signInRequestSchema,
  type SignUpRequest,
  type SignUpResponse,
  signUpRequestSchema,
  type Tokens,
  type VerifyEmailQuery,
  verifyEmailQuerySchema,
} from '@unicore/shared';
import type { Response } from 'express';
import { Public } from '../common/public.decorator.js';
import { AuthService } from './auth.service.js';
import { EmailVerificationService } from './email-verification.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { AuthThrottlerGuard, sessionRateLimit } from './rate-limits.js';
import { type HtmlPage, resetPasswordPage } from './reset-password-page.js';
import { TokensService } from './tokens.service.js';
import { verifyPage } from './verify-page.js';

/**
 * The headers of the pages of the links from emails. The address holds the token: the page is
 * not cached and doesn't tell other sites where it came from. It loads nothing, may not be
 * framed by another site, and its form posts only to this server.
 */
const linkPageHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

/**
 * /v1/auth/*. Sign-up answers 201 (an account is created), sign-in and refresh 200,
 * sign-out, resend-verification and request-password-reset 204; verify and reset-password
 * answer a browser with an HTML page.
 * Every route is rate limited by IP and, with an email in the body, by email: 429
 * UNICORE_RATE_LIMIT (rate-limits.ts). All of them are open: they are how a client gets
 * its tokens, and the link from the email is opened in a browser.
 */
@Controller('auth')
@Public()
@UseGuards(AuthThrottlerGuard)
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokensService,
    private readonly verification: EmailVerificationService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  @Post('sign-up')
  signUp(@Body({ schema: signUpRequestSchema }) body: SignUpRequest): Promise<SignUpResponse> {
    return this.auth.signUp(body);
  }

  @Post('sign-in')
  @HttpCode(HttpStatus.OK)
  signIn(@Body({ schema: signInRequestSchema }) body: SignInRequest): Promise<Tokens> {
    return this.auth.signIn(body);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle(sessionRateLimit)
  refresh(@Body({ schema: refreshTokenRequestSchema }) body: RefreshTokenRequest): Promise<Tokens> {
    return this.tokens.refresh(body.refreshToken);
  }

  @Post('sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle(sessionRateLimit)
  signOut(@Body({ schema: refreshTokenRequestSchema }) body: RefreshTokenRequest): Promise<void> {
    return this.tokens.revoke(body.refreshToken);
  }

  /** The same 204 whether the account exists or not, and whether an email went out. */
  @Post('resend-verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  resendVerification(
    @Body({ schema: resendVerificationRequestSchema }) body: ResendVerificationRequest,
  ): Promise<void> {
    return this.verification.resend(body.email);
  }

  /**
   * The link from the email, opened in a browser. Headers are set here, not with @Header:
   * those are applied before the pipes run, so a 422 from the query schema would go out as
   * JSON labelled text/html.
   */
  @Get('verify')
  async verify(
    @Query({ schema: verifyEmailQuerySchema }) query: VerifyEmailQuery,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    return sendPage(response, verifyPage(await this.verification.verify(query.token)));
  }

  /** The same 204 whether the account exists or not, and whether an email went out. */
  @Post('request-password-reset')
  @HttpCode(HttpStatus.NO_CONTENT)
  requestPasswordReset(
    @Body({ schema: requestPasswordResetRequestSchema }) body: RequestPasswordResetRequest,
  ): Promise<void> {
    return this.passwordReset.request(body.email);
  }

  /**
   * The link from the email: the form for a new password, or why the link doesn't work.
   * Opening it spends nothing, so a mail scanner that opens it first does no harm.
   */
  @Get('reset-password')
  async resetPasswordForm(
    @Query({ schema: resetPasswordQuerySchema }) query: ResetPasswordQuery,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    return sendPage(
      response,
      resetPasswordPage(query.token, await this.passwordReset.check(query.token)),
    );
  }

  /** The form of that page, sent by the browser: the result, or the form again with the problem. */
  @Post('reset-password')
  async resetPassword(
    @Body({ schema: resetPasswordFormSchema }) form: ResetPasswordForm,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    const outcome = await this.passwordReset.reset(form.token, form.password, form.passwordRepeat);
    return sendPage(response, resetPasswordPage(form.token, outcome));
  }
}

/** Sets the status and the headers of a link page and gives its HTML back to Nest. */
function sendPage(response: Response, page: HtmlPage): string {
  response.status(page.status).set(linkPageHeaders);
  return page.html;
}
