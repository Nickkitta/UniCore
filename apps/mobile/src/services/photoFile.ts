import { File } from 'expo-file-system';
import type { PhotoDraft } from '@unicore/shared';

/**
 * The photo for the multipart upload: the JPEG that ImageManipulator saved to the cache.
 * A File from expo-file-system is a Blob, the body expo/fetch documents for FormData.
 */
export function photoFile(photo: PhotoDraft): Blob {
  return new File(photo.uri);
}
