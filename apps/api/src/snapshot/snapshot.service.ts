import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { AccountKind, Category, SnapshotResponse, ThemeId } from '@unicore/shared';
import { DomainError } from '../common/domain-error.js';
import type { Db } from '../db/database.js';
import { PhotoLinks } from '../photos/photo-links.js';
import {
  activityPhotos,
  allGroups,
  joinedIds,
  ownOrganizations,
  ownProfile,
  savedIds,
  visibleActivities,
} from './snapshot.queries.js';

/** The label of a partner event published without a badge (events made before badges). */
export const defaultPartnerBadge = 'Партнёрская встреча';

type ActivityRow = Awaited<ReturnType<typeof visibleActivities>>[number];
type SnapshotActivity = SnapshotResponse['activities'][number];

/**
 * GET /v1/snapshot: everything the app shows, in the format of the old `unicore_snapshot`.
 * Only the user's own profile, communities, joins and bookmarks; of other people only what
 * the feed shows about a host.
 */
@Injectable()
export class SnapshotService {
  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly links: PhotoLinks,
  ) {}

  /**
   * Throws UNICORE_AUTH_REQUIRED if the account was deleted while its token is still valid.
   * The photo links are the same for the whole hour of `now`.
   */
  async load(userId: string, now = new Date()): Promise<SnapshotResponse> {
    // One read-only snapshot of the database: the counts and the lists agree with each other.
    return this.db.transaction(
      async (tx) => {
        const profile = await ownProfile(tx, userId);
        if (!profile) throw new DomainError('UNICORE_AUTH_REQUIRED');
        const groups = await allGroups(tx);
        const organizations = await ownOrganizations(tx, userId);
        const activities = await visibleActivities(tx, userId);
        const photoIds = await activityPhotos(
          tx,
          activities.map((activity) => activity.id),
        );
        const joined = await joinedIds(tx, userId);
        const saved = await savedIds(tx, userId);

        return {
          version: 1,
          session: true,
          profile: {
            id: profile.id,
            accountKind: profile.accountKind as AccountKind,
            name: profile.name,
            email: profile.email,
            faculty: profile.faculty,
            course: profile.course,
            group: profile.groupName,
            bio: profile.bio,
            interests: profile.interests as Category[],
            theme: profile.theme as ThemeId,
            company: profile.company,
            companyAbout: profile.companyAbout,
            isAdmin: profile.isAdmin,
          },
          groups,
          organizations,
          activities: activities.map((activity) =>
            toActivity(
              activity,
              (photoIds.get(activity.id) ?? []).map((id) => this.links.url(id, now)),
            ),
          ),
          joinedIds: joined,
          savedIds: saved,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}

/**
 * An event as the feed shows it, with the signed links to its photos. Partner events carry the
 * company instead of a community.
 */
function toActivity(row: ActivityRow, photoUrls: string[]): SnapshotActivity {
  const byPartner = row.hostKind === 'partner';
  return {
    id: row.id,
    kind: row.kind as SnapshotActivity['kind'],
    title: row.title,
    description: row.description,
    category: row.category as Category,
    startsAt: row.startsAt.toISOString(),
    location: row.location,
    capacity: row.capacity,
    priceRub: row.priceRub,
    coordinates:
      row.latitude === null || row.longitude === null
        ? null
        : { latitude: row.latitude, longitude: row.longitude },
    tags: row.tags,
    featured: row.featured,
    host: row.hostName,
    hostId: row.hostId,
    hostInfo: hostInfo(row.hostFaculty, row.hostCourse),
    attendees: attendees(row.hostKind, row.otherMembers),
    organizationId: row.organizationId,
    organizationName: byPartner ? row.hostCompany : row.organizationName,
    partnerBadge: byPartner ? (row.partnerBadge ?? defaultPartnerBadge) : null,
    companyAbout: byPartner ? row.hostCompanyAbout : null,
    photoUrls,
  };
}

/** `ИМИТ · 4 курс`: the host's institute and year, whichever are filled in. */
export function hostInfo(faculty: string, course: string) {
  return [faculty, course ? `${course} курс` : ''].filter(Boolean).join(' · ');
}

/**
 * Taken seats as the feed shows them: a student host takes one, a partner host none, plus
 * the participants other than the viewer (the app adds the viewer's own seat).
 */
export function attendees(hostKind: string, otherMembers: number) {
  return (hostKind === 'partner' ? 0 : 1) + otherMembers;
}
