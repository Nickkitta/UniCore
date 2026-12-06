import { apiPrefix } from './prefix.ts';

// The consent to the processing of personal data and the privacy policy (task 8.9, 152-FZ).
// The server serves both as open pages; the app links to them from sign-up and the profile.

/**
 * The edition of the consent text. Sign-up must name this one (`consentVersion`), or it is
 * 422 UNICORE_CONSENT_REQUIRED; the server stores it with the time of acceptance. A change of
 * the consent text gets a new value, so it is known which text each person accepted.
 */
export const personalDataConsentVersion = '2026-12-06';

/** The documents, each an open page: GET /v1/legal/consent and GET /v1/legal/privacy. */
export const legalDocuments = ['consent', 'privacy'] as const;
export type LegalDocument = (typeof legalDocuments)[number];

export const legalDocumentPath = (document: LegalDocument) => `/${apiPrefix}/legal/${document}`;
