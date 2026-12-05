import { apiPrefix, healthResponseSchema } from '@unicore/shared';

import { dataMode } from './dataMode';

const checkTimeoutMs = 8000;

// Supabase only: in the supabase mode EXPO_PUBLIC_API_BASE_URL is the optional gateway
export const backendUrl =
  process.env.EXPO_PUBLIC_API_BASE_URL || process.env.EXPO_PUBLIC_SUPABASE_URL;

/** The text for the "Проверить связь с сервером" button of the current data mode. */
export function checkConnection(): Promise<string> {
  return dataMode === 'supabase' ? checkSupabaseConnection() : checkApiConnection();
}

export type ApiConnectionOptions = {
  /** Defaults to EXPO_PUBLIC_API_BASE_URL. */
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * GET /v1/health with the response time. Not through apiClient: it reports 503 as no
 * connection, and here `{ ok: false }` tells that the server is up but its database is not.
 */
export async function checkApiConnection({
  // Read with dot notation only: Expo inlines EXPO_PUBLIC_* variables at build time
  baseUrl = process.env.EXPO_PUBLIC_API_BASE_URL,
  fetch: fetchFn = (input, init) => globalThis.fetch(input, init),
  now = Date.now,
  timeoutMs = checkTimeoutMs,
}: ApiConnectionOptions = {}): Promise<string> {
  if (!baseUrl) return 'Не задан адрес сервера';
  const controller = new AbortController();
  const start = now();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/${apiPrefix}/health`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const health = healthResponseSchema.safeParse(parseJson(await response.text()));
    const elapsed = `${now() - start} мс`;
    if (response.status === 200 && health.success && health.data.ok)
      return `Сервер доступен · ${elapsed}`;
    if (response.status === 503 && health.success && !health.data.ok)
      return `Сервер отвечает, но база данных недоступна · ${elapsed}`;
    if (!response.ok) return `Сервер ответил HTTP ${response.status} — проверь адрес сервера`;
    return 'Ответ не похож на ответ сервера UniCore';
  } catch {
    return `Сервер ${hostOf(baseUrl)} недоступен — сравни результат через Wi-Fi и мобильную сеть`;
  } finally {
    clearTimeout(timer);
  }
}

async function checkSupabaseConnection() {
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!backendUrl || !key) return 'Не задан адрес сервера или публичный ключ';
  const controller = new AbortController();
  const start = Date.now();
  const timer = setTimeout(() => controller.abort(), checkTimeoutMs);
  try {
    const response = await fetch(`${backendUrl.replace(/\/$/, '')}/auth/v1/settings`, {
      headers: { apikey: key },
      signal: controller.signal,
    });
    if (!response.ok)
      return `Сервер ответил HTTP ${response.status} — проверь настройки подключения`;
    const data = await response.json();
    return data && typeof data.external === 'object'
      ? `Сервис входа доступен · ${Date.now() - start} мс`
      : 'Ответ не похож на ответ сервиса входа';
  } catch {
    return 'Сервис входа недоступен — сравни результат через Wi-Fi и мобильную сеть';
  } finally {
    clearTimeout(timer);
  }
}
