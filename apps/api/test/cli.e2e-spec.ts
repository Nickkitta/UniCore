import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { adminGrant, adminRevoke } from '../src/cli/admin.commands.js';
import { type CliIo, type Command, runCommand } from '../src/cli/cli.js';
import { photosCleanup } from '../src/cli/photos.commands.js';
import { type Db, migrationsFolder } from '../src/db/database.js';
import { admins, photos } from '../src/db/schema.js';
import { unattachedPhotoTtlMs } from '../src/photos/photos.service.js';
import { DiskFileStorage } from '../src/storage/disk-file-storage.js';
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

// The photo files on disk, for photos:cleanup; the app creates the folder.
const photosDir = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const nodePath = await import('node:path');
  const parent = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'unicore-cli-photos-'));
  process.env.PHOTOS_DIR = nodePath.join(parent, 'photos');
  return process.env.PHOTOS_DIR;
});

afterAll(() => {
  rmSync(path.dirname(pgliteDir), { recursive: true, force: true });
  rmSync(path.dirname(photosDir), { recursive: true, force: true });
});

/** The first line of every command: which database it works on. */
const databaseLine = `База: PGlite in ${pgliteDir}`;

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
async function run<Input>(command: Command<Input>, args: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = { out: (line) => stdout.push(line), err: (line) => stderr.push(line) };
  const code = await runCommand(command, args, io);
  return { code, stdout, stderr };
}

// Each run boots the app and opens PGlite on disk: seconds, not milliseconds.
describe('admin:grant and admin:revoke', { timeout: 60_000 }, () => {
  let user: TestUser;

  beforeAll(async () => {
    user = await withDb((db) => createUser(db));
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

describe('photos:cleanup', { timeout: 60_000 }, () => {
  it('deletes the photos not attached for a day: the rows, and the files from the disk', async () => {
    const now = Date.now();
    const ids = await withDb(async (db) => {
      const user = await createUser(db);
      const photo = async (age: number) => {
        const [row] = await db
          .insert(photos)
          .values({ ownerId: user.id, sizeBytes: 3, createdAt: new Date(now - age) })
          .returning({ id: photos.id });
        return row.id;
      };
      return { old: await photo(unattachedPhotoTtlMs + 60_000), fresh: await photo(60_000) };
    });
    const disk = await DiskFileStorage.open(photosDir);
    for (const id of [ids.old, ids.fresh]) await disk.put(id, Buffer.from([0xff, 0xd8, 0xff]));

    expect(await run(photosCleanup, [])).toEqual({
      code: 0,
      stdout: [databaseLine, 'Удалено неприкреплённых фото: 1'],
      stderr: [],
    });
    expect(existsSync(path.join(photosDir, ids.old))).toBe(false);
    expect(existsSync(path.join(photosDir, ids.fresh))).toBe(true);
    const rows = await withDb((db) =>
      db
        .select({ id: photos.id })
        .from(photos)
        .where(inArray(photos.id, [ids.old, ids.fresh])),
    );
    expect(rows).toEqual([{ id: ids.fresh }]);

    const again = await run(photosCleanup, []);
    expect(again.stdout.at(-1)).toBe('Удалено неприкреплённых фото: 0');
  });

  it('takes no arguments: exit code 2 with the usage', async () => {
    expect(await run(photosCleanup, ['--all'])).toEqual({
      code: 2,
      stdout: [],
      stderr: [
        'Команда не принимает аргументов',
        'Использование: npm -w apps/api run photos:cleanup',
      ],
    });
  });
});
