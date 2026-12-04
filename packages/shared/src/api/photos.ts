import { z } from 'zod';

/** The multipart field of POST /v1/photos that carries the file. */
export const photoUploadField = 'file';

/** At most this many photos on an event (`photoIds`); more is 422 UNICORE_INVALID_PHOTOS. */
export const maxPhotosPerEvent = 5;

/** The largest photo, 5 MiB: as the Supabase bucket allowed. Over it: 413 UNICORE_FILE_TOO_LARGE. */
export const maxPhotoBytes = 5 * 1024 * 1024;

/**
 * POST /v1/photos: one JPEG of up to `maxPhotoBytes` in the multipart field `photoUploadField`
 * (201). The server checks the JPEG signature, not the Content-Type: anything else is 422
 * UNICORE_INVALID_INPUT. The id goes to `photoIds` of the new activity.
 */
export const uploadPhotoResponseSchema = z.object({ id: z.string() });
export type UploadPhotoResponse = z.infer<typeof uploadPhotoResponseSchema>;

/**
 * GET /v1/files/:id?exp=…&sig=… — a signed link from the snapshot. A wrong or expired
 * signature is UNICORE_BAD_SIGNATURE (403) from the server, not a schema error.
 */
export const fileQuerySchema = z.object({
  /** Unix time in seconds. */
  exp: z.coerce.number().int(),
  sig: z.string().min(1),
});
export type FileQuery = z.infer<typeof fileQuerySchema>;
