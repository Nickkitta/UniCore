import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { starterGroups } from '@unicore/shared';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { groups, profiles } from '../db/schema.js';
import { ProfileService } from './profile.service.js';

let client: PGlite;
let db: Db;
let service: ProfileService;

// The service on its own, without Nest: an in-memory PGlite with the migrations applied, the
// list of groups among them (6.3).
beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
  service = new ProfileService(db);
});

afterAll(async () => {
  await client.close();
});

async function profileOf(id: string) {
  const [row] = await db.select().from(profiles).where(eq(profiles.id, id));
  return row;
}

/** The code of the DomainError the promise rejects with. */
async function errorCode(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DomainError);
  return (error as DomainError).code;
}

describe('ProfileService.update for a student', () => {
  it('changes every field of the patch', async () => {
    const user = await createUser(db);
    await service.update(user.id, {
      name: 'Аня',
      faculty: 'ИМИТ',
      course: '2',
      group: 'ПИ-231',
      bio: 'Люблю хакатоны',
      interests: ['Спорт', 'Учёба'],
      theme: 'light',
    });
    expect(await profileOf(user.id)).toMatchObject({
      accountKind: 'student',
      name: 'Аня',
      faculty: 'ИМИТ',
      course: '2',
      groupName: 'ПИ-231',
      bio: 'Люблю хакатоны',
      interests: ['Спорт', 'Учёба'],
      theme: 'light',
      company: '',
      companyAbout: '',
    });
  });

  it('keeps the fields that are not in the patch', async () => {
    const user = await createUser(db, {
      profile: { faculty: 'ИМИТ', groupName: 'ПИ-231', course: '3', bio: 'Было' },
    });
    const before = await profileOf(user.id);
    await service.update(user.id, { theme: 'forest' });
    expect(await profileOf(user.id)).toEqual({ ...before, theme: 'forest' });

    await service.update(user.id, {});
    expect(await profileOf(user.id)).toEqual({ ...before, theme: 'forest' });
  });

  it('stores interests without repeats, in their order', async () => {
    const user = await createUser(db);
    await service.update(user.id, { interests: ['Спорт', 'Карьера', 'Спорт', 'Карьера'] });
    expect((await profileOf(user.id)).interests).toEqual(['Спорт', 'Карьера']);
    await service.update(user.id, { interests: [] });
    expect((await profileOf(user.id)).interests).toEqual([]);
  });

  it('accepts an institute and group pair from the list', async () => {
    const user = await createUser(db, { profile: { faculty: 'ИМИТ', groupName: 'ПИ-231' } });
    await service.update(user.id, { group: 'ПИ-241' });
    expect(await profileOf(user.id)).toMatchObject({ faculty: 'ИМИТ', groupName: 'ПИ-241' });
    await service.update(user.id, { faculty: 'ИЕН', group: 'БИО-231' });
    expect(await profileOf(user.id)).toMatchObject({ faculty: 'ИЕН', groupName: 'БИО-231' });
  });

  it('accepts every pair of the list the migrations fill in', async () => {
    const pairs = await db.select().from(groups);
    expect(pairs).toHaveLength(starterGroups.length);
    const user = await createUser(db);
    for (const { faculty, groupName } of pairs) {
      await service.update(user.id, { faculty, group: groupName });
      expect(await profileOf(user.id)).toMatchObject({ faculty, groupName });
    }
  });

  it('rejects a pair that is not in the list with UNICORE_INVALID_GROUP', async () => {
    const user = await createUser(db, { profile: { faculty: 'ИМИТ', groupName: 'ПИ-231' } });
    expect(await errorCode(service.update(user.id, { group: 'ПИ-999' }))).toBe(
      'UNICORE_INVALID_GROUP',
    );
    // The group of one institute with another institute.
    expect(await errorCode(service.update(user.id, { faculty: 'ИЕН' }))).toBe(
      'UNICORE_INVALID_GROUP',
    );
    // Half a pair.
    expect(await errorCode(service.update(user.id, { group: '' }))).toBe('UNICORE_INVALID_GROUP');
    expect(await profileOf(user.id)).toMatchObject({ faculty: 'ИМИТ', groupName: 'ПИ-231' });
  });

  it('rejects a group without an institute for a new student', async () => {
    const user = await createUser(db);
    expect(await errorCode(service.update(user.id, { group: 'ПИ-231' }))).toBe(
      'UNICORE_INVALID_GROUP',
    );
  });

  it('accepts an empty pair', async () => {
    const user = await createUser(db, { profile: { faculty: 'ИМИТ', groupName: 'ПИ-231' } });
    await service.update(user.id, { faculty: '', group: '' });
    expect(await profileOf(user.id)).toMatchObject({ faculty: '', groupName: '' });
  });

  it("doesn't check a pair that hasn't changed", async () => {
    // A pair no longer in the list must not stop the student from editing the rest.
    const user = await createUser(db, { profile: { faculty: 'ИМИТ', groupName: 'ПИ-181' } });
    await service.update(user.id, { name: 'Новое имя', faculty: 'ИМИТ', group: 'ПИ-181' });
    expect(await profileOf(user.id)).toMatchObject({ name: 'Новое имя', groupName: 'ПИ-181' });
  });

  it('rejects a company with UNICORE_INVALID_INPUT and accepts empty company fields', async () => {
    const user = await createUser(db);
    expect(await errorCode(service.update(user.id, { company: 'ООО Ромашка' }))).toBe(
      'UNICORE_INVALID_INPUT',
    );
    expect(await errorCode(service.update(user.id, { companyAbout: 'О компании' }))).toBe(
      'UNICORE_INVALID_INPUT',
    );
    await service.update(user.id, { name: 'Аня', company: '', companyAbout: '' });
    expect(await profileOf(user.id)).toMatchObject({ name: 'Аня', company: '', companyAbout: '' });
  });
});

describe('ProfileService.update for a partner', () => {
  it('changes the name, the bio and the company', async () => {
    const user = await createUser(db, { kind: 'partner' });
    await service.update(user.id, {
      name: 'Лена',
      bio: 'HR',
      company: 'Студия',
      companyAbout: 'Делаем игры',
      theme: 'forest',
    });
    expect(await profileOf(user.id)).toMatchObject({
      accountKind: 'partner',
      name: 'Лена',
      bio: 'HR',
      company: 'Студия',
      companyAbout: 'Делаем игры',
      theme: 'forest',
    });
  });

  it('rejects an institute, a course or a group with UNICORE_INVALID_INPUT', async () => {
    const user = await createUser(db, { kind: 'partner' });
    for (const patch of [{ faculty: 'ИМИТ' }, { course: '2' as const }, { group: 'ПИ-231' }]) {
      expect(await errorCode(service.update(user.id, patch)), JSON.stringify(patch)).toBe(
        'UNICORE_INVALID_INPUT',
      );
    }
    // Even a pair from the list.
    expect(await errorCode(service.update(user.id, { faculty: 'ИМИТ', group: 'ПИ-231' }))).toBe(
      'UNICORE_INVALID_INPUT',
    );
  });

  it('accepts empty student fields, so a client may send the whole profile', async () => {
    const user = await createUser(db, { kind: 'partner' });
    await service.update(user.id, { name: 'Лена', faculty: '', course: '', group: '' });
    expect(await profileOf(user.id)).toMatchObject({ name: 'Лена', faculty: '', groupName: '' });
  });

  it('requires a company', async () => {
    const user = await createUser(db, { kind: 'partner' });
    expect(await errorCode(service.update(user.id, { company: '' }))).toBe('UNICORE_INVALID_INPUT');
    expect((await profileOf(user.id)).company).toBe('Тестовая компания');
  });
});

describe('ProfileService.update', () => {
  it('changes only the profile of the user', async () => {
    const user = await createUser(db);
    const other = await createUser(db);
    const before = await profileOf(other.id);
    await service.update(user.id, { name: 'Только я', theme: 'light' });
    expect(await profileOf(other.id)).toEqual(before);
  });

  it('answers UNICORE_AUTH_REQUIRED for a deleted account', async () => {
    expect(await errorCode(service.update(randomUUID(), { name: 'Никто' }))).toBe(
      'UNICORE_AUTH_REQUIRED',
    );
  });
});
