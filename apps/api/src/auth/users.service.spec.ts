import { PGlite } from '@electric-sql/pglite';
import { verify } from '@node-rs/argon2';
import { errorStatus, personalDataConsentVersion as consentVersion } from '@unicore/shared';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser, testPassword } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { profiles, users } from '../db/schema.js';
import { dummyPasswordHash, verifyPassword } from './password.js';
import { UsersService } from './users.service.js';

// The real argon2 with a call counter: an unknown email must still cost a password check.
vi.mock('@node-rs/argon2', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@node-rs/argon2')>();
  return { ...actual, verify: vi.fn(actual.verify) };
});

let client: PGlite;
let db: Db;
let service: UsersService;

// The service on its own, without Nest: an in-memory PGlite with the migrations applied.
beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
  service = new UsersService(db);
});

afterAll(async () => {
  await client.close();
});

const password = 'correct horse';

const usersWithEmail = (email: string) => db.select().from(users).where(eq(users.email, email));

/** The code of the DomainError the promise rejects with. */
async function errorCode(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DomainError);
  return (error as DomainError).code;
}

describe('UsersService.create', () => {
  it('creates a student with a profile and keeps only a hash of the password', async () => {
    const { id, email } = await service.create({
      consentVersion,
      email: 'anya@example.test',
      password,
      name: 'Аня',
    });
    expect(email).toBe('anya@example.test');

    const [user] = await usersWithEmail(email);
    expect(user.id).toBe(id);
    expect(user.emailVerifiedAt).toBeNull();
    // The consent the person accepted at sign-up, with the time of acceptance.
    expect(user.consentVersion).toBe(consentVersion);
    expect(user.consentAcceptedAt).toBeInstanceOf(Date);
    expect(user.passwordHash).not.toContain(password);
    expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(user.passwordHash, password)).toBe(true);

    const [profile] = await db.select().from(profiles).where(eq(profiles.id, id));
    expect(profile).toMatchObject({ accountKind: 'student', name: 'Аня', company: '' });
  });

  it('treats `Test@Example.com ` and `test@example.com` as one account: UNICORE_EMAIL_TAKEN, 409', async () => {
    const first = await service.create({
      consentVersion,
      email: 'Test@Example.com ',
      password,
      name: 'Аня',
    });
    expect(first.email).toBe('test@example.com');

    const code = await errorCode(
      service.create({ consentVersion, email: 'test@example.com', password, name: 'Боря' }),
    );
    expect(code).toBe('UNICORE_EMAIL_TAKEN');
    expect(errorStatus[code]).toBe(409);
    expect(await usersWithEmail('test@example.com')).toHaveLength(1);
  });

  it('rejects a short password before writing anything: UNICORE_WEAK_PASSWORD, 422', async () => {
    const code = await errorCode(
      service.create({
        consentVersion,
        email: 'short@example.test',
        password: '1234567',
        name: 'Аня',
      }),
    );
    expect(code).toBe('UNICORE_WEAK_PASSWORD');
    expect(errorStatus[code]).toBe(422);
    expect(await usersWithEmail('short@example.test')).toEqual([]);
  });

  it('lets only one of two parallel sign-ups with one email through', async () => {
    const results = await Promise.allSettled([
      service.create({ consentVersion, email: 'race@example.test', password, name: 'Аня' }),
      service.create({ consentVersion, email: 'race@example.test', password, name: 'Боря' }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const reasons = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason as unknown] : [],
    );
    expect(reasons).toEqual([expect.objectContaining({ code: 'UNICORE_EMAIL_TAKEN' })]);
    expect(await usersWithEmail('race@example.test')).toHaveLength(1);
  });

  it('writes the user and the profile in one transaction', async () => {
    // A name the schema would reject breaks the profile CHECK: the user must not stay behind.
    await expect(
      service.create({
        consentVersion,
        email: 'long@example.test',
        password,
        name: 'я'.repeat(41),
      }),
    ).rejects.toThrow();
    expect(await usersWithEmail('long@example.test')).toEqual([]);
  });

  it('runs inTransaction in the same transaction: if it throws, there is no account', async () => {
    let seen: string | undefined;
    await expect(
      service.create(
        { consentVersion, email: 'hook@example.test', password, name: 'Аня' },
        async (tx, userId) => {
          seen = userId;
          const [user] = await tx.select().from(users).where(eq(users.id, userId));
          expect(user.email).toBe('hook@example.test');
          throw new Error('the link could not be stored');
        },
      ),
    ).rejects.toThrow('the link could not be stored');
    expect(seen).toBeDefined();
    expect(await usersWithEmail('hook@example.test')).toEqual([]);
  });
});

describe('UsersService.authenticate', () => {
  it('returns the id for the right password, whatever the case and spaces of the email', async () => {
    const user = await createUser(db, { email: 'anya.signin@example.test' });
    expect(
      await service.authenticate({
        email: ' Anya.SignIn@Example.TEST ',
        password: testPassword,
        portal: 'student',
      }),
    ).toEqual({ id: user.id, emailVerified: true });
  });

  it('answers a wrong password and an unknown email alike: UNICORE_INVALID_CREDENTIALS, 401', async () => {
    const user = await createUser(db);
    const wrongPassword = await errorCode(
      service.authenticate({ email: user.email, password: 'wrong-password', portal: 'student' }),
    );
    const unknownEmail = await errorCode(
      service.authenticate({
        email: 'nobody@example.test',
        password: testPassword,
        portal: 'student',
      }),
    );
    expect([wrongPassword, unknownEmail]).toEqual([
      'UNICORE_INVALID_CREDENTIALS',
      'UNICORE_INVALID_CREDENTIALS',
    ]);
    expect(errorStatus.UNICORE_INVALID_CREDENTIALS).toBe(401);
  });

  it('checks the password of an unknown email against the dummy hash', async () => {
    const dummy = await dummyPasswordHash();
    vi.mocked(verify).mockClear();
    await errorCode(
      service.authenticate({ email: 'ghost@example.test', password: 'guess', portal: 'student' }),
    );
    expect(verify).toHaveBeenCalledExactlyOnceWith(dummy, 'guess');
  });

  it('rejects an account of the other kind than the portal: UNICORE_WRONG_PORTAL, 403', async () => {
    const student = await createUser(db);
    const partner = await createUser(db, { kind: 'partner' });
    const asPartner = await errorCode(
      service.authenticate({ email: student.email, password: testPassword, portal: 'partner' }),
    );
    const asStudent = await errorCode(
      service.authenticate({ email: partner.email, password: testPassword, portal: 'student' }),
    );
    expect([asPartner, asStudent]).toEqual(['UNICORE_WRONG_PORTAL', 'UNICORE_WRONG_PORTAL']);
    expect(errorStatus.UNICORE_WRONG_PORTAL).toBe(403);
    expect(
      await service.authenticate({
        email: partner.email,
        password: testPassword,
        portal: 'partner',
      }),
    ).toEqual({ id: partner.id, emailVerified: true });
  });

  it('tells whether the email is confirmed and leaves the decision to the caller', async () => {
    const user = await createUser(db, { verified: false });
    expect(
      await service.authenticate({ email: user.email, password: testPassword, portal: 'student' }),
    ).toEqual({ id: user.id, emailVerified: false });
  });

  it('checks the password before the portal, so the kind of an account stays hidden', async () => {
    const student = await createUser(db);
    const code = await errorCode(
      service.authenticate({ email: student.email, password: 'wrong-password', portal: 'partner' }),
    );
    expect(code).toBe('UNICORE_INVALID_CREDENTIALS');
  });
});
