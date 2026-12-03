import { SetMetadata } from '@nestjs/common';

export const isPublicKey = 'unicore:public';

/**
 * A route open without an access token: the global AuthGuard lets it through and doesn't look
 * at the Authorization header at all. On a controller or on one handler. Every other route
 * needs `Authorization: Bearer <access token>`; test/auth-guard.e2e-spec.ts lists the open ones.
 */
export const Public = () => SetMetadata(isPublicKey, true);
