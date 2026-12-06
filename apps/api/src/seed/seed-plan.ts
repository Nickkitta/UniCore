import { createHash } from 'node:crypto';
import path from 'node:path';
import { categories, normalizeEmail, starterGroups, themeIds } from '@unicore/shared';
import { DomainError } from '../common/domain-error.js';

// A seed set (apps/api/seed/*.json) turned into the rows the seeder writes, checked before any
// of them is written. The format is the one of the former seeder (removed at stage 9), and so
// are the ids: the same set gives the same rows the old database got.

/** The set the seed commands take when no `--file` is given. */
export const defaultSeedSet = path.join(import.meta.dirname, '../../seed/starter.json');

/** The local time of the dates in a set: Volgograd, UTC+3 all year. */
export const seedTimeZone = 'Europe/Volgograd';
const seedUtcOffset = '+03:00';

const categoryValues: readonly string[] = categories.filter((category) => category !== 'Все');
const themeValues: readonly string[] = themeIds;
const groupKeys = new Set(starterGroups.map(({ faculty, group }) => `${faculty}\n${group}`));

/** A stable UUID (version 5 layout over sha1) for a row of a set. */
export function seedId(namespace: string, type: string, key: string): string {
  const bytes = createHash('sha1').update(`${namespace}:${type}:${key}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface SeedUser {
  id: string;
  email: string;
  name: string;
  faculty: string;
  course: string;
  groupName: string;
  bio: string;
  interests: string[];
  theme: string;
  seedKey: string;
}

export interface SeedOrganization {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  seedKey: string;
}

export interface SeedActivity {
  id: string;
  hostId: string;
  organizationId: string | null;
  title: string;
  description: string;
  category: string;
  location: string;
  startsAt: Date;
  capacity: number;
  priceRub: number;
  latitude: number | null;
  longitude: number | null;
  seedKey: string;
}

export interface SeedPlan {
  namespace: string;
  users: SeedUser[];
  organizations: SeedOrganization[];
  activities: SeedActivity[];
}

/** A row of a set as it comes from JSON: nothing about it is known yet. */
type Row = Record<string, unknown> & { key: string };

/** A broken set: the message names the row. Commands print it without a stack. */
function invalid(message: string): never {
  throw new DomainError('UNICORE_INVALID_INPUT', message);
}

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) invalid(message);
}

/** A string from `min` (after trim) to `max` characters. */
function text(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && value.trim().length >= min && value.length <= max;
}

function indexRows(rows: unknown, kind: string): Map<string, Row> {
  ensure(Array.isArray(rows) && rows.length <= 200, `Неверный список: ${kind}`);
  const map = new Map<string, Row>();
  for (const row of rows as unknown[]) {
    const key = (row as Row | null)?.key;
    ensure(typeof key === 'string' && /^[a-z0-9-]{1,50}$/.test(key), `Неверный ключ: ${kind}`);
    ensure(!map.has(key), `Повторяющийся ключ ${kind}: ${key}`);
    map.set(key, row as Row);
  }
  return map;
}

/** Whether `value` is a real calendar date written as YYYY-MM-DD. */
export function isSeedDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Today in Volgograd as YYYY-MM-DD: the start date when none is given. */
export function seedToday(now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: seedTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Checks a set and builds its rows. Event dates are `startDate` plus `daysFromStart` days, at
 * `time` in Volgograd. Throws UNICORE_INVALID_INPUT with the first broken row.
 */
export function buildSeedPlan(fixture: unknown, startDate: string): SeedPlan {
  const set = (fixture ?? {}) as Record<string, unknown>;
  const ns = set.namespace;
  ensure(
    typeof ns === 'string' && /^unicore-[a-z0-9-]{1,40}$/.test(ns),
    'Неверное пространство имён набора',
  );
  ensure(isSeedDate(startDate), 'Дата должна быть в формате ГГГГ-ММ-ДД');
  const users = indexRows(set.users, 'users');
  const organizations = indexRows(set.organizations, 'organizations');
  const events = indexRows(set.events, 'events');
  const marker = (type: string, key: string) => `${ns}:${type}:${key}`;
  const id = (type: string, key: string) => seedId(ns, type, key);

  const emails = new Set<string>();
  const userRows = [...users.values()].map((u): SeedUser => {
    ensure(
      text(u.name, 1, 40) && typeof u.email === 'string' && /^[^\s@]+@example\.com$/.test(u.email),
      `Неверное имя или тестовая почта: ${u.key}`,
    );
    const email = normalizeEmail(u.email);
    ensure(!emails.has(email), `Повторяющаяся почта: ${u.email}`);
    emails.add(email);
    ensure(
      text(u.faculty, 0, 80) &&
        typeof u.course === 'string' &&
        /^[1-6]$/.test(u.course) &&
        text(u.group, 0, 20) &&
        text(u.bio, 0, 300),
      `Неверный профиль: ${u.key}`,
    );
    // The profile service checks the pair against the list of groups; so did a trigger of the former backend.
    ensure(
      (u.faculty === '' && u.group === '') || groupKeys.has(`${u.faculty}\n${u.group}`),
      `Группы нет в справочнике: ${u.key}`,
    );
    ensure(
      Array.isArray(u.interests) &&
        u.interests.every((c) => typeof c === 'string' && categoryValues.includes(c)) &&
        typeof u.theme === 'string' &&
        themeValues.includes(u.theme),
      `Неверные интересы или тема: ${u.key}`,
    );
    return {
      id: id('users', u.key),
      email,
      name: u.name,
      faculty: u.faculty,
      course: u.course,
      groupName: u.group,
      bio: u.bio,
      interests: u.interests as string[],
      theme: u.theme,
      seedKey: marker('users', u.key),
    };
  });

  const organizationRows = [...organizations.values()].map((o): SeedOrganization => {
    ensure(
      typeof o.owner === 'string' &&
        users.has(o.owner) &&
        text(o.name, 2, 80) &&
        text(o.description, 0, 500),
      `Неверная организация: ${o.key}`,
    );
    return {
      id: id('organizations', o.key),
      ownerId: id('users', o.owner),
      name: o.name,
      description: o.description,
      seedKey: marker('organizations', o.key),
    };
  });

  const activityRows = [...events.values()].map((e): SeedActivity => {
    ensure(
      typeof e.host === 'string' &&
        users.has(e.host) &&
        text(e.title, 5, 80) &&
        text(e.description, 15, 1500) &&
        text(e.location, 3, 120) &&
        typeof e.category === 'string' &&
        categoryValues.includes(e.category),
      `Неверное событие: ${e.key}`,
    );
    const organization = e.organization;
    ensure(
      !organization ||
        (typeof organization === 'string' && organizations.get(organization)?.owner === e.host),
      `Организатор не владеет сообществом: ${e.key}`,
    );
    ensure(
      Number.isInteger(e.capacity) &&
        (e.capacity as number) >= 2 &&
        (e.capacity as number) <= 100 &&
        Number.isInteger(e.priceRub) &&
        (e.priceRub as number) >= 0 &&
        (e.priceRub as number) <= 1000000,
      `Неверная вместимость или цена: ${e.key}`,
    );
    ensure(
      Number.isInteger(e.daysFromStart) &&
        (e.daysFromStart as number) >= 1 &&
        (e.daysFromStart as number) <= 365 &&
        typeof e.time === 'string' &&
        /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(e.time),
      `Неверная дата: ${e.key}`,
    );
    const point = e.coordinates as { latitude?: unknown; longitude?: unknown } | null | undefined;
    ensure(
      !point ||
        (typeof point.latitude === 'number' &&
          typeof point.longitude === 'number' &&
          Number.isFinite(point.latitude) &&
          Number.isFinite(point.longitude) &&
          Math.abs(point.latitude) <= 90 &&
          Math.abs(point.longitude) <= 180),
      `Неверная геометка: ${e.key}`,
    );
    const startsAt = new Date(`${startDate}T${e.time}:00${seedUtcOffset}`);
    startsAt.setUTCDate(startsAt.getUTCDate() + (e.daysFromStart as number));
    return {
      id: id('events', e.key),
      hostId: id('users', e.host),
      organizationId: organization ? id('organizations', organization as string) : null,
      title: e.title,
      description: e.description,
      category: e.category,
      location: e.location,
      startsAt,
      capacity: e.capacity as number,
      priceRub: e.priceRub as number,
      latitude: (point?.latitude as number | undefined) ?? null,
      longitude: (point?.longitude as number | undefined) ?? null,
      seedKey: marker('events', e.key),
    };
  });

  return {
    namespace: ns,
    users: userRows,
    organizations: organizationRows,
    activities: activityRows,
  };
}
