import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type AndroidRelease,
  androidReleasePath,
  appVersionResponseSchema,
  currentUpdatePath,
  errorBodySchema,
  type OtaRelease,
} from '@unicore/shared';
import { createTestApp, type TestApp } from './app.js';

// ConfigModule reads RELEASES_DIR when AppModule is imported, hence vi.hoisted. The folder
// starts empty, as on a server before the first release.
const releasesDir = await vi.hoisted(async () => {
  // Static imports are not evaluated yet when vi.hoisted runs.
  const fs = await import('node:fs');
  const os = await import('node:os');
  const nodePath = await import('node:path');
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'unicore-releases-'));
  process.env.RELEASES_DIR = dir;
  return dir;
});

const fingerprint = '6a3f1c0e9b2d4f5a8c7e6d5b4a3f2e1d0c9b8a7f';
const updateId = '0b7e2f57-3d4c-4b1a-9e8f-1a2b3c4d5e6f';

/** What expo-updates sends, lower-cased by Node anyway. */
const expoHeaders = (runtimeVersion = fingerprint) => ({
  'expo-protocol-version': '1',
  'expo-platform': 'android',
  'expo-runtime-version': runtimeVersion,
  'expo-api-version': '1',
  'expo-embedded-update-id': '9f1e2d3c-4b5a-4c6d-8e7f-0a1b2c3d4e5f',
});

/** Spaces and key order on purpose: the server must send these bytes, not re-serialized JSON. */
const manifest = `{"id":"${updateId}",  "createdAt":"2026-12-06T12:00:00.000Z","runtimeVersion":"${fingerprint}","launchAsset":{},"assets":[],"metadata":{},"extra":{}}`;

async function writeRelease(file: string, content: unknown) {
  const target = path.join(releasesDir, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, typeof content === 'string' ? content : JSON.stringify(content));
}

const otaRelease = (runtimeVersion = fingerprint): OtaRelease => ({
  id: updateId,
  createdAt: '2026-12-06T12:00:00.000Z',
  platform: 'android',
  runtimeVersion,
  commit: 'c12d73b',
  message: 'Новый текст на экране входа',
  manifest,
  signature: 'c2lnbmF0dXJl+/=',
});

const androidRelease = (): AndroidRelease => ({
  versionCode: 5,
  version: '1.0.0',
  minVersionCode: 3,
  runtimeVersion: fingerprint,
  changes: ['Обновления по воздуху', 'Окно «Доступна новая версия»'],
  file: 'unicore-1.0.0-5.apk',
  commit: 'c12d73b',
  publishedAt: '2026-12-06T12:00:00.000Z',
});

describe('app releases', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
    await rm(releasesDir, { recursive: true, force: true });
  });

  describe('GET /v1/updates/manifest', () => {
    const askForUpdate = (headers: Record<string, string> = expoHeaders()) =>
      t.http().get('/v1/updates/manifest').set(headers);

    function expectProtocolHeaders(headers: Record<string, string>) {
      expect(headers['expo-protocol-version']).toBe('1');
      expect(headers['expo-sfv-version']).toBe('0');
      expect(headers['cache-control']).toBe('private, max-age=0');
    }

    it('answers 204 with the protocol headers while nothing is published', async () => {
      const response = await askForUpdate().expect(204);
      expectProtocolHeaders(response.headers);
      expect(response.text).toBe('');
      expect(response.headers['expo-signature']).toBeUndefined();
    });

    it('sends the current update byte for byte with its signature', async () => {
      await writeRelease(currentUpdatePath('android', fingerprint), otaRelease());

      const response = await askForUpdate().expect(200);

      expectProtocolHeaders(response.headers);
      expect(response.headers['content-type']).toBe('application/expo+json');
      // supertest parses +json bodies; `text` keeps the bytes as they came.
      expect(response.text).toBe(manifest);
      expect(response.headers['content-length']).toBe(String(Buffer.byteLength(manifest)));
      expect(response.headers['expo-signature']).toBe('sig="c2lnbmF0dXJl+/=", keyid="main"');
    });

    it('answers 204 to an app that already runs the current update', async () => {
      const response = await askForUpdate({
        ...expoHeaders(),
        'expo-current-update-id': updateId,
      }).expect(204);
      expectProtocolHeaders(response.headers);
    });

    it('answers 204 to another runtime version and another platform', async () => {
      await askForUpdate(expoHeaders('1.0.0')).expect(204);
      await askForUpdate({ ...expoHeaders(), 'expo-platform': 'ios' }).expect(204);
    });

    it('refuses headers that expo-updates never sends with 422 JSON', async () => {
      const cases: Record<string, string>[] = [
        { ...expoHeaders(), 'expo-protocol-version': '0' },
        { ...expoHeaders(), 'expo-platform': 'web' },
        // The runtime version is a folder name: nothing that leaves RELEASES_DIR gets there.
        expoHeaders('..'),
        expoHeaders('../../android.json'),
      ];
      for (const headers of cases) {
        const response = await askForUpdate(headers).expect(422);
        expect(response.headers['content-type']).toMatch(/^application\/json/);
        expect(errorBodySchema.parse(response.body).error.code).toBe('UNICORE_INVALID_INPUT');
      }
      const { 'expo-runtime-version': _, ...withoutRuntime } = expoHeaders();
      await askForUpdate(withoutRuntime).expect(422);
    });

    it('answers 500 for a broken release file, not a manifest', async () => {
      await writeRelease(currentUpdatePath('android', 'broken'), { id: 'not-a-uuid' });
      const response = await askForUpdate(expoHeaders('broken')).expect(500);
      expect(errorBodySchema.parse(response.body).error.code).toBe('UNICORE_INTERNAL');
    });
  });

  describe('GET /v1/app/version', () => {
    it('reports no APK before the first one is published', async () => {
      const response = await t.http().get('/v1/app/version').expect(200);
      expect(response.body).toEqual({ android: null });
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('reports the current APK with the link Caddy serves it at', async () => {
      await writeRelease(androidReleasePath, androidRelease());

      const response = await t.http().get('/v1/app/version').expect(200);

      expect(appVersionResponseSchema.parse(response.body)).toEqual({
        android: {
          versionCode: 5,
          version: '1.0.0',
          minVersionCode: 3,
          changes: ['Обновления по воздуху', 'Окно «Доступна новая версия»'],
          apkUrl: 'http://localhost:3000/releases/apk/unicore-1.0.0-5.apk',
        },
      });
    });

    it('answers 500 when the minimum is above the build', async () => {
      await writeRelease(androidReleasePath, { ...androidRelease(), minVersionCode: 6 });
      await t.http().get('/v1/app/version').expect(500);
      await writeRelease(androidReleasePath, androidRelease());
    });
  });
});
