import { apiPrefix, appVersionResponseSchema, type AppVersionResponse } from '@unicore/shared';

const checkTimeoutMs = 8000;

/** The current APK as GET /v1/app/version reports it. */
export type AndroidAppRelease = NonNullable<AppVersionResponse['android']>;

export type AppUpdateDecision =
  | { kind: 'none' }
  /** Below the minimum: the blocking "Обновите приложение" screen. */
  | { kind: 'required'; release: AndroidAppRelease }
  /** Below the current APK: the "Доступна версия …" dialog with "Позже". */
  | { kind: 'available'; release: AndroidAppRelease };

/** What a build with this versionCode shows; nothing when either side is unknown. */
export function decideAppUpdate(
  versionCode: number | null,
  release: AndroidAppRelease | null,
): AppUpdateDecision {
  if (versionCode === null || !release) return { kind: 'none' };
  if (versionCode < release.minVersionCode) return { kind: 'required', release };
  if (versionCode < release.versionCode) return { kind: 'available', release };
  return { kind: 'none' };
}

/** android.versionCode from expo-application's `nativeBuildVersion` (a string; null on web). */
export function parseVersionCode(value: string | null | undefined): number | null {
  if (!value) return null;
  const code = Number(value);
  return Number.isInteger(code) && code > 0 ? code : null;
}

export type FetchAppReleaseOptions = {
  /** Defaults to EXPO_PUBLIC_API_BASE_URL. */
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/**
 * GET /v1/app/version without a token: an outdated build may not be able to sign in. Null on
 * any failure (no network, the server down, an odd answer): the check never stops the app.
 */
export async function fetchAppRelease({
  // Read with dot notation only: Expo inlines EXPO_PUBLIC_* variables at build time
  baseUrl = process.env.EXPO_PUBLIC_API_BASE_URL,
  fetch: fetchFn = (input, init) => globalThis.fetch(input, init),
  timeoutMs = checkTimeoutMs,
}: FetchAppReleaseOptions = {}): Promise<AndroidAppRelease | null> {
  if (!baseUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/${apiPrefix}/app/version`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const parsed = appVersionResponseSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.android : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
