import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { errorMessages, idSchema } from '@unicore/shared';
import type { Test } from 'supertest';
import { z } from 'zod';
import { accessTokenKey, signAccessToken } from '../src/auth/access-token.js';
import { type AuthUser, CurrentUser } from '../src/common/current-user.decorator.js';
import { Public } from '../src/common/public.decorator.js';
import { createTestApp, type TestApp } from './app.js';
import { type AppRoute, listRoutes, routeParamValue } from './routes.js';
import { authHeader, createUser, type TestUser } from './users.js';

const itemSchema = z.object({ name: z.string().min(1) });

/** Protected routes of the shape stage 4 brings, until real ones exist; and an open one. */
@Controller('test-auth')
class ProbeController {
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return user;
  }

  @Post('items/:id')
  @HttpCode(200)
  create(
    @Param('id', { schema: idSchema }) id: string,
    @Body({ schema: itemSchema }) body: z.infer<typeof itemSchema>,
  ) {
    return { id, ...body };
  }

  @Public()
  @Get('open')
  open() {
    return { ok: true };
  }
}

/**
 * The open routes of the whole app. A new `@Public()` route fails the first test until it is
 * added here, so opening a route is always a deliberate change.
 */
const expectedOpenRoutes = [
  'GET /v1/health',
  'POST /v1/auth/sign-up',
  'POST /v1/auth/sign-in',
  'POST /v1/auth/refresh',
  'POST /v1/auth/sign-out',
  'POST /v1/auth/resend-verification',
  'GET /v1/auth/verify',
  // A forgotten password: the request, and the page with the form opened from the email.
  'POST /v1/auth/request-password-reset',
  'GET /v1/auth/reset-password',
  'POST /v1/auth/reset-password',
  // A photo by a signed link: the signature stands for the token.
  `GET /v1/files/${routeParamValue}`,
  // expo-updates in the APK asks without a token; the manifest is signed.
  'GET /v1/updates/manifest',
  // The update dialog; an outdated build may not be able to sign in.
  'GET /v1/app/version',
  // The consent and the privacy policy: read before sign-up, the policy published openly.
  'GET /v1/legal/consent',
  'GET /v1/legal/privacy',
  'GET /v1/test-auth/open',
];

describe('AuthGuard', () => {
  let t: TestApp;
  let routes: AppRoute[];
  let user: TestUser;

  beforeAll(async () => {
    t = await createTestApp({ controllers: [ProbeController] });
    routes = listRoutes(t.app);
    user = await createUser(t.db);
  });

  afterAll(async () => {
    await t.close();
  });

  const label = (route: AppRoute) => `${route.method} ${route.path}`;
  const protectedRoutes = () => routes.filter((route) => !route.isPublic);
  const send = (route: AppRoute): Test =>
    (t.http() as unknown as Record<string, (path: string) => Test>)[route.method.toLowerCase()](
      route.path,
    );
  const authRequired = {
    error: { code: 'UNICORE_AUTH_REQUIRED', message: errorMessages.UNICORE_AUTH_REQUIRED },
  };

  it('leaves open only the routes that are meant to be', () => {
    const open = routes.filter((route) => route.isPublic).map(label);
    expect(open.sort()).toEqual([...expectedOpenRoutes].sort());
  });

  it('answers 401 UNICORE_AUTH_REQUIRED on every other route without a token', async () => {
    expect(protectedRoutes().map(label)).toEqual(
      expect.arrayContaining([
        'GET /v1/test-auth/me',
        `POST /v1/test-auth/items/${routeParamValue}`,
      ]),
    );
    for (const route of protectedRoutes()) {
      const response = await send(route);
      expect(response.status, label(route)).toBe(401);
      expect(response.body, label(route)).toEqual(authRequired);
    }
  });

  it('runs before the pipes: no token is 401 even with an invalid id and body', async () => {
    const response = await t.http().post('/v1/test-auth/items/not-a-uuid').send({}).expect(401);
    expect(response.body).toEqual(authRequired);
  });

  it('lets a request with an access token through on every protected route', async () => {
    const header = await authHeader(user);
    for (const route of protectedRoutes()) {
      const response = await send(route).set(header);
      expect(response.status, label(route)).not.toBe(401);
    }

    const me = await t.http().get('/v1/test-auth/me').set(header).expect(200);
    expect(me.body).toEqual({ userId: user.id });
    // Past the guard, the pipe checks the body.
    const item = await t.http().post(`/v1/test-auth/items/${routeParamValue}`).set(header);
    expect(item.status).toBe(422);
  });

  it('takes the scheme in any case', async () => {
    const { Authorization } = await authHeader(user);
    const token = Authorization.replace(/^Bearer /, '');
    await t.http().get('/v1/test-auth/me').set('Authorization', `bearer ${token}`).expect(200);
  });

  it('turns away a header that is not a valid Bearer access token', async () => {
    const secret = process.env.JWT_SECRET ?? '';
    const otherSecret = await signAccessToken({
      key: accessTokenKey('another-secret-that-is-at-least-32-characters'),
      userId: user.id,
      ttlSeconds: 900,
    });
    const expired = await signAccessToken({
      key: accessTokenKey(secret),
      userId: user.id,
      ttlSeconds: 900,
      now: new Date(Date.now() - 60 * 60 * 1000),
    });
    const headers = [
      'Basic dXNlcjpwYXNz',
      'Bearer',
      'Bearer not-a-token',
      `Bearer ${otherSecret}`,
      `Bearer ${expired}`,
    ];

    for (const header of headers) {
      const response = await t.http().get('/v1/test-auth/me').set('Authorization', header);
      expect(response.status, header).toBe(401);
      expect(response.body, header).toEqual(authRequired);
    }
  });

  it('does not look at the token on open routes, and leaves unknown routes 404', async () => {
    const junk = { Authorization: 'Bearer junk' };
    await t.http().get('/v1/health').set(junk).expect(200);
    await t.http().get('/v1/test-auth/open').set(junk).expect(200);

    const unknown = await t.http().get('/v1/nope').expect(404);
    expect(unknown.body.error.code).toBe('UNICORE_NOT_FOUND');
  });
});
