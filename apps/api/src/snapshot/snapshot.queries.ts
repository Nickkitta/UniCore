import { and, asc, desc, eq, exists, inArray, notExists, sql } from 'drizzle-orm';
import type { Tx } from '../db/database.js';
import {
  activities,
  admins,
  exclusions,
  groups,
  organizations,
  participants,
  photos,
  profiles,
  saved,
  users,
} from '../db/schema.js';

// The reads of GET /v1/snapshot. Each takes the transaction of the snapshot, so the lists and
// the counts agree with each other. The module only reads these tables, never writes them.

/** The user's own profile with the email and the admin role; undefined for a deleted account. */
export async function ownProfile(tx: Tx, userId: string) {
  const [profile] = await tx
    .select({
      id: profiles.id,
      accountKind: profiles.accountKind,
      name: profiles.name,
      email: users.email,
      faculty: profiles.faculty,
      course: profiles.course,
      groupName: profiles.groupName,
      bio: profiles.bio,
      interests: profiles.interests,
      theme: profiles.theme,
      company: profiles.company,
      companyAbout: profiles.companyAbout,
      isAdmin: exists(
        tx.select({ userId: admins.userId }).from(admins).where(eq(admins.userId, profiles.id)),
      ).mapWith(Boolean),
    })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.id))
    .where(eq(profiles.id, userId));
  return profile;
}

/** The whole list of institute and group pairs, for the profile form. */
export function allGroups(tx: Tx) {
  return tx
    .select({ faculty: groups.faculty, group: groups.groupName })
    .from(groups)
    .orderBy(asc(groups.faculty), asc(groups.groupName));
}

/** The communities the user owns and may publish on behalf of. */
export function ownOrganizations(tx: Tx, userId: string) {
  return tx
    .select({
      id: organizations.id,
      name: organizations.name,
      description: organizations.description,
    })
    .from(organizations)
    .where(eq(organizations.ownerId, userId))
    .orderBy(asc(organizations.name), asc(organizations.id));
}

/**
 * Every event but those the user was removed from, newest first, with its host and community
 * in one query. `otherMembers` counts the participants other than the user: the app adds the
 * user's own seat from `joinedIds`.
 */
export function visibleActivities(tx: Tx, userId: string) {
  return tx
    .select({
      id: activities.id,
      kind: activities.kind,
      title: activities.title,
      description: activities.description,
      category: activities.category,
      startsAt: activities.startsAt,
      location: activities.location,
      capacity: activities.capacity,
      priceRub: activities.priceRub,
      latitude: activities.latitude,
      longitude: activities.longitude,
      tags: activities.tags,
      featured: activities.featured,
      partnerBadge: activities.partnerBadge,
      organizationId: activities.organizationId,
      organizationName: organizations.name,
      hostId: activities.hostId,
      hostName: profiles.name,
      hostKind: profiles.accountKind,
      hostFaculty: profiles.faculty,
      hostCourse: profiles.course,
      hostCompany: profiles.company,
      hostCompanyAbout: profiles.companyAbout,
      otherMembers: sql<number>`(
        select count(*) from ${participants}
        where ${participants.activityId} = ${activities.id} and ${participants.userId} <> ${userId}
      )`.mapWith(Number),
    })
    .from(activities)
    .innerJoin(profiles, eq(profiles.id, activities.hostId))
    .leftJoin(organizations, eq(organizations.id, activities.organizationId))
    .where(
      notExists(
        tx
          .select({ userId: exclusions.userId })
          .from(exclusions)
          .where(and(eq(exclusions.activityId, activities.id), eq(exclusions.userId, userId))),
      ),
    )
    .orderBy(desc(activities.createdAt), asc(activities.id));
}

/**
 * The photos of the given events, each event's in their order: a map from the event's id to
 * the ids of its photos. Nothing to read for no events.
 */
export async function activityPhotos(tx: Tx, activityIds: string[]) {
  const byActivity = new Map<string, string[]>();
  if (activityIds.length === 0) return byActivity;
  const rows = await tx
    .select({ id: photos.id, activityId: photos.activityId })
    .from(photos)
    .where(inArray(photos.activityId, activityIds))
    .orderBy(asc(photos.activityId), asc(photos.position));
  for (const row of rows) {
    // The filter has excluded the photos not attached.
    const activityId = row.activityId as string;
    byActivity.set(activityId, [...(byActivity.get(activityId) ?? []), row.id]);
  }
  return byActivity;
}

/** Ids of the events the user joined. */
export async function joinedIds(tx: Tx, userId: string) {
  const rows = await tx
    .select({ id: participants.activityId })
    .from(participants)
    .where(eq(participants.userId, userId))
    .orderBy(asc(participants.activityId));
  return rows.map((row) => row.id);
}

/** Ids of the events the user bookmarked. */
export async function savedIds(tx: Tx, userId: string) {
  const rows = await tx
    .select({ id: saved.activityId })
    .from(saved)
    .where(eq(saved.userId, userId))
    .orderBy(asc(saved.activityId));
  return rows.map((row) => row.id);
}
