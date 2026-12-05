import type { PhotoDraft } from '@unicore/shared';

/** The photo for the multipart upload on web, where expo-file-system isn't available. */
export function photoFile(photo: PhotoDraft): Blob {
  const binary = atob(photo.base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: 'image/jpeg' });
}
