import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { maxPhotoBytes, photoUploadField, type UploadPhotoResponse } from '@unicore/shared';
import { eq } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db } from '../db/database.js';
import { photos, profiles } from '../db/schema.js';
import { FileStorage } from '../storage/file-storage.js';
import { isJpeg } from './jpeg.js';

/** Photos of events: upload now; attaching (5.3), signed links (5.4) and cleanup (5.5) later. */
@Injectable()
export class PhotosService {
  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly files: FileStorage,
  ) {}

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
