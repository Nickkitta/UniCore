import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, inArray, or } from 'drizzle-orm';
import { hashPassword } from '../auth/password.js';
import { DomainError } from '../common/domain-error.js';
import type { Env } from '../config/env.js';
import type { Db, Tx } from '../db/database.js';
import { activities, organizations, profiles, users } from '../db/schema.js';
import {
  readSeedAccounts,
  seedAccountsPath,
  seedPassword,
  writeSeedAccounts,
} from './seed-accounts.js';
import type { SeedPlan } from './seed-plan.js';

export interface SeedOptions {
  /** Also moves the dates of the set's events to those of the plan (seed:refresh). */
  refreshDates?: boolean;
}

export interface SeedReport {
  added: { users: number; organizations: number; activities: number };
  /** Events of the set whose date was set again; 0 without `refreshDates`. */
  refreshed: number;
  /** The file with the passwords of the set's accounts, absolute. */
  accountsFile: string;
  /** Accounts of the set that existed before and have no password in the file. */
  unknownPasswords: number;
}

/** A row the seeder found under one of its ids or seed keys that isn't the set's own. */
function conflict(table: string, id: string): DomainError {
  return new DomainError(
    'UNICORE_INVALID_INPUT',
    `Конфликт с существующей записью ${table}: ${id} — сидер её не изменит`,
  );
}

/** Rows found by id or seed key must be the set's own: the same id under the same key. */
function checkOwned(
  table: string,
  found: { id: string; seedKey: string | null }[],
  planned: { id: string; seedKey: string }[],
) {
  const expected = new Map(planned.map((row) => [row.id, row.seedKey]));
  for (const row of found) if (expected.get(row.id) !== row.seedKey) throw conflict(table, row.id);
}

/**
 * Refuses to adopt rows that aren't the set's own, before anything is written: an account
 * under a planned id or email, or a profile, organization or event under a planned id or seed
 * key, that doesn't match the plan. Returns the ids of the set's accounts that exist already.
 */
async function verifyOwnership(q: Db | Tx, plan: SeedPlan): Promise<Set<string>> {
  const existing = new Set<string>();
  if (plan.users.length > 0) {
    const planned = new Map(plan.users.map((user) => [user.id, user]));
    const accounts = await q
      .select({ id: users.id, email: users.email, seedKey: profiles.seedKey })
      .from(users)
      .leftJoin(profiles, eq(profiles.id, users.id))
      .where(
        or(
          inArray(users.id, [...planned.keys()]),
          inArray(
            users.email,
            plan.users.map((user) => user.email),
          ),
        ),
      );
    for (const account of accounts) {
      const user = planned.get(account.id);
      if (user?.email !== account.email || user.seedKey !== account.seedKey) {
        throw conflict('users', account.id);
      }
      existing.add(account.id);
    }
    const profileRows = await q
      .select({ id: profiles.id, seedKey: profiles.seedKey })
      .from(profiles)
      .where(
        inArray(
          profiles.seedKey,
          plan.users.map((user) => user.seedKey),
        ),
      );
    checkOwned('profiles', profileRows, plan.users);
  }
  if (plan.organizations.length > 0) {
    const found = await q
      .select({ id: organizations.id, seedKey: organizations.seedKey })
      .from(organizations)
      .where(
        or(
          inArray(
            organizations.id,
            plan.organizations.map((row) => row.id),
          ),
          inArray(
            organizations.seedKey,
            plan.organizations.map((row) => row.seedKey),
          ),
        ),
      );
    checkOwned('organizations', found, plan.organizations);
  }
  if (plan.activities.length > 0) {
    const found = await q
      .select({ id: activities.id, seedKey: activities.seedKey })
      .from(activities)
      .where(
        or(
          inArray(
            activities.id,
            plan.activities.map((row) => row.id),
          ),
          inArray(
            activities.seedKey,
            plan.activities.map((row) => row.seedKey),
          ),
        ),
      );
    checkOwned('activities', found, plan.activities);
  }
  return existing;
}

/**
 * Writes a seed set (src/seed/seed-plan.ts) into the database: the accounts with their
 * profiles, the organizations and the events. It adds only what is missing and never changes
 * or deletes anything else; `refreshDates` moves the dates of the set's events and nothing more.
 * The rows are the set's own, marked with `seed_key`; this is the only code that writes them,
 * so it writes `users`, `profiles`, `organizations` and `activities` itself.
 */
@Injectable()
export class SeedService {
  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Seeds the plan in one transaction: a conflict (see verifyOwnership) writes nothing and
   * throws UNICORE_INVALID_INPUT. New accounts get random passwords, saved to the set's file
   * before the transaction; their emails are confirmed, so they sign in right away.
   */
  async seed(plan: SeedPlan, options: SeedOptions = {}): Promise<SeedReport> {
    const existing = await verifyOwnership(this.db, plan);

    const accountsFile = seedAccountsPath(
      this.config.get('SEED_ACCOUNTS_DIR', { infer: true }),
      plan.namespace,
    );
    const journal = await readSeedAccounts(accountsFile, plan.namespace);
    const entryOf = (user: { id: string; email: string }) =>
      journal.accounts.find((account) => account.id === user.id && account.email === user.email);
    let journalChanged = false;
    const missing = plan.users.filter((user) => !existing.has(user.id));
    const passwords = new Map<string, string>();
    for (const user of missing) {
      let account = entryOf(user);
      if (!account) {
        // A stale entry under the id or the email would be ambiguous: the new one replaces it.
        journal.accounts = journal.accounts.filter(
          (entry) => entry.id !== user.id && entry.email !== user.email,
        );
        account = { id: user.id, email: user.email, password: seedPassword(), status: 'pending' };
        journal.accounts.push(account);
        journalChanged = true;
      }
      passwords.set(user.id, account.password);
    }
    // An earlier run committed but couldn't mark its accounts: they exist, so they were created.
    for (const user of plan.users) {
      const account = entryOf(user);
      if (existing.has(user.id) && account?.status === 'pending') {
        account.status = 'created';
        journalChanged = true;
      }
    }
    // The passwords are on disk before the accounts are in the database.
    if (journalChanged) await writeSeedAccounts(accountsFile, journal);

    // Hashing takes tens of milliseconds per account: done before the transaction.
    const hashes = new Map<string, string>();
    for (const [id, password] of passwords) hashes.set(id, await hashPassword(password));

    const now = new Date();
    const result = await this.db.transaction(async (tx) => {
      await verifyOwnership(tx, plan);
      const addedUsers =
        missing.length === 0
          ? []
          : await tx
              .insert(users)
              .values(
                missing.map((user) => ({
                  id: user.id,
                  email: user.email,
                  passwordHash: hashes.get(user.id) ?? '',
                  emailVerifiedAt: now,
                })),
              )
              .onConflictDoNothing()
              .returning({ id: users.id });
      if (plan.users.length > 0) {
        await tx
          .insert(profiles)
          .values(
            plan.users.map((user) => ({
              id: user.id,
              accountKind: 'student',
              name: user.name,
              faculty: user.faculty,
              course: user.course,
              groupName: user.groupName,
              bio: user.bio,
              interests: user.interests,
              theme: user.theme,
              seedKey: user.seedKey,
            })),
          )
          .onConflictDoNothing();
      }
      const addedOrganizations =
        plan.organizations.length === 0
          ? []
          : await tx
              .insert(organizations)
              .values(plan.organizations)
              .onConflictDoNothing()
              .returning({ id: organizations.id });
      const addedActivities =
        plan.activities.length === 0
          ? []
          : await tx
              .insert(activities)
              .values(plan.activities.map((activity) => ({ ...activity, kind: 'event', tags: [] })))
              .onConflictDoNothing()
              .returning({ id: activities.id });
      let refreshed = 0;
      if (options.refreshDates) {
        for (const activity of plan.activities) {
          const rows = await tx
            .update(activities)
            .set({ startsAt: activity.startsAt })
            .where(and(eq(activities.id, activity.id), eq(activities.seedKey, activity.seedKey)))
            .returning({ id: activities.id });
          refreshed += rows.length;
        }
      }
      return { addedUsers, addedOrganizations, addedActivities, refreshed };
    });

    const created = new Set(result.addedUsers.map((row) => row.id));
    if (created.size > 0) {
      for (const account of journal.accounts) {
        if (created.has(account.id)) account.status = 'created';
      }
      await writeSeedAccounts(accountsFile, journal);
    }

    return {
      added: {
        users: result.addedUsers.length,
        organizations: result.addedOrganizations.length,
        activities: result.addedActivities.length,
      },
      refreshed: result.refreshed,
      accountsFile,
      unknownPasswords: plan.users.filter((user) => existing.has(user.id) && !entryOf(user)).length,
    };
  }
}
