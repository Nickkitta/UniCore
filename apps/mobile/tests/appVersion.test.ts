import { describe, expect, it, vi } from 'vitest';

import {
  type AndroidAppRelease,
  decideAppUpdate,
  fetchAppRelease,
  parseVersionCode,
} from '../src/services/appVersion';

const baseUrl = 'https://api.example.test';

const release: AndroidAppRelease = {
  versionCode: 7,
  version: '1.2.0',
  minVersionCode: 4,
  changes: ['Новый экран профиля'],
  apkUrl: `${baseUrl}/releases/apk/unicore-1.2.0-7.apk`,
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('decideAppUpdate', () => {
  it('blocks a build below the minimum', () => {
    expect(decideAppUpdate(3, release)).toEqual({ kind: 'required', release });
  });

  it('offers the new APK to a build between the minimum and the current one', () => {
    expect(decideAppUpdate(4, release)).toEqual({ kind: 'available', release });
    expect(decideAppUpdate(6, release)).toEqual({ kind: 'available', release });
  });

  it('shows nothing to the current build or a newer one', () => {
    expect(decideAppUpdate(7, release)).toEqual({ kind: 'none' });
    expect(decideAppUpdate(8, release)).toEqual({ kind: 'none' });
  });

  it('shows nothing when the build or the release is unknown', () => {
    expect(decideAppUpdate(null, release)).toEqual({ kind: 'none' });
    expect(decideAppUpdate(3, null)).toEqual({ kind: 'none' });
  });
});

describe('parseVersionCode', () => {
  it('reads the versionCode string of expo-application', () => {
    expect(parseVersionCode('12')).toBe(12);
  });

  it('gives null on web and for anything odd', () => {
    for (const value of [null, undefined, '', '0', '-1', '1.5', 'abc']) {
      expect(parseVersionCode(value), String(value)).toBeNull();
    }
  });
});

describe('fetchAppRelease', () => {
  it('asks GET /v1/app/version without a token and returns the APK', async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      json(200, { android: release }),
    );
    expect(await fetchAppRelease({ baseUrl: `${baseUrl}/`, fetch })).toEqual(release);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${baseUrl}/v1/app/version`);
    expect(new Headers(init?.headers).get('Authorization')).toBeNull();
  });

  it('returns null before the first APK is published', async () => {
    expect(
      await fetchAppRelease({ baseUrl, fetch: async () => json(200, { android: null }) }),
    ).toBe(null);
  });

  it('returns null instead of failing: no network, an error status, an odd body', async () => {
    const answers: (() => Promise<Response>)[] = [
      () => Promise.reject(new TypeError('Network request failed')),
      async () => json(500, { error: { code: 'UNICORE_INTERNAL', message: 'x' } }),
      async () => json(200, { android: { versionCode: 'seven' } }),
      async () => new Response('<html>', { status: 200 }),
    ];
    for (const answer of answers) {
      expect(await fetchAppRelease({ baseUrl, fetch: answer })).toBeNull();
    }
  });

  it('gives up after the timeout', async () => {
    const fetch = (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    expect(await fetchAppRelease({ baseUrl, fetch, timeoutMs: 10 })).toBeNull();
  });

  it('returns null without a server address', async () => {
    const fetch = vi.fn();
    expect(await fetchAppRelease({ baseUrl: '', fetch })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
