import { describe, expect, it } from 'vitest';
import {
  androidReleaseSchema,
  apkFileSchema,
  currentUpdatePath,
  runtimeVersionSchema,
  updateRequestHeadersSchema,
} from '../src/index.ts';

const fingerprint = '6a3f1c0e9b2d4f5a8c7e6d5b4a3f2e1d0c9b8a7f';

const androidRelease = () => ({
  versionCode: 5,
  version: '1.0.0',
  minVersionCode: 3,
  runtimeVersion: fingerprint,
  changes: ['Новый экран профиля'],
  file: 'unicore-1.0.0-5.apk',
  commit: 'c12d73b',
  publishedAt: '2026-12-06T12:00:00.000Z',
});

describe('update request headers', () => {
  const headers = {
    'expo-protocol-version': '1',
    'expo-platform': 'android',
    'expo-runtime-version': fingerprint,
    'expo-current-update-id': '0b7e2f57-3d4c-4b1a-9e8f-1a2b3c4d5e6f',
    'expo-embedded-update-id': 'ignored',
  };

  it('accepts what expo-updates sends and drops the rest', () => {
    const parsed = updateRequestHeadersSchema.parse(headers);
    expect(parsed).not.toHaveProperty('expo-embedded-update-id');
    expect(parsed['expo-runtime-version']).toBe(fingerprint);
  });

  it('accepts a request without the current update id', () => {
    const { 'expo-current-update-id': _, ...rest } = headers;
    expect(updateRequestHeadersSchema.safeParse(rest).success).toBe(true);
  });

  it('refuses another protocol version and an unknown platform', () => {
    expect(
      updateRequestHeadersSchema.safeParse({ ...headers, 'expo-protocol-version': '0' }).success,
    ).toBe(false);
    expect(
      updateRequestHeadersSchema.safeParse({ ...headers, 'expo-platform': 'web' }).success,
    ).toBe(false);
  });
});

describe('runtime versions', () => {
  it('take a fingerprint and a plain version', () => {
    expect(runtimeVersionSchema.safeParse(fingerprint).success).toBe(true);
    expect(runtimeVersionSchema.safeParse('1.0.0').success).toBe(true);
  });

  it('refuse anything that would leave its folder', () => {
    for (const value of ['..', '.', '../x', 'a/b', 'a\\b', '', '.hidden']) {
      expect(runtimeVersionSchema.safeParse(value).success, value).toBe(false);
    }
  });

  it('give the path of the current update', () => {
    expect(currentUpdatePath('android', fingerprint)).toBe(
      `updates/android/${fingerprint}/current.json`,
    );
  });
});

describe('android release', () => {
  it('accepts a release', () => {
    expect(androidReleaseSchema.safeParse(androidRelease()).success).toBe(true);
  });

  it('refuses a minimum above the build: it would lock every user out', () => {
    expect(androidReleaseSchema.safeParse({ ...androidRelease(), minVersionCode: 6 }).success).toBe(
      false,
    );
  });

  it('takes only a plain APK file name', () => {
    expect(apkFileSchema.safeParse('unicore-1.0.0-5.apk').success).toBe(true);
    for (const value of ['../x.apk', 'apk/x.apk', '.x.apk', 'x.zip']) {
      expect(apkFileSchema.safeParse(value).success, value).toBe(false);
    }
  });
});
