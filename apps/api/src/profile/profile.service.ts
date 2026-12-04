import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { ProfilePatch } from '@unicore/shared';
import { and, eq } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db, Tx } from '../db/database.js';
import { groups, profiles } from '../db/schema.js';

/**
 * The user's own profile and theme: the only writer of `profiles` after sign-up.
 * The schema has already trimmed the strings and checked their lengths and lists; this
 * service checks what depends on the account and on the list of groups.
 */
@Injectable()
export class ProfileService {
  constructor(@InjectDrizzle() private readonly db: Db) {}

  /**
   * Changes the fields present in the patch; the rest stay as they are. Fields that belong to
   * the other kind of account may only be empty: a partner has no institute, course or group,
   * a student no company. Throws UNICORE_INVALID_INPUT, UNICORE_INVALID_GROUP, and
   * UNICORE_AUTH_REQUIRED if the account was deleted while its access token is still valid.
   */
  async update(userId: string, patch: ProfilePatch): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Locked: two edits of one profile take turns, so the group check sees the latest pair.
      const [current] = await tx
        .select({
          accountKind: profiles.accountKind,
          faculty: profiles.faculty,
          groupName: profiles.groupName,
        })
        .from(profiles)
        .where(eq(profiles.id, userId))
        .for('update');
      if (!current) throw new DomainError('UNICORE_AUTH_REQUIRED');

      if (current.accountKind === 'partner') {
        assertEmpty(patch, ['faculty', 'course', 'group'], 'партнёра');
        if (patch.company === '') {
          throw new DomainError(
            'UNICORE_INVALID_INPUT',
            'company: у партнёра компания обязательна',
          );
        }
      } else {
        assertEmpty(patch, ['company', 'companyAbout'], 'студента');
        await assertGroup(tx, current, patch);
      }

      const values = columns(patch);
      if (Object.keys(values).length === 0) return;
      await tx.update(profiles).set(values).where(eq(profiles.id, userId));
    });
  }
}

/** Fields of the other kind of account: an empty string is fine, so a client can send them all. */
function assertEmpty(patch: ProfilePatch, fields: (keyof ProfilePatch)[], owner: string) {
  for (const field of fields) {
    const value = patch[field];
    if (value !== undefined && value !== '') {
      throw new DomainError(
        'UNICORE_INVALID_INPUT',
        `${field}: у ${owner} это поле должно быть пустым`,
      );
    }
  }
}

/**
 * The institute and group pair must be in `groups`, both empty, or unchanged: a pair removed
 * from the list later doesn't stop a student from editing the rest of the profile.
 */
async function assertGroup(
  tx: Tx,
  current: { faculty: string; groupName: string },
  patch: ProfilePatch,
) {
  const faculty = patch.faculty ?? current.faculty;
  const groupName = patch.group ?? current.groupName;
  if (faculty === current.faculty && groupName === current.groupName) return;
  if (faculty === '' && groupName === '') return;
  const found = await tx
    .select({ faculty: groups.faculty })
    .from(groups)
    .where(and(eq(groups.faculty, faculty), eq(groups.groupName, groupName)));
  if (found.length === 0) throw new DomainError('UNICORE_INVALID_GROUP');
}

/** The columns to set: the patch without its absent fields; interests without repeats. */
function columns(patch: ProfilePatch): Partial<typeof profiles.$inferInsert> {
  const values: Partial<typeof profiles.$inferInsert> = {
    name: patch.name,
    faculty: patch.faculty,
    course: patch.course,
    groupName: patch.group,
    bio: patch.bio,
    interests: patch.interests && [...new Set(patch.interests)],
    theme: patch.theme,
    company: patch.company,
    companyAbout: patch.companyAbout,
  };
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<typeof profiles.$inferInsert>;
}
