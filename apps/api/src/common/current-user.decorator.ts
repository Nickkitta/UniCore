import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

/** Who sent the request, as AuthGuard found it in the access token. */
export interface AuthUser {
  userId: string;
}

/** A request that passed AuthGuard. */
export interface AuthenticatedRequest {
  user?: AuthUser;
}

/**
 * The user of the access token: `@CurrentUser() user: AuthUser`. Only on routes behind
 * AuthGuard; on a `@Public()` route there is no user, and the request fails with a 500.
 */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const { user } = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!user) throw new Error('@CurrentUser() on a route that AuthGuard does not protect');
  return user;
});
