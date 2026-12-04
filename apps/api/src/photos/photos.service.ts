import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  type FileQuery,
  maxPhotoBytes,
  photoUploadField,
  type UploadPhotoResponse,
} from '@unicore/shared';
import { and, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db } from '../db/database.js';
import { photos, profiles } from '../db/schema.js';
import { FileStorage } from '../storage/file-storage.js';
import { isJpeg } from './jpeg.js';
import { PhotoLinks } from './photo-links.js';

/** How long an uploaded photo may wait to be attached to an event before cleanup takes it. */
export const unattachedPhotoTtlMs = 24 * 60 * 60 * 1000;

/**
 * Photos of events: upload, the files by signed links and the cleanup of photos never
 * attached. ActivitiesService attaches them to events.
 */
@Injectable()
export class PhotosService {
  private readonly logger = new Logger('Photos');

  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly files: FileStorage,
    private readonly links: PhotoLinks,
  ) {}

  /**
   * Deletes the photos not attached to an event and uploaded more than a day before `now`,
   * the row first, then the file: a file without a row is harmless, a row without a file would
   * be a broken link. A file that can't be deleted is logged and skipped. Returns how many
   * photos went. Against attaching (ActivitiesService) the row lock decides: whichever comes
   * second sees `activity_id` changed or the row gone, so a photo is never both attached and
   * deleted.
   */
  async cleanup(now = new Date()): Promise<number> {
    const deleted = await this.db
      .delete(photos)
      .where(
        and(
          isNull(photos.activityId),
          lt(photos.createdAt, new Date(now.getTime() - unattachedPhotoTtlMs)),
        ),
      )
      .returning({ id: photos.id });
    for (const { id } of deleted) {
      try {
        await this.files.delete(id);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.warn(`The file of deleted photo ${id} stays: ${reason}`);
      }
    }
    return deleted.length;
  }

  /**
   * The file of a photo by a signed link. Throws UNICORE_BAD_SIGNATURE (a wrong signature or
   * an expired link; checked before the database, so ids can't be probed without a link) and
   * UNICORE_NOT_FOUND (no such photo, or one not attached to an event: no link is ever issued
   * for those, not even to the owner).
   */
  async read(id: string, { exp, sig }: FileQuery, now = new Date()): Promise<Buffer> {
    if (!this.links.verify(id, exp, sig, now)) throw new DomainError('UNICORE_BAD_SIGNATURE');
    const [photo] = await this.db
      .select({ id: photos.id })
      .from(photos)
      .where(and(eq(photos.id, id), isNotNull(photos.activityId)));
    const data = photo && (await this.files.get(id));
    if (!data) throw new DomainError('UNICORE_NOT_FOUND');
    return data;
  }

  /**
   * Stores a photo of the user, not attached to an event yet, and returns its id. Throws
   * UNICORE_INVALID_INPUT (no file, an empty one or not a JPEG), UNICORE_FILE_TOO_LARGE (over
   * `maxPhotoBytes`; over HTTP multer stops it first) and UNICORE_AUTH_REQUIRED (the account
   * was deleted).
   */
  async upload(ownerId: string, data: Buffer | undefined): Promise<UploadPhotoResponse> {
    if (!data || data.length === 0) {
      throw new DomainError(
        'UNICORE_INVALID_INPUT',
        `Прикрепи фотографию в поле ${photoUploadField}`,
      );
    }
    if (data.length > maxPhotoBytes) throw new DomainError('UNICORE_FILE_TOO_LARGE');
    if (!isJpeg(data)) {
      throw new DomainError('UNICORE_INVALID_INPUT', 'Фотография должна быть в формате JPEG');
    }
    const [owner] = await this.db
      .select({ id: profiles.id })
      .from(profiles)
      .where(eq(profiles.id, ownerId));
    if (!owner) throw new DomainError('UNICORE_AUTH_REQUIRED');

    // The file first, then the row: a file without a row is harmless, a row without a file
    // would be a broken link. The id is made here, since the file needs it as its key.
    const id = randomUUID();
    await this.files.put(id, data);
    try {
      await this.db.insert(photos).values({ id, ownerId, sizeBytes: data.length });
    } catch (error) {
      await this.files.delete(id);
      throw error;
    }
    return { id };
  }
}
