import { describe, expect, it } from 'vitest';

import { legalDocumentUrl } from '../src/services/legal';

describe('legalDocumentUrl', () => {
  it('points at the open pages of the server', () => {
    expect(legalDocumentUrl('consent', 'https://api.example.test/')).toBe(
      'https://api.example.test/v1/legal/consent',
    );
    expect(legalDocumentUrl('privacy', 'https://api.example.test')).toBe(
      'https://api.example.test/v1/legal/privacy',
    );
  });

  it('gives null without a server address', () => {
    expect(legalDocumentUrl('privacy', '')).toBeNull();
  });
});
