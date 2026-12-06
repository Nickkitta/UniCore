import { Injectable, Logger } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { count, eq, inArray, or } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db } from '../db/database.js';
import { activities, messages, organizations, photos, users } from '../db/schema.js';
import { FileStorage } from '../storage/file-storage.js';
import { UsersService } from './users.service.js';

/** What went with an account: for the CLI command and the log. */
export interface AccountDeletion {
  userId: string;
  /** The events the person hosted, with their participants, chats and photos. */
  events: number;
  /** The person's messages, in their own events and in others'. */
  messages: number;
  photos: number;
  /** Communities the person owned: deleted too, their events stay without a community. */
  organizations: string[];
}

/**
 * Deleting an account at the person's request (task 8.10, withdrawal of consent under 152-FZ):
 * everything goes at once, nothing is kept or anonymized. One `delete from users` does it in the
 * database: the foreign keys cascade to the profile, sessions, email links, the admin role, the
 * hosted events (participants, saved, exclusions, chat, photos), the person's participation,
 * saved events and messages elsewhere; partner codes keep the row with the person cleared.
 * Only the photo files are this service's to delete, after the commit.
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger('Accounts');

  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly users: UsersService,
    private readonly files: FileStorage,
  ) {}

  /** DELETE /v1/account: the password once more, then the account. */
  async deleteWithPassword(userId: string, password: string): Promise<void> {
    await this.users.confirmPassword(userId, password);
    await this.delete(userId);
  }

  /**
   * Deletes the account and everything that is the person's. Throws UNICORE_AUTH_REQUIRED when
   * there is no such account. The log line has the id and the counts, no personal data: after
   * a restore from a backup it tells which accounts to delete again (deploy/README.md).
   */
  async delete(userId: string): Promise<AccountDeletion> {
    const deletion = await this.db.transaction(async (tx) => {
      const hosted = tx
        .select({ id: activities.id })
        .from(activities)
        .where(eq(activities.hostId, userId));
      // The person's photos and the photos of the events they host: the rows go with the
      // cascade, the files are collected here to delete after the commit.
      const photoRows = await tx
        .select({ id: photos.id })
        .from(photos)
        .where(or(eq(photos.ownerId, userId), inArray(photos.activityId, hosted)));
      const [events] = await tx
        .select({ n: count() })
        .from(activities)
        .where(eq(activities.hostId, userId));
      const [sent] = await tx
        .select({ n: count() })
        .from(messages)
        .where(eq(messages.authorId, userId));
      const owned = await tx
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.ownerId, userId));
      const [deleted] = await tx
        .delete(users)
        .where(eq(users.id, userId))
        .returning({ id: users.id });
      if (!deleted) throw new DomainError('UNICORE_AUTH_REQUIRED', 'The account no longer exists');
      return {
        userId,
        events: events.n,
        messages: sent.n,
        photoIds: photoRows.map((row) => row.id),
        organizations: owned.map((row) => row.name),
      };
    });

    // A file without a row is harmless, a row without a file would be a broken link: files
    // go after the commit, and one that can't be deleted is logged, not retried.
    for (const id of deletion.photoIds) {
      try {
        await this.files.delete(id);
      } catch (error) {
        this.logger.error(
          { err: error, photoId: id },
          'Photo file of a deleted account not deleted',
        );
      }
    }
    const { photoIds, ...result } = deletion;
    const summary = { ...result, photos: photoIds.length };
    this.logger.log(
      {
        userId,
        events: summary.events,
        messages: summary.messages,
        photos: summary.photos,
        organizations: summary.organizations.length,
      },
      'Account deleted',
    );
    return summary;
  }
}
