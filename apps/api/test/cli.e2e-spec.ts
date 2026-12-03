import { rmSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { adminGrant, adminRevoke } from '../src/cli/admin.commands.js';
import { type CliIo, type Command, runCommand } from '../src/cli/cli.js';
import { type Db, migrationsFolder } from '../src/db/database.js';
import { admins } from '../src/db/schema.js';
import { createUser, type TestUser } from './users.js';

// The commands as the terminal runs them: runCommand starts AppModule without HTTP. Every run
// opens the same PGlite folder on disk, one after another, like separate processes would;
// ConfigModule reads PGLITE_DIR when AppModule is imported, hence vi.hoisted.
const pgliteDir = await vi.hoisted(async () => {
  // Static imports are not evaluated yet when vi.hoisted runs.
  const fs = await import('node:fs');
  const os = await import('node:os');
  const nodePath = await import('node:path');
  const dir = nodePath.join(fs.mkdtempSync(nodePath.join(os.tmpdir(), 'unicore-cli-')), 'pgdata');
  process.env.PGLITE_DIR = dir;
  return dir;
});

/** Opens the folder between runs of a command: PGlite allows one client at a time. */
async function withDb<T>(use: (db: Db) => Promise<T>): Promise<T> {
  const client = await PGlite.create(pgliteDir);
  try {
    const db = drizzle({ client });
    await migrate(db, { migrationsFolder });
    return await use(db);
  } finally {
    await client.close();
  }
}

const isAdmin = (userId: string) =>
  withDb(async (db) => {
    const rows = await db.select().from(admins).where(eq(admins.userId, userId));
    return rows.length > 0;
  });

/** Runs a command and collects what it printed. */
async function run(command: Command<string>, args: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = { out: (line) => stdout.push(line), err: (line) => stderr.push(line) };
  const code = await runCommand(command, args, io);
  return { code, stdout, stderr };
}

// Each run boots the app and opens PGlite on disk: seconds, not milliseconds.
describe('admin:grant and admin:revoke', { timeout: 60_000 }, () => {
  const databaseLine = `База: PGlite in ${pgliteDir}`;
  let user: TestUser;

  beforeAll(async () => {
    user = await withDb((db) => createUser(db));
  });

  afterAll(() => {
    rmSync(path.dirname(pgliteDir), { recursive: true, force: true });
  });

  it('admin:grant makes the user an administrator, and says so when it already is one', async () => {
    const granted = await run(adminGrant, [` ${user.email.toUpperCase()} `]);
    expect(granted).toEqual({
      code: 0,
      stdout: [databaseLine, `${user.email} теперь администратор`],
      stderr: [],
    });
    expect(await isAdmin(user.id)).toBe(true);

    const again = await run(adminGrant, [user.email]);
    expect(again.code).toBe(0);
    expect(again.stdout.at(-1)).toBe(`${user.email} уже администратор`);
    expect(await isAdmin(user.id)).toBe(true);
  });

  it('admin:revoke takes the role away, and says so when there is none', async () => {
    const admin = await withDb((db) => createUser(db, { admin: true }));

    const revoked = await run(adminRevoke, [admin.email]);
    expect(revoked).toEqual({
      code: 0,
      stdout: [databaseLine, `${admin.email} больше не администратор`],
      stderr: [],
    });
    expect(await isAdmin(admin.id)).toBe(false);

    const again = await run(adminRevoke, [admin.email]);
    expect(again.code).toBe(0);
    expect(again.stdout.at(-1)).toBe(`${admin.email} и так не администратор`);
  });

  it('fails with exit code 1 on an unknown email', async () => {
    for (const command of [adminGrant, adminRevoke]) {
      const result = await run(command, ['nobody@example.test']);
      expect(result).toEqual({
        code: 1,
        stdout: [databaseLine],
        stderr: ['Пользователь с почтой nobody@example.test не найден'],
      });
    }
  });

  it.each([
    ['no email', [], 'Нужна ровно одна почта'],
    ['two emails', ['a@example.test', 'b@example.test'], 'Нужна ровно одна почта'],
    ['a malformed email', ['not-an-email'], 'Неверная почта: not-an-email'],
  ])('prints the usage on %s without opening the database: exit code 2', async (_, args, error) => {
    const result = await run(adminGrant, args);
    expect(result).toEqual({
      code: 2,
      stdout: [],
      stderr: [error, 'Использование: npm -w apps/api run admin:grant -- <почта>'],
    });
  });
});
