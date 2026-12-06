import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { asc, count, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { accountDelete } from '../src/cli/account.commands.js';
import { adminGrant, adminRevoke } from '../src/cli/admin.commands.js';
import { type CliIo, type Command, type OfflineCommand, runCommand } from '../src/cli/cli.js';
import { photosCleanup } from '../src/cli/photos.commands.js';
import { seed, seedPreview, seedRefresh } from '../src/cli/seed.commands.js';
import { type Db, migrationsFolder } from '../src/db/database.js';
import { activities, admins, organizations, photos, profiles, users } from '../src/db/schema.js';
import type { SeedAccountsFile } from '../src/seed/seed-accounts.js';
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

// The passwords of seeded accounts, for the seed commands.
const seedDir = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const nodePath = await import('node:path');
  const parent = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'unicore-cli-seed-'));
  process.env.SEED_ACCOUNTS_DIR = nodePath.join(parent, 'seed');
  return process.env.SEED_ACCOUNTS_DIR;
});

afterAll(() => {
  rmSync(path.dirname(pgliteDir), { recursive: true, force: true });
  rmSync(path.dirname(photosDir), { recursive: true, force: true });
  rmSync(path.dirname(seedDir), { recursive: true, force: true });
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
async function run<Input>(command: Command<Input> | OfflineCommand<Input>, args: string[]) {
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

describe('account:delete', { timeout: 60_000 }, () => {
  it('deletes the account by email with its events and photo files, and says what went', async () => {
    const { user, photoId } = await withDb(async (db) => {
      const user = await createUser(db);
      const [event] = await db
        .insert(activities)
        .values({
          hostId: user.id,
          title: 'Вечер настолок',
          description: 'Играем в настольные игры и знакомимся',
          category: 'Общение',
          location: 'Корпус Г',
          startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          capacity: 6,
        })
        .returning({ id: activities.id });
      const [photo] = await db
        .insert(photos)
        .values({ ownerId: user.id, activityId: event.id, position: 0, sizeBytes: 3 })
        .returning({ id: photos.id });
      return { user, photoId: photo.id };
    });
    const disk = await DiskFileStorage.open(photosDir);
    await disk.put(photoId, Buffer.from([0xff, 0xd8, 0xff]));

    expect(await run(accountDelete, [user.email.toUpperCase()])).toEqual({
      code: 0,
      stdout: [databaseLine, `Удалён аккаунт ${user.email}: событий 1, сообщений 0, фото 1`],
      stderr: [],
    });
    expect(existsSync(path.join(photosDir, photoId))).toBe(false);
    const left = await withDb(async (db) => ({
      users: await db.select().from(users).where(eq(users.id, user.id)),
      events: await db.select().from(activities).where(eq(activities.hostId, user.id)),
    }));
    expect(left).toEqual({ users: [], events: [] });
  });

  it('deletes by id, as after a restore from a backup, and fails with exit code 1 when there is no such account', async () => {
    const user = await withDb((db) => createUser(db));
    const deleted = await run(accountDelete, ['--id', user.id.toUpperCase()]);
    expect(deleted.code).toBe(0);
    expect(deleted.stdout.at(-1)).toBe(`Удалён аккаунт ${user.id}: событий 0, сообщений 0, фото 0`);

    expect(await run(accountDelete, ['--id', user.id])).toEqual({
      code: 1,
      stdout: [databaseLine],
      stderr: [`Аккаунт ${user.id} не найден`],
    });
    expect(await run(accountDelete, ['nobody@example.test'])).toEqual({
      code: 1,
      stdout: [databaseLine],
      stderr: ['Аккаунт nobody@example.test не найден'],
    });
  });

  it.each([
    ['no arguments', [], 'Нужна ровно одна почта'],
    ['--id without an id', ['--id'], 'После --id нужен id аккаунта (UUID)'],
    ['--id with something else', ['--id', 'nobody'], 'После --id нужен id аккаунта (UUID)'],
  ])('prints the usage on %s without opening the database: exit code 2', async (_, args, error) => {
    expect(await run(accountDelete, args)).toEqual({
      code: 2,
      stdout: [],
      stderr: [
        error,
        'Использование: npm -w apps/api run account:delete -- <почта> | --id <id аккаунта>',
      ],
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

describe('seed, seed:refresh and seed:preview', { timeout: 120_000 }, () => {
  const accountsFile = () => path.resolve(seedDir, 'unicore-starter-v1.accounts.json');
  const summary = 'Набор unicore-starter-v1 — пользователей: 12, сообществ: 4, событий: 16';
  const usage = (script: string) =>
    `Использование: npm -w apps/api run ${script} -- [--file <набор.json>] [--start-date ГГГГ-ММ-ДД]`;

  const counts = () =>
    withDb(async (db) => {
      const rows = async (table: typeof users | typeof profiles | typeof organizations) =>
        (await db.select({ value: count() }).from(table))[0].value;
      const [events] = await db.select({ value: count() }).from(activities);
      return {
        users: await rows(users),
        profiles: await rows(profiles),
        organizations: await rows(organizations),
        activities: events.value,
      };
    });

  it('seed adds the set once: a second run adds nothing and no password is printed', async () => {
    const before = await counts();
    const first = await run(seed, ['--start-date', '2026-11-12']);
    expect(first).toEqual({
      code: 0,
      stdout: [
        databaseLine,
        summary,
        'Добавлено пользователей: 12, сообществ: 4, событий: 16',
        `Пароли аккаунтов набора: ${accountsFile()}`,
        'Существующие записи и чужие события не изменялись',
      ],
      stderr: [],
    });
    const after = await counts();
    expect(after).toEqual({
      users: before.users + 12,
      profiles: before.profiles + 12,
      organizations: before.organizations + 4,
      activities: before.activities + 16,
    });

    const second = await run(seed, ['--start-date', '2026-11-12']);
    expect(second.code).toBe(0);
    expect(second.stdout[2]).toBe('Добавлено пользователей: 0, сообществ: 0, событий: 0');
    expect(await counts()).toEqual(after);

    const { accounts } = JSON.parse(readFileSync(accountsFile(), 'utf8')) as SeedAccountsFile;
    expect(accounts).toHaveLength(12);
    const printed = [first, second].flatMap((result) => [...result.stdout, ...result.stderr]);
    for (const account of accounts) expect(printed.join('\n')).not.toContain(account.password);
  });

  it("seed:refresh moves only the dates of the set's events", async () => {
    expect((await run(seed, ['--start-date', '2026-11-12'])).code).toBe(0);
    // An event of a real user: refresh leaves it alone.
    const own = await withDb(async (db) => {
      const host = await createUser(db);
      const [row] = await db
        .insert(activities)
        .values({
          hostId: host.id,
          title: 'Личное событие',
          description: 'Событие, которое создал пользователь',
          category: 'Общение',
          location: 'Главный корпус',
          startsAt: new Date('2026-12-01T12:00:00Z'),
          capacity: 4,
        })
        .returning({ id: activities.id });
      return row.id;
    });
    const state = () =>
      withDb(async (db) => ({
        seeded: await db
          .select()
          .from(activities)
          .where(isNotNull(activities.seedKey))
          .orderBy(asc(activities.id)),
        others: await db
          .select()
          .from(activities)
          .where(isNull(activities.seedKey))
          .orderBy(asc(activities.id)),
        users: await db.select().from(users).orderBy(asc(users.id)),
        profiles: await db.select().from(profiles).orderBy(asc(profiles.id)),
        organizations: await db.select().from(organizations).orderBy(asc(organizations.id)),
      }));
    const before = await state();
    expect(before.others.map((row) => row.id)).toContain(own);

    const result = await run(seedRefresh, ['--start-date', '2027-01-01']);
    expect(result).toEqual({
      code: 0,
      stdout: [
        databaseLine,
        summary,
        'Добавлено пользователей: 0, сообществ: 0, событий: 0',
        'Обновлены даты событий набора: 16',
        `Пароли аккаунтов набора: ${accountsFile()}`,
        'Кроме дат событий набора, существующие записи не изменялись',
      ],
      stderr: [],
    });

    const after = await state();
    const withoutDate = (rows: (typeof before.seeded)[number][]) =>
      rows.map((row) => ({ ...row, startsAt: null }));
    expect(withoutDate(after.seeded)).toEqual(withoutDate(before.seeded));
    // From 2026-11-12 to 2027-01-01: 50 days later, every event of the set.
    after.seeded.forEach((row, i) => {
      expect(row.startsAt.getTime() - before.seeded[i].startsAt.getTime()).toBe(50 * 86_400_000);
    });
    expect({ ...after, seeded: [] }).toEqual({ ...before, seeded: [] });
  });

  it('seed:preview lists the events of the set without opening the database', async () => {
    const result = await run(seedPreview, ['--start-date', '2026-11-12']);
    expect(result.code).toBe(0);
    expect(result.stderr).toEqual([]);
    expect(result.stdout).not.toContain(databaseLine);
    expect(result.stdout).toHaveLength(18);
    expect(result.stdout[0]).toBe(summary);
    expect(result.stdout[1]).toBe(
      '2026-11-13 18:00 · бесплатно · мест: 20 · Вечер студенческих проектов',
    );
    expect(result.stdout.at(-1)).toBe('Предпросмотр: база не открывалась, ничего не записано');
  });

  it('fails with exit code 1 on a broken set and writes nothing', async () => {
    const file = path.join(path.dirname(seedDir), 'broken.json');
    writeFileSync(
      file,
      JSON.stringify({
        namespace: 'unicore-broken',
        users: [{ key: 'real', email: 'real@gmail.com', name: 'Настоящий' }],
        organizations: [],
        events: [],
      }),
    );
    const before = await counts();
    expect(await run(seed, ['--file', file])).toEqual({
      code: 1,
      stdout: [databaseLine],
      stderr: ['Неверное имя или тестовая почта: real'],
    });
    expect(await counts()).toEqual(before);
    expect(await run(seedPreview, ['--file', file])).toEqual({
      code: 1,
      stdout: [],
      stderr: ['Неверное имя или тестовая почта: real'],
    });
    expect(existsSync(path.resolve(seedDir, 'unicore-broken.accounts.json'))).toBe(false);
  });

  it.each([
    ['an impossible date', ['--start-date', '2026-13-01'], 'Дата должна быть в формате ГГГГ-ММ-ДД'],
    ['an unknown option', ['--dry-run'], 'Неизвестный параметр --dry-run'],
    ['an option without its value', ['--file'], 'Нет значения --file'],
  ])('prints the usage on %s without opening the database: exit code 2', async (_, args, error) => {
    expect(await run(seed, args)).toEqual({ code: 2, stdout: [], stderr: [error, usage('seed')] });
    expect(await run(seedPreview, args)).toEqual({
      code: 2,
      stdout: [],
      stderr: [error, usage('seed:preview')],
    });
  });
});
