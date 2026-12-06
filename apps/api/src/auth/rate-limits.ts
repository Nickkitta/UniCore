import { type ExecutionContext, Injectable } from '@nestjs/common';
import {
  minutes,
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerModuleOptions,
} from '@nestjs/throttler';
import { errorMessages, normalizeEmail } from '@unicore/shared';
import type { Response } from 'express';

// Rate limits of /v1/auth/*: docs/backend-architecture.md, section 9. Two counters per route,
// each over a 5-minute window, and a block of the same length once a counter is over:
// - `ip`: by the client IP, which Express takes from X-Forwarded-For only when the request
//   comes from the proxy in TRUST_PROXY, so a forged header doesn't reset it. Generous,
//   since students on a campus Wi-Fi share one address;
// - `email`: by the email in the body, against guessing the password of one account from
//   many addresses. Routes without an email in the body (refresh, sign-out, verify) skip it.
// The counters live in the memory of the process: several instances would need Redis.

/** The window of every counter, and the block after it is exceeded. */
export const authRateWindowMs = minutes(5);

export const authRateLimits = {
  /**
   * Requests per IP to sign-in, sign-up, resend-verification, verify, request-password-reset and
   * reset-password (the page and its form).
   */
  ip: 30,
  /** Requests per IP to refresh and sign-out: every app refreshes its token each 15 minutes. */
  ipSession: 150,
  /** Requests per email to sign-in, sign-up, resend-verification and request-password-reset. */
  email: 5,
} as const;

/**
 * The email of a JSON body, normalized like the API does; undefined without one. Guards run
 * before the pipes, so the body is raw here: `A@x` and `a@x` must count as one email.
 */
export function emailFromBody(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || !('email' in body)) return undefined;
  const { email } = body;
  if (typeof email !== 'string') return undefined;
  return normalizeEmail(email) || undefined;
}

const requestBody = (context: ExecutionContext) =>
  context.switchToHttp().getRequest<{ body?: unknown }>().body;

export const authThrottlerOptions: ThrottlerModuleOptions = {
  throttlers: [
    // The default tracker: req.ip, IPv6 addresses grouped by their /64 subnet.
    { name: 'ip', ttl: authRateWindowMs, limit: authRateLimits.ip },
    {
      name: 'email',
      ttl: authRateWindowMs,
      limit: authRateLimits.email,
      skipIf: (context) => emailFromBody(requestBody(context)) === undefined,
      // skipIf has made sure there is one.
      getTracker: (req) => emailFromBody(req.body) ?? '',
    },
  ],
  // The text the app shows for the code, instead of "ThrottlerException: Too Many Requests".
  errorMessage: errorMessages.UNICORE_RATE_LIMIT,
  // No X-RateLimit-*-ip / -email headers; AuthThrottlerGuard sets a plain Retry-After.
  setHeaders: false,
};

/** Override of the limit of `ip` for refresh and sign-out: `@Throttle(sessionRateLimit)`. */
export const sessionRateLimit = {
  ip: { limit: authRateLimits.ipSession, ttl: authRateWindowMs },
};

/**
 * ThrottlerGuard for AuthController. The package names its headers after the counter
 * (`Retry-After-ip`), so they are off, and a 429 gets the standard `Retry-After` in seconds.
 */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  protected override async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const response = context.switchToHttp().getResponse<Response>();
    response.setHeader('Retry-After', String(Math.max(1, detail.timeToBlockExpire)));
    await super.throwThrottlingException(context, detail);
  }
}
