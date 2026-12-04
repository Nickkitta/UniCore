import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  type CreateActivityRequest,
  type CreateActivityResponse,
  eventTags,
  maxPhotosPerEvent,
} from '@unicore/shared';
import { and, count, eq, isNull } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db, Tx } from '../db/database.js';
import {
  activities,
  exclusions,
  organizations,
  participants,
  photos,
  profiles,
  saved,
} from '../db/schema.js';

/** At most this many tags on an event, all different and from `eventTags`. */
const maxTags = 4;

/**
 * Events: creation, joining and bookmarks. The schema has already
 * trimmed the strings and checked lengths, ranges, the category, the coordinates and the
 * badge; this service checks what depends on the user, the database and the clock.
 */
@Injectable()
export class ActivitiesService {
  constructor(@InjectDrizzle() private readonly db: Db) {}

  /**
   * Publishes an event of the user. A partner's event carries a badge and no community;
   * a student may publish on behalf of a community they own. The photos of `photoIds`, up to
   * five, must be the user's own uploads not attached yet; they are attached in that order.
   * Throws UNICORE_AUTH_REQUIRED (the account was deleted), UNICORE_FORBIDDEN,
   * UNICORE_INVALID_INPUT, UNICORE_ORGANIZATION_FORBIDDEN, UNICORE_INVALID_TAGS, UNICORE_PAST
   * and UNICORE_INVALID_PHOTOS; nothing is written then.
   */
  async create(
    userId: string,
    input: CreateActivityRequest,
    now = new Date(),
  ): Promise<CreateActivityResponse> {
    // One transaction: a photo that can't be attached takes the event back with it.
    return this.db.transaction(async (tx) => {
      const accountKind = await accountKindOf(tx, userId);
      const organizationId = input.organizationId ?? null;
      if (accountKind === 'partner') {
        if (!input.partnerBadge) {
          throw new DomainError(
            'UNICORE_INVALID_INPUT',
            'partnerBadge: у события партнёра бейдж обязателен',
          );
        }
        if (organizationId) throw new DomainError('UNICORE_ORGANIZATION_FORBIDDEN');
      } else {
        if (input.partnerBadge) {
          throw new DomainError('UNICORE_FORBIDDEN', 'Бейдж ставит только партнёр');
        }
        if (organizationId) await assertOwnOrganization(tx, organizationId, userId);
      }

      assertTags(input.tags);
      const startsAt = new Date(input.startsAt);
      if (startsAt <= now) throw new DomainError('UNICORE_PAST');
      // A photo has one place on one event, so a repeated id can't be attached twice.
      if (
        input.photoIds.length > maxPhotosPerEvent ||
        new Set(input.photoIds).size !== input.photoIds.length
      ) {
        throw new DomainError('UNICORE_INVALID_PHOTOS');
      }

      const [created] = await tx
        .insert(activities)
        .values({
          hostId: userId,
          organizationId,
          kind: 'event',
          title: input.title,
          description: input.description,
          category: input.category,
          startsAt,
          location: input.location,
          capacity: input.capacity,
          priceRub: input.priceRub,
          latitude: input.coordinates?.latitude ?? null,
          longitude: input.coordinates?.longitude ?? null,
          tags: input.tags,
          partnerBadge: input.partnerBadge ?? null,
        })
        .returning({ id: activities.id });
      await attachPhotos(tx, created.id, userId, input.photoIds);
      return { id: created.id };
    });
  }

  /**
   * Joins the event or leaves it; the request sets the wanted state, so a repeat changes
   * nothing. Leaving takes the cohost role too, and works after the start. Throws
   * UNICORE_AUTH_REQUIRED (the account was deleted), UNICORE_NOT_FOUND (no event, or the user
   * was removed from it), UNICORE_HOST, UNICORE_PARTNER_JOIN, UNICORE_PAST and UNICORE_FULL.
   */
  async setJoined(userId: string, activityId: string, joined: boolean, now = new Date()) {
    await this.db.transaction(async (tx) => {
      const accountKind = await accountKindOf(tx, userId);
      // Locked: concurrent joins of this event wait here, so counting the seats and taking
      // one happen as a single step (the concurrency test is 4.10).
      const [activity] = await tx
        .select({
          id: activities.id,
          hostId: activities.hostId,
          startsAt: activities.startsAt,
          capacity: activities.capacity,
        })
        .from(activities)
        .where(eq(activities.id, activityId))
        .for('update');
      if (!activity || (await isExcluded(tx, activityId, userId))) {
        throw new DomainError('UNICORE_NOT_FOUND');
      }
      if (activity.hostId === userId) throw new DomainError('UNICORE_HOST');

      const membership = and(
        eq(participants.activityId, activityId),
        eq(participants.userId, userId),
      );
      if (!joined) {
        // The cohost flag lives in this row and goes with it.
        await tx.delete(participants).where(membership);
        return;
      }

      if (accountKind === 'partner') throw new DomainError('UNICORE_PARTNER_JOIN');
      const [member] = await tx
        .select({ userId: participants.userId })
        .from(participants)
        .where(membership);
      if (member) return;
      if (activity.startsAt <= now) throw new DomainError('UNICORE_PAST');
      if ((await occupiedSeats(tx, activity)) >= activity.capacity) {
        throw new DomainError('UNICORE_FULL');
      }
      await tx.insert(participants).values({ activityId, userId }).onConflictDoNothing();
    });
  }

  /**
   * Bookmarks the event or takes the bookmark off; a repeat changes nothing. The host, a
   * partner and a started event are fine. Throws UNICORE_AUTH_REQUIRED (the account was
   * deleted) and UNICORE_NOT_FOUND (no event, or the user was removed from it).
   */
  async setSaved(userId: string, activityId: string, isSaved: boolean) {
    await this.db.transaction(async (tx) => {
      await accountKindOf(tx, userId);
      // A share lock: bookmarks don't wait for each other, but a removal from the event
      // (4.8) locks it FOR UPDATE, so a bookmark either sees the exclusion or ends before it
      // and is taken off by it.
      const [activity] = await tx
        .select({ id: activities.id })
        .from(activities)
        .where(eq(activities.id, activityId))
        .for('share');
      if (!activity || (await isExcluded(tx, activityId, userId))) {
        throw new DomainError('UNICORE_NOT_FOUND');
      }

      if (isSaved) {
        await tx.insert(saved).values({ activityId, userId }).onConflictDoNothing();
      } else {
        await tx
          .delete(saved)
          .where(and(eq(saved.activityId, activityId), eq(saved.userId, userId)));
      }
    });
  }
}

/** The kind of the user's account; no profile means the account was deleted after sign-in. */
async function accountKindOf(tx: Tx, userId: string) {
  const [profile] = await tx
    .select({ accountKind: profiles.accountKind })
    .from(profiles)
    .where(eq(profiles.id, userId));
  if (!profile) throw new DomainError('UNICORE_AUTH_REQUIRED');
  return profile.accountKind;
}

/**
 * Attaches the photos to the new event in the order of `photoIds`, as positions 0, 1, 2…
 * Each one must be the user's and not attached yet, else UNICORE_INVALID_PHOTOS, which rolls
 * the event back. One statement per photo: of two events created with one photo, the second
 * waits for the row lock, then Postgres checks `activity_id is null` again and the second
 * gets no row. Cleanup (5.5) deletes a photo under the same condition, so only one of them
 * gets it.
 */
async function attachPhotos(tx: Tx, activityId: string, userId: string, photoIds: string[]) {
  for (const [position, id] of photoIds.entries()) {
    const attached = await tx
      .update(photos)
      .set({ activityId, position })
      .where(and(eq(photos.id, id), eq(photos.ownerId, userId), isNull(photos.activityId)))
      .returning({ id: photos.id });
    if (attached.length === 0) throw new DomainError('UNICORE_INVALID_PHOTOS');
  }
}

/** Whether the user was removed from the event: then it doesn't exist for them. */
async function isExcluded(tx: Tx, activityId: string, userId: string) {
  const rows = await tx
    .select({ userId: exclusions.userId })
    .from(exclusions)
    .where(and(eq(exclusions.activityId, activityId), eq(exclusions.userId, userId)));
  return rows.length > 0;
}

/** Taken seats: one for a student host (a partner host takes none) plus the participants. */
async function occupiedSeats(tx: Tx, activity: { id: string; hostId: string }) {
  const [host] = await tx
    .select({ accountKind: profiles.accountKind })
    .from(profiles)
    .where(eq(profiles.id, activity.hostId));
  const [members] = await tx
    .select({ value: count() })
    .from(participants)
    .where(eq(participants.activityId, activity.id));
  return (host?.accountKind === 'partner' ? 0 : 1) + members.value;
}

/** Only the owner publishes on behalf of a community; a missing one is answered the same way. */
async function assertOwnOrganization(tx: Tx, organizationId: string, userId: string) {
  const [organization] = await tx
    .select({ ownerId: organizations.ownerId })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  if (organization?.ownerId !== userId) throw new DomainError('UNICORE_ORGANIZATION_FORBIDDEN');
}

/** Up to four different tags from `eventTags`, the same rule as `validateInvite` in the app. */
function assertTags(tags: string[]) {
  if (
    tags.length > maxTags ||
    new Set(tags).size !== tags.length ||
    tags.some((tag) => !eventTags.includes(tag))
  ) {
    throw new DomainError('UNICORE_INVALID_TAGS');
  }
}
