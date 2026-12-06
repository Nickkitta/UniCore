import { describe, expect, it } from 'vitest';

import { describeBuild, formatDate } from '../src/services/buildInfo';

const runtimeVersion = 'a1601e491d89d03443c1e95365ded53424ba73cb';

describe('describeBuild', () => {
  it('shows the version and build of the APK and that it runs its own code', () => {
    expect(
      describeBuild({
        kind: 'installed',
        version: '1.0.0',
        versionCode: '5',
        update: null,
        runtimeVersion,
      }),
    ).toEqual({ version: 'UniCore 1.0.0 (сборка 5)', details: 'без обновлений · среда a1601e49' });
  });

  it('names the over-the-air update with its date', () => {
    expect(
      describeBuild({
        kind: 'installed',
        version: '1.0.0',
        versionCode: '5',
        update: {
          id: '0b7e2f57-3d4c-4b1a-9e8f-1a2b3c4d5e6f',
          createdAt: new Date(2026, 11, 6, 15, 30),
        },
        runtimeVersion,
      }).details,
    ).toBe('обновление 0b7e2f57 от 06.12.2026 · среда a1601e49');
  });

  it('keeps going when the build reports nothing', () => {
    expect(
      describeBuild({
        kind: 'installed',
        version: null,
        versionCode: null,
        update: { id: '0b7e2f57-3d4c-4b1a-9e8f-1a2b3c4d5e6f', createdAt: null },
        runtimeVersion: null,
      }),
    ).toEqual({ version: 'UniCore ? (сборка ?)', details: 'обновление 0b7e2f57' });
  });

  it('shows the version of app.json in development and on the web', () => {
    expect(describeBuild({ kind: 'development', version: '1.0.0' })).toEqual({
      version: 'UniCore 1.0.0',
      details: 'разработка',
    });
    expect(describeBuild({ kind: 'web', version: null })).toEqual({
      version: 'UniCore',
      details: 'веб-версия',
    });
  });
});

describe('formatDate', () => {
  it('pads the day and month', () => {
    expect(formatDate(new Date(2027, 0, 3))).toBe('03.01.2027');
  });
});
