import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../common/current-user.decorator.js';
import { DomainError } from '../common/domain-error.js';
import { isPublicKey } from '../common/public.decorator.js';
import { TokensService } from './tokens.service.js';

/**
 * The token of `Authorization: Bearer <token>`; the scheme is case-insensitive (RFC 6750).
 * Anything else, a second word included, gives undefined.
 */
export function bearerToken(header: string | undefined): string | undefined {
  return /^\s*Bearer +(\S+)\s*$/i.exec(header ?? '')?.[1];
}

/**
 * The global guard (APP_GUARD in AuthModule): every route needs a valid access token unless
 * it is `@Public()`. Puts `{ userId }` on the request for `@CurrentUser()`. A missing or bad
 * token is 401 UNICORE_AUTH_REQUIRED. Guards run before the pipes, so a request without a
 * token gets 401 even with an invalid body; an unknown route has no guard and stays 404.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokensService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(isPublicKey, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest & { headers: { authorization?: string } }>();
    const token = bearerToken(request.headers.authorization);
    if (!token) throw new DomainError('UNICORE_AUTH_REQUIRED');
    // Throws UNICORE_AUTH_REQUIRED for a bad signature, an expired or malformed token.
    request.user = { userId: await this.tokens.verifyAccessToken(token) };
    return true;
  }
}
