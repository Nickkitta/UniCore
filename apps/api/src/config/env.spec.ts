import { envSchema } from './env.js';

const secrets = { JWT_SECRET: 'x'.repeat(32), FILES_SECRET: 'y'.repeat(32) };

describe('envSchema', () => {
  it('names a missing JWT_SECRET and FILES_SECRET', () => {
    const result = envSchema.safeParse({});
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual(
      expect.arrayContaining(['JWT_SECRET', 'FILES_SECRET']),
    );
  });

  it('rejects a short JWT_SECRET or FILES_SECRET', () => {
    expect(envSchema.safeParse({ ...secrets, JWT_SECRET: 'short' }).success).toBe(false);
    expect(envSchema.safeParse({ ...secrets, FILES_SECRET: 'short' }).success).toBe(false);
  });

  it('wants FILES_SECRET to differ from JWT_SECRET', () => {
    const result = envSchema.safeParse({ ...secrets, FILES_SECRET: secrets.JWT_SECRET });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ['FILES_SECRET'], message: 'must differ from JWT_SECRET' }),
    ]);
  });

  it('applies defaults', () => {
    expect(envSchema.parse({ ...secrets })).toEqual({
      PORT: 3000,
      ...secrets,
      ACCESS_TTL: 900,
      REFRESH_TTL: 2_592_000,
      CORS_ORIGINS: ['http://localhost:8081'],
      TRUST_PROXY: false,
      PGLITE_DIR: '.local/pgdata',
      PHOTOS_DIR: '.local/photos',
      SEED_ACCOUNTS_DIR: '.local/unicore-seed',
      RELEASES_DIR: '.local/releases',
      LOG_LEVEL: 'info',
      AUTH_REQUIRE_EMAIL_VERIFICATION: false,
      PUBLIC_BASE_URL: 'http://localhost:3000',
      MAIL_TRANSPORT: 'console',
    });
  });

  it('reads the email verification flag as true or false only', () => {
    const parse = (value: string) =>
      envSchema.safeParse({ ...secrets, AUTH_REQUIRE_EMAIL_VERIFICATION: value });
    expect(parse('true').data?.AUTH_REQUIRE_EMAIL_VERIFICATION).toBe(true);
    expect(parse('false').data?.AUTH_REQUIRE_EMAIL_VERIFICATION).toBe(false);
    expect(parse('yes').success).toBe(false);
  });

  it('takes the base of email links without a trailing slash', () => {
    const parse = (value: string) => envSchema.safeParse({ ...secrets, PUBLIC_BASE_URL: value });
    expect(parse('https://api.unicore.example/').data?.PUBLIC_BASE_URL).toBe(
      'https://api.unicore.example',
    );
    expect(parse('http://192.168.1.20:3000').data?.PUBLIC_BASE_URL).toBe(
      'http://192.168.1.20:3000',
    );
    expect(parse('ftp://unicore.example').success).toBe(false);
  });

  it('needs SMTP_URL and MAIL_FROM to send mail through SMTP', () => {
    const missing = envSchema.safeParse({ ...secrets, MAIL_TRANSPORT: 'smtp' });
    expect(missing.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
      'SMTP_URL',
      'MAIL_FROM',
    ]);

    const smtp = {
      ...secrets,
      MAIL_TRANSPORT: 'smtp',
      SMTP_URL: 'smtps://user:secret@smtp.example.com',
      MAIL_FROM: 'UniCore <no-reply@unicore.example>',
    };
    expect(envSchema.parse(smtp)).toMatchObject({
      SMTP_URL: smtp.SMTP_URL,
      MAIL_FROM: smtp.MAIL_FROM,
    });
    expect(envSchema.safeParse({ ...smtp, SMTP_URL: 'https://smtp.example.com' }).success).toBe(
      false,
    );
    // Empty values, as in .env.example, mean "not set".
    expect(envSchema.safeParse({ ...smtp, MAIL_FROM: '' }).success).toBe(false);
    const unset = envSchema.parse({ ...secrets, SMTP_URL: '', MAIL_FROM: '' });
    expect([unset.SMTP_URL, unset.MAIL_FROM]).toEqual([undefined, undefined]);
  });

  it('accepts only pino log levels', () => {
    expect(envSchema.parse({ ...secrets, LOG_LEVEL: 'silent' }).LOG_LEVEL).toBe('silent');
    expect(envSchema.safeParse({ ...secrets, LOG_LEVEL: 'verbose' }).success).toBe(false);
  });

  it('accepts only a Postgres DATABASE_URL', () => {
    const url = 'postgres://unicore:secret@localhost:5432/unicore';
    expect(envSchema.parse({ ...secrets, DATABASE_URL: url }).DATABASE_URL).toBe(url);
    expect(
      envSchema.safeParse({ ...secrets, DATABASE_URL: 'postgresql://localhost/unicore' }).success,
    ).toBe(true);
    expect(
      envSchema.safeParse({ ...secrets, DATABASE_URL: 'mysql://localhost/unicore' }).success,
    ).toBe(false);
    expect(envSchema.parse({ ...secrets, DATABASE_URL: '' }).DATABASE_URL).toBeUndefined();
  });

  it('parses the port and the list of origins', () => {
    const env = envSchema.parse({
      ...secrets,
      PORT: '4000',
      CORS_ORIGINS: ' http://localhost:8081 , https://unicore.example ,',
    });
    expect(env.PORT).toBe(4000);
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:8081', 'https://unicore.example']);
    // Production (deploy/docker-compose.prod.yml): no browser origin at all.
    expect(envSchema.parse({ ...secrets, CORS_ORIGINS: '' }).CORS_ORIGINS).toEqual([]);
  });

  it('passes the proxy address to Express and refuses a blanket true', () => {
    expect(envSchema.parse({ ...secrets, TRUST_PROXY: 'loopback' }).TRUST_PROXY).toBe('loopback');
    expect(envSchema.safeParse({ ...secrets, TRUST_PROXY: 'true' }).success).toBe(false);
  });

  it('turns token lifetimes into seconds', () => {
    const env = envSchema.parse({ ...secrets, ACCESS_TTL: '60s', REFRESH_TTL: '12h' });
    expect(env.ACCESS_TTL).toBe(60);
    expect(env.REFRESH_TTL).toBe(43_200);
    expect(envSchema.parse({ ...secrets, ACCESS_TTL: '900' }).ACCESS_TTL).toBe(900);
  });

  it('parses again what ConfigModule writes back to process.env', () => {
    // ConfigModule copies parsed strings, numbers and booleans into process.env; a second
    // parse (the tests' authHeader, another app in the same process) must give the same values.
    const first = envSchema.parse({ ...secrets });
    const written = Object.fromEntries(
      Object.entries(first)
        .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
        .map(([key, value]) => [key, String(value)]),
    );
    expect(envSchema.parse(written)).toEqual(first);
  });

  it.each(['0', '0m', 'abc', '1w', '15 m', '-5m', '1.5h', ''])(
    'names ACCESS_TTL when it is %j',
    (value) => {
      const result = envSchema.safeParse({ ...secrets, ACCESS_TTL: value });
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['ACCESS_TTL']);
    },
  );
});
