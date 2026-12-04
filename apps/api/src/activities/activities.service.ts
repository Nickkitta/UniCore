import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  type CreateActivityRequest,
  type CreateActivityResponse,
  eventTags,
} from '@unicore/shared';
import { eq } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db, Tx } from '../db/database.js';
import { activities, organizations, profiles } from '../db/schema.js';

/** At most this many tags on an event, all different and from `eventTags`. */
const maxTags = 4;

/**
 * Events: creation now; joining (4.4) and bookmarks (4.5) come next. The schema has already
 * trimmed the strings and checked lengths, ranges, the category, the coordinates and the
 * badge; this service checks what depends on the author, the database and the clock.
 */
@Injectable()
export class ActivitiesService {
  constructor(@InjectDrizzle() private readonly db: Db) {}

  /**
   * Publishes an event of the user. A partner's event carries a badge and no community;
   * a student may publish on behalf of a community they own. Throws UNICORE_AUTH_REQUIRED
   * (the account was deleted), UNICORE_FORBIDDEN, UNICORE_INVALID_INPUT,
   * UNICORE_ORGANIZATION_FORBIDDEN, UNICORE_INVALID_TAGS, UNICORE_PAST and
   * UNICORE_INVALID_PHOTOS; nothing is written then.
   */
  async create(
    userId: string,
    input: CreateActivityRequest,
    now = new Date(),
  ): Promise<CreateActivityResponse> {
    // One transaction: in 5.3 the photos are attached in it too.
    return this.db.transaction(async (tx) => {
      const [author] = await tx
        .select({ accountKind: profiles.accountKind })
        .from(profiles)
        .where(eq(profiles.id, userId));
      if (!author) throw new DomainError('UNICORE_AUTH_REQUIRED');

      const organizationId = input.organizationId ?? null;
      if (author.accountKind === 'partner') {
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
      // Until 5.3 there is no way to upload a photo, so no id can be valid.
      if (input.photoIds.length > 0) throw new DomainError('UNICORE_INVALID_PHOTOS');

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
      return { id: created.id };
    });
  }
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
