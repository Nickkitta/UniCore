import { Controller, Get, Header, Param, Query, StreamableFile } from '@nestjs/common';
import { type FileQuery, fileQuerySchema, idSchema } from '@unicore/shared';
import { Public } from '../common/public.decorator.js';
import { PhotosService } from './photos.service.js';

/**
 * GET /v1/files/:id?exp=…&sig=… — a photo of an event by the signed link from the snapshot.
 * No token: the signature stands for it, so an <Image> can load the link as it is.
 */
@Controller('files')
@Public()
export class FilesController {
  constructor(private readonly photos: PhotosService) {}

  /**
   * 200 with the JPEG; 403 UNICORE_BAD_SIGNATURE for a wrong or expired link, 404 for a photo
   * that doesn't exist or isn't attached, 422 without `exp` and `sig`. The link stays the same
   * for an hour, so the app keeps the picture in its cache for that long.
   */
  @Get(':id')
  @Header('Cache-Control', 'private, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  async file(
    @Param('id', { schema: idSchema }) id: string,
    @Query({ schema: fileQuerySchema }) query: FileQuery,
  ): Promise<StreamableFile> {
    const data = await this.photos.read(id, query);
    return new StreamableFile(data, { type: 'image/jpeg', length: data.length });
  }
}
