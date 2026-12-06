import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ConfigService } from '@nestjs/config';
import { count, eq, isNotNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser } from '../../test/users.js';
import { UsersService } from '../auth/users.service.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { activities, profiles, users } from '../db/schema.js';
import type { SeedAccountsFile } from './seed-accounts.js';
import { buildSeedPlan, defaultSeedSet } from './seed-plan.js';
import { SeedService } from './seed.service.js';

// The other two scenarios of the former seeder's tests (removed at stage 9), under the same
// names, on PGlite instead of a fake client of the old backend; and the file of passwords. Every test gets an empty database.
const fixture: unknown = JSON.parse(readFileSync(defaultSeedSet, 'utf8'));
const plan = buildSeedPlan(fixture, '2026-11-12');
const accountsFileName = 'unicore-starter-v1.accounts.json';

let client: PGlite;
let db: Db;
let dir: string;
let service: SeedService;

beforeEach(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
  dir = mkdtempSync(path.join(tmpdir(), 'unicore-seed-'));
  service = new SeedService(db, new ConfigService({ SEED_ACCOUNTS_DIR: dir }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await client.close();
  rmSync(dir, { recursive: true, force: true });
});

const accountsFile = () => path.join(dir, accountsFileName);
const readAccounts = () => JSON.parse(readFileSync(accountsFile(), 'utf8')) as SeedAccountsFile;

async function rows(table: typeof users | typeof profiles | typeof activities) {
  const [row] = await db.select({ value: count() }).from(table);
  return row.value;
}

async function activity(id: string) {
  const [row] = await db.select().from(activities).where(eq(activities.id, id));
  return row;
}

/** The message of the DomainError the promise rejects with. */
async function rejection(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DomainError);
  return (error as DomainError).message;
}

describe('cloud seed plan', () => {
  it('does not duplicate or overwrite data on rerun, refresh changes only seeded dates', async () => {
    expect((await service.seed(plan)).added).toEqual({
      users: 12,
      organizations: 4,
      activities: 16,
    });
    const first = plan.activities[0];
    await db
      .update(activities)
      .set({ title: 'Изменено в тесте' })
      .where(eq(activities.id, first.id));
    // An event of a real user, without a seed key.
    const host = await createUser(db);
    const [own] = await db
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

    const second = buildSeedPlan(fixture, '2027-01-01');
    const rerun = await service.seed(second);
    expect(rerun.added).toEqual({ users: 0, organizations: 0, activities: 0 });
    expect(rerun.refreshed).toBe(0);
    expect(await activity(first.id)).toMatchObject({
      startsAt: first.startsAt,
      title: 'Изменено в тесте',
    });

    const refresh = await service.seed(second, { refreshDates: true });
    expect(refresh.added).toEqual({ users: 0, organizations: 0, activities: 0 });
    expect(refresh.refreshed).toBe(16);
    expect(await activity(first.id)).toMatchObject({
      startsAt: second.activities[0].startsAt,
      title: 'Изменено в тесте',
    });
    expect((await activity(own.id)).startsAt).toEqual(new Date('2026-12-01T12:00:00Z'));
    expect(await rows(activities)).toBe(17);
  });

  it('refuses ownership collisions before any app table write', async () => {
    // An event under the id the set wants, but not the set's own.
    const host = await createUser(db);
    await db.insert(activities).values({
      id: plan.activities[0].id,
      hostId: host.id,
      title: 'Чужое событие',
      description: 'Событие с тем же id, но без метки набора',
      category: 'Общение',
      location: 'Главный корпус',
      startsAt: new Date('2026-12-01T12:00:00Z'),
      capacity: 4,
    });

    expect(await rejection(service.seed(plan))).toBe(
      `Конфликт с существующей записью activities: ${plan.activities[0].id} — сидер её не изменит`,
    );
    expect(await rows(users)).toBe(1);
    expect(await db.select().from(profiles).where(isNotNull(profiles.seedKey))).toEqual([]);
    expect(await rows(activities)).toBe(1);
    expect(existsSync(accountsFile())).toBe(false);
  });
});

describe('SeedService.seed', () => {
  it('refuses an account that already has an email of the set', async () => {
    const stranger = await createUser(db, { email: 'unicore.seed.sasha@example.com' });
    expect(await rejection(service.seed(plan))).toBe(
      `Конфликт с существующей записью users: ${stranger.id} — сидер её не изменит`,
    );
    expect(await rows(users)).toBe(1);
    expect(await rows(activities)).toBe(0);
    expect(existsSync(accountsFile())).toBe(false);
  });

  it('gives each account a random password, in the file only, and signs in with it', async () => {
    const report = await service.seed(plan);
    expect(report.accountsFile).toBe(path.resolve(accountsFile()));
    expect(report.unknownPasswords).toBe(0);
    const { namespace, accounts } = readAccounts();
    expect(namespace).toBe('unicore-starter-v1');
    expect(accounts.map(({ id, email, status }) => ({ id, email, status }))).toEqual(
      plan.users.map(({ id, email }) => ({ id, email, status: 'created' })),
    );
    expect(new Set(accounts.map((account) => account.password)).size).toBe(12);
    for (const account of accounts) expect(account.password).toMatch(/^[\w-]{24}$/);

    // Confirmed emails: the accounts sign in right away, as the former seeder's did.
    const auth = new UsersService(db);
    for (const account of accounts) {
      await expect(
        auth.authenticate({ email: account.email, password: account.password, portal: 'student' }),
      ).resolves.toEqual({ id: account.id, emailVerified: true });
    }

    await service.seed(plan);
    expect(readAccounts().accounts).toEqual(accounts);
  });

  it('keeps the passwords of a run that failed, and uses them on the next one', async () => {
    vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('Сбой базы'));
    await expect(service.seed(plan)).rejects.toThrow('Сбой базы');
    expect(await rows(users)).toBe(0);
    const pending = readAccounts().accounts;
    expect(pending).toHaveLength(12);
    expect(pending.every((account) => account.status === 'pending')).toBe(true);

    expect((await service.seed(plan)).added.users).toBe(12);
    const created = readAccounts().accounts;
    expect(created.map((account) => account.password)).toEqual(
      pending.map((account) => account.password),
    );
    expect(created.every((account) => account.status === 'created')).toBe(true);
    const [first] = created;
    await expect(
      new UsersService(db).authenticate({
        email: first.email,
        password: first.password,
        portal: 'student',
      }),
    ).resolves.toMatchObject({ id: first.id });
  });

  it('counts the accounts of the set whose passwords are not in the file', async () => {
    await service.seed(plan);
    rmSync(accountsFile());
    const report = await service.seed(plan);
    expect(report.added).toEqual({ users: 0, organizations: 0, activities: 0 });
    expect(report.unknownPasswords).toBe(12);
  });

  it('writes the profiles of the set as students with their seed keys', async () => {
    await service.seed(plan);
    const [sasha] = await db.select().from(profiles).where(eq(profiles.id, plan.users[0].id));
    expect(sasha).toMatchObject({
      accountKind: 'student',
      name: 'Александр Морозов',
      faculty: 'ИМИТ',
      course: '3',
      groupName: 'ПИ-231',
      interests: ['Учёба', 'Карьера'],
      theme: 'violet',
      seedKey: 'unicore-starter-v1:users:sasha',
    });
    const event = await activity(plan.activities[0].id);
    expect(event).toMatchObject({
      kind: 'event',
      organizationId: plan.organizations[0].id,
      tags: [],
      seedKey: plan.activities[0].seedKey,
    });
  });
});
