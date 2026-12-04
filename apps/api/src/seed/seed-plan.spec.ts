import { readFileSync } from 'node:fs';
import { DomainError } from '../common/domain-error.js';
import { buildSeedPlan, defaultSeedSet, isSeedDate, seedId, seedToday } from './seed-plan.js';

// Two of the four scenarios of tests/seeder.test.mjs (the Supabase seeder), under the same
// names; the other two write to the database: seed.service.spec.ts.
const fixture = JSON.parse(readFileSync(defaultSeedSet, 'utf8')) as {
  users: Record<string, unknown>[];
  events: Record<string, unknown>[];
};

/** The message of the DomainError the call throws. */
function rejection(build: () => unknown) {
  try {
    build();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe('UNICORE_INVALID_INPUT');
    return (error as DomainError).message;
  }
  throw new Error('The set was accepted');
}

describe('cloud seed plan', () => {
  it('builds linked records with stable IDs and dates relative to Volgograd', () => {
    const a = buildSeedPlan(fixture, '2026-11-12');
    const b = buildSeedPlan(fixture, '2027-01-01');
    expect(a.users).toHaveLength(12);
    expect(a.organizations).toHaveLength(4);
    expect(a.activities).toHaveLength(16);
    expect(a.activities.map((x) => x.id)).toEqual(b.activities.map((x) => x.id));
    expect(a.activities[0].startsAt.toISOString()).toBe('2026-11-13T15:00:00.000Z');
    expect(a.organizations[0].ownerId).toBe(a.users[0].id);
    expect(a.activities[0].organizationId).toBe(a.organizations[0].id);
  });

  it('rejects invalid relationships, duplicates and unsafe seed email domains', () => {
    const wrong = structuredClone(fixture);
    wrong.events[0].host = 'anna';
    expect(rejection(() => buildSeedPlan(wrong, '2026-11-12'))).toContain('не владеет');
    const duplicate = structuredClone(fixture);
    duplicate.users.push(duplicate.users[0]);
    expect(rejection(() => buildSeedPlan(duplicate, '2026-11-12'))).toContain('Повторяющийся ключ');
    const email = structuredClone(fixture);
    email.users[0].email = 'real@gmail.com';
    expect(rejection(() => buildSeedPlan(email, '2026-11-12'))).toContain('тестовая почта');
  });
});

describe('buildSeedPlan', () => {
  it('keeps the ids of the Supabase seeder', () => {
    // The ids scripts/seed-core.mjs gives the starter set: the same rows in either database.
    const plan = buildSeedPlan(fixture, '2026-11-12');
    expect(plan.users[0].id).toBe('02254ac2-dd6a-5bc2-8c00-901b0215d320');
    expect(plan.activities[0].id).toBe('82c058c4-57e6-5365-b204-15802b0d6a4c');
    expect(plan.users[0].id).toBe(seedId('unicore-starter-v1', 'users', 'sasha'));
    expect(plan.users[0].seedKey).toBe('unicore-starter-v1:users:sasha');
    expect(seedId('unicore-starter-v1', 'users', 'sasha')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('rejects a group that is not in the list, as the Supabase trigger did', () => {
    const set = structuredClone(fixture);
    set.users[0].group = 'ПИ-999';
    expect(rejection(() => buildSeedPlan(set, '2026-11-12'))).toBe(
      'Группы нет в справочнике: sasha',
    );
  });

  it('rejects a start date that is not a real YYYY-MM-DD day', () => {
    for (const date of ['2026-13-01', '2026-02-30', '12.11.2026']) {
      expect(rejection(() => buildSeedPlan(fixture, date))).toBe(
        'Дата должна быть в формате ГГГГ-ММ-ДД',
      );
    }
    expect(isSeedDate('2028-02-29')).toBe(true);
  });

  it('takes today in Volgograd as the start date', () => {
    // 22:30 UTC is already the next day at UTC+3.
    expect(seedToday(new Date('2026-12-05T22:30:00Z'))).toBe('2026-12-06');
    expect(seedToday(new Date('2026-12-05T20:30:00Z'))).toBe('2026-12-05');
  });
});
