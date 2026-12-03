import { authRateLimits } from '../src/auth/rate-limits.js';
import { createTestApp, type TestApp } from './app.js';

// Behind a proxy on the loopback address, as behind Caddy (TRUST_PROXY): Express takes the
// client IP from X-Forwarded-For, and every client gets a counter of its own. ConfigModule
// reads the environment when AppModule is imported, hence vi.hoisted.
vi.hoisted(() => {
  process.env.TRUST_PROXY = 'loopback';
});

describe('rate limits of /v1/auth/* with TRUST_PROXY=loopback', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  const signIn = (email: string, forwardedFor?: string) => {
    const req = t.http().post('/v1/auth/sign-in');
    if (forwardedFor) req.set('X-Forwarded-For', forwardedFor);
    return req.send({ email, password: 'wrong-password', portal: 'student' });
  };

  it('counts the clients the proxy forwards separately', async () => {
    for (let i = 0; i < authRateLimits.ip; i++) {
      await signIn(`guess-${i}@example.test`, '203.0.113.10').expect(401);
    }
    const blocked = await signIn('one-more@example.test', '203.0.113.10').expect(429);
    expect(blocked.body.error.code).toBe('UNICORE_RATE_LIMIT');

    // Another client behind the same proxy, and the proxy itself, still get through.
    await signIn('one-more@example.test', '203.0.113.11').expect(401);
    await signIn('one-more@example.test').expect(401);
  });
});
