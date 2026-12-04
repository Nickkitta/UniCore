import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  type FileQuery,
  maxPhotoBytes,
  photoUploadField,
  type UploadPhotoResponse,
} from '@unicore/shared';
import { and, eq, isNotNull } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db } from '../db/database.js';
import { photos, profiles } from '../db/schema.js';
import { FileStorage } from '../storage/file-storage.js';
import { isJpeg } from './jpeg.js';
import { PhotoLinks } from './photo-links.js';

/**
 * Photos of events: upload, and the files by signed links. ActivitiesService attaches them
 * (5.3); cleanup comes in 5.5.
 */
@Injectable()
export class PhotosService {
  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly files: FileStorage,
    private readonly links: PhotoLinks,
  ) {}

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
