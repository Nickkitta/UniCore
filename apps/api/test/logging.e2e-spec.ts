import { Writable } from 'node:stream';
import { Body, Controller, Get, HttpCode, Logger, Post } from '@nestjs/common';
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino';
import { DomainError } from '../src/common/domain-error.js';
import { loggerParams } from '../src/common/logger.params.js';
import { Public } from '../src/common/public.decorator.js';
import { createTestApp, type TestApp } from './app.js';

// This file builds a single app: nestjs-pino keeps one pino-http instance per process,
// made from the params of the first app, so a second app here would log to the same stream.

// Behind a proxy on the loopback address, as behind Caddy: the client address in the log comes
// from X-Forwarded-For. ConfigModule reads the environment when AppModule is imported.
vi.hoisted(() => {
  process.env.TRUST_PROXY = 'loopback';
});

// Open, so a made-up Authorization header reaches the log instead of a 401.
@Controller('test-logs')
@Public()
class ProbeController {
  private readonly logger = new Logger('Probe');

  /** Logs the body the way careless code would; the redaction paths must catch it. */
  @Post('echo')
  @HttpCode(204)
  echo(@Body() body: unknown) {
    this.logger.log({ body }, 'got a body');
  }

  @Get('full')
  full() {
    throw new DomainError('UNICORE_FULL');
  }

  @Get('crash')
  crash() {
    throw new Error('database exploded');
  }
}

type LogLine = {
  level: number;
  msg?: string;
  errorCode?: string;
  req?: {
    id: string;
    url: string;
    headers: Record<string, string>;
    query: Record<string, string>;
    remoteAddress?: string;
    remotePort?: number;
  };
  res?: { statusCode: number };
  err?: { message: string; stack: string };
  body?: Record<string, string>;
};

const secrets = [
  'ACCESS-SECRET',
  'SIG-SECRET',
  'TOKEN-SECRET',
  'PASS-SECRET',
  'REPEAT-SECRET',
  'REFRESH-SECRET',
];

describe('logging', () => {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(...chunk.toString().split('\n').filter(Boolean));
      callback();
    },
  });
  const parsed = () => lines.map((line) => JSON.parse(line) as LogLine);
  /** pino-http writes the line when the response is finished, maybe after supertest resolves. */
  const lineOf = (requestId: string) =>
    vi.waitFor(() => {
      const line = parsed().find((entry) => entry.req?.id === requestId && entry.res);
      if (!line) throw new Error(`no log line for request ${requestId}`);
      return line;
    });

  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({
      controllers: [ProbeController],
      override: (builder) =>
        builder.overrideProvider(PARAMS_PROVIDER_TOKEN).useValue(loggerParams('info', sink)),
    });
  });

  afterAll(async () => {
    await t.close();
  });

  const http = () => t.http();

  it('masks the token header, URL secrets and secret fields of logged objects', async () => {
    const response = await http()
      .post('/v1/test-logs/echo?exp=1&sig=SIG-SECRET&token=TOKEN-SECRET')
      .set('Authorization', 'Bearer ACCESS-SECRET')
      .send({
        email: 'a@example.com',
        password: 'PASS-SECRET',
        passwordRepeat: 'REPEAT-SECRET',
        refreshToken: 'REFRESH-SECRET',
      })
      .expect(204);
    const line = await lineOf(response.headers['x-request-id']);

    expect(line.level).toBe(30);
    expect(line.req?.headers.authorization).toBe('[Redacted]');
    expect(line.req?.url).toBe('/v1/test-logs/echo?exp=1&sig=[Redacted]&token=[Redacted]');
    expect(line.req?.query).toMatchObject({ exp: '1', sig: '[Redacted]', token: '[Redacted]' });

    const bodyLine = parsed().find((entry) => entry.msg === 'got a body');
    expect(bodyLine?.body).toEqual({
      email: 'a@example.com',
      password: '[Redacted]',
      passwordRepeat: '[Redacted]',
      refreshToken: '[Redacted]',
    });

    const log = lines.join('\n');
    for (const secret of secrets) expect(log).not.toContain(secret);
  });

  it('logs the client address the proxy forwards, not the address of the proxy', async () => {
    const forwarded = await http()
      .get('/v1/test-logs/full')
      .set('X-Forwarded-For', '203.0.113.7')
      .expect(409);
    const forwardedLine = await lineOf(forwarded.headers['x-request-id']);
    expect(forwardedLine.req?.remoteAddress).toBe('203.0.113.7');
    expect(forwardedLine.req).not.toHaveProperty('remotePort');

    const direct = await http().get('/v1/test-logs/full').expect(409);
    const directLine = await lineOf(direct.headers['x-request-id']);
    expect(directLine.req?.remoteAddress).toMatch(/^(::ffff:)?127\.0\.0\.1$|^::1$/);
  });

  it('does not log a successful health check, which the container calls every 5 seconds', async () => {
    const health = await http().get('/v1/health').expect(200);
    // Lines are written as responses finish: once the next one is there, the health one would be.
    const next = await http().get('/v1/test-logs/full').expect(409);
    await lineOf(next.headers['x-request-id']);
    expect(parsed().some((entry) => entry.req?.id === health.headers['x-request-id'])).toBe(false);
  });

  it('logs a business error as a warning with its code and without a stack', async () => {
    const response = await http().get('/v1/test-logs/full').expect(409);
    const line = await lineOf(response.headers['x-request-id']);
    expect(line).toMatchObject({ level: 40, errorCode: 'UNICORE_FULL', res: { statusCode: 409 } });
    expect(line.err).toBeUndefined();
  });

  it('keeps the stack of an unknown error in the log only', async () => {
    const response = await http().get('/v1/test-logs/crash').expect(500);
    expect(response.text).not.toContain('database exploded');

    const line = await lineOf(response.headers['x-request-id']);
    expect(line).toMatchObject({
      level: 50,
      errorCode: 'UNICORE_INTERNAL',
      res: { statusCode: 500 },
      err: { message: 'database exploded' },
    });
    expect(line.err?.stack).toMatch(/database exploded\n\s+at /);
  });
});
