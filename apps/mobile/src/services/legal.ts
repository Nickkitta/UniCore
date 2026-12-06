import { legalDocumentPath, type LegalDocument } from '@unicore/shared';

/**
 * The page of the consent or the privacy policy on the server, opened in the browser; null
 * without a server address.
 */
export function legalDocumentUrl(
  document: LegalDocument,
  // Read with dot notation only: Expo inlines EXPO_PUBLIC_* variables at build time
  baseUrl = process.env.EXPO_PUBLIC_API_BASE_URL,
): string | null {
  if (!baseUrl) return null;
  return `${baseUrl.replace(/\/+$/, '')}${legalDocumentPath(document)}`;
}
