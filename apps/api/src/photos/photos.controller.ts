import { Controller, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { maxPhotoBytes, photoUploadField, type UploadPhotoResponse } from '@unicore/shared';
import { type AuthUser, CurrentUser } from '../common/current-user.decorator.js';
import { PhotosService } from './photos.service.js';

/** The part of a multer file the route reads; `@types/multer` isn't installed. */
interface UploadedPhoto {
  /** The whole file: multer keeps it in memory, up to `maxPhotoBytes`. */
  buffer: Buffer;
}

@Controller('photos')
export class PhotosController {
  constructor(private readonly photos: PhotosService) {}

  /**
   * POST /v1/photos — 201 `{ id }`. multer reads one file of the field `file` into memory: a
   * bigger one is 413 UNICORE_FILE_TOO_LARGE, a second file or another field name is 422.
   * The global AuthGuard runs before the interceptor, so without a token nothing is read.
   */
  @Post()
  @UseInterceptors(
    FileInterceptor(photoUploadField, { limits: { fileSize: maxPhotoBytes, files: 1 } }),
  )
  upload(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: UploadedPhoto | undefined,
  ): Promise<UploadPhotoResponse> {
    return this.photos.upload(user.userId, file?.buffer);
  }
}
