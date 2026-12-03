import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { admins } from '../db/schema.js';
import { AdminsService } from './admins.service.js';

let client: PGlite;
let db: Db;
let service: AdminsService;

// The service on its own, without Nest: an in-memory PGlite with the migrations applied.
beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
  service = new AdminsService(db);
});

afterAll(async () => {
  await client.close();
});

const adminRows = (userId: string) => db.select().from(admins).where(eq(admins.userId, userId));

/** The code of the DomainError the promise rejects with. */
async function errorCode(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DomainError);
  return (error as DomainError).code;
}

describe('AdminsService', () => {
  it('grants the admin role once', async () => {
    const user = await createUser(db);
    expect(await service.isAdmin(user.id)).toBe(false);

    expect(await service.grant(user.email)).toEqual({ email: user.email, changed: true });
    expect(await service.isAdmin(user.id)).toBe(true);
    const [row] = await adminRows(user.id);
    expect(row.grantedAt).toBeInstanceOf(Date);

    expect(await service.grant(user.email)).toEqual({ email: user.email, changed: false });
    expect(await adminRows(user.id)).toHaveLength(1);
  });

  it('revokes the admin role once', async () => {
    const user = await createUser(db, { admin: true });
    expect(await service.revoke(user.email)).toEqual({ email: user.email, changed: true });
    expect(await service.isAdmin(user.id)).toBe(false);
    expect(await service.revoke(user.email)).toEqual({ email: user.email, changed: false });
  });

  it('finds the user by an email with capitals and spaces', async () => {
    const user = await createUser(db, { email: 'admin@example.test' });
    expect(await service.grant('  Admin@Example.TEST ')).toEqual({
      email: 'admin@example.test',
      changed: true,
    });
    expect(await service.isAdmin(user.id)).toBe(true);
  });

  it('touches only the given user', async () => {
    const admin = await createUser(db, { admin: true });
    const other = await createUser(db);
    await service.grant(other.email);
    await service.revoke(other.email);
    expect(await service.isAdmin(admin.id)).toBe(true);
  });

  it('turns an unknown email away: UNICORE_NOT_FOUND, with the email in the message', async () => {
    const before = await db.select().from(admins);
    const grant = service.grant('nobody@example.test');
    await expect(grant).rejects.toThrow('Пользователь с почтой nobody@example.test не найден');
    expect(await errorCode(service.grant('nobody@example.test'))).toBe('UNICORE_NOT_FOUND');
    expect(await errorCode(service.revoke('Nobody@example.test'))).toBe('UNICORE_NOT_FOUND');
    expect(await db.select().from(admins)).toEqual(before);
  });
});
