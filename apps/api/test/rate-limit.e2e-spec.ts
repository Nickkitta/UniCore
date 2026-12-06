import { errorMessages, personalDataConsentVersion as consentVersion } from '@unicore/shared';
import type { Response } from 'supertest';
import { authRateLimits, authRateWindowMs } from '../src/auth/rate-limits.js';
import { createTestApp, type TestApp } from './app.js';
import { createUser, testPassword } from './users.js';

// Rate limits of /v1/auth/* with TRUST_PROXY=false, the default: X-Forwarded-For is ignored and
// every request counts against 127.0.0.1. Each test gets an app of its own: its own counters.
describe('rate limits of /v1/auth/*', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await t.close();
  });

  const post = (path: string, body: object, forwardedFor?: string) => {
    const req = t.http().post(`/v1/auth/${path}`);
    if (forwardedFor) req.set('X-Forwarded-For', forwardedFor);
    return req.send(body);
  };

  const signIn = (email: string, password = 'wrong-password', forwardedFor?: string) =>
    post('sign-in', { email, password, portal: 'student' }, forwardedFor);

  /** Sends the requests one by one and returns the statuses. */
  async function statuses(count: number, send: (i: number) => Promise<Response>) {
    const result: number[] = [];
    for (let i = 0; i < count; i++) result.push((await send(i)).status);
    return result;
  }

  function expectRateLimited(response: Response) {
    expect(response.status).toBe(429);
    expect(response.body).toEqual({
      error: { code: 'UNICORE_RATE_LIMIT', message: errorMessages.UNICORE_RATE_LIMIT },
    });
    const retryAfter = Number(response.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(authRateWindowMs / 1000);
  }

  it('turns away sign-ins to one email after the limit, even with the right password', async () => {
    const user = await createUser(t.db);
    expect(await statuses(authRateLimits.email, () => signIn(user.email))).toEqual(
      Array(authRateLimits.email).fill(401),
    );

    // The same email in another case is the same counter.
    expectRateLimited(await signIn(user.email.toUpperCase(), testPassword));
    // Another email from the same address is still let through.
    await signIn('other@example.test').expect(401);
  });

  it('lets the email sign in again once the window has passed', async () => {
    // The counters read Date.now(); only Date is faked, the real timers keep running.
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const user = await createUser(t.db);
    await statuses(authRateLimits.email, () => signIn(user.email));
    expectRateLimited(await signIn(user.email, testPassword));

    vi.setSystemTime(start + authRateWindowMs - 1000);
    expectRateLimited(await signIn(user.email, testPassword));

    vi.setSystemTime(start + authRateWindowMs + 1000);
    await signIn(user.email, testPassword).expect(200);
  });

  it('counts every email from one address, and a forged X-Forwarded-For does not help', async () => {
    const results = await statuses(authRateLimits.ip, (i) =>
      signIn(`guess-${i}@example.test`, 'wrong-password', `198.51.100.${i}`),
    );
    expect(results).toEqual(Array(authRateLimits.ip).fill(401));

    expectRateLimited(await signIn('one-more@example.test', 'wrong-password', '203.0.113.99'));
    // The limit is per route: refresh has a counter of its own.
    await post('refresh', { refreshToken: 'not-a-token' }).expect(401);
  });

  it('gives refresh and sign-out a higher limit per address', async () => {
    const refresh = () => post('refresh', { refreshToken: 'not-a-token' });
    const results = await statuses(authRateLimits.ipSession, refresh);
    expect(results).toEqual(Array(authRateLimits.ipSession).fill(401));
    expectRateLimited(await refresh());
  });

  it('limits sign-up, resend-verification and request-password-reset by email too', async () => {
    const signUp = () =>
      post('sign-up', {
        consentVersion,
        email: 'twice@example.test',
        password: 'correct horse',
        name: 'Аня',
      });
    const signUps = await statuses(authRateLimits.email, signUp);
    expect(signUps).toEqual([201, ...Array(authRateLimits.email - 1).fill(409)]);
    expectRateLimited(await signUp());

    const resend = () => post('resend-verification', { email: 'resend@example.test' });
    expect(await statuses(authRateLimits.email, resend)).toEqual(
      Array(authRateLimits.email).fill(204),
    );
    expectRateLimited(await resend());

    const reset = () => post('request-password-reset', { email: 'reset@example.test' });
    expect(await statuses(authRateLimits.email, reset)).toEqual(
      Array(authRateLimits.email).fill(204),
    );
    expectRateLimited(await reset());
  });

  it('leaves the routes outside /v1/auth alone', async () => {
    const results = await statuses(authRateLimits.ip + 10, () => t.http().get('/v1/health'));
    expect(results).toEqual(Array(authRateLimits.ip + 10).fill(200));
  });
});
