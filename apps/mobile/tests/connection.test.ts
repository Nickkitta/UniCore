import { afterEach, describe, expect, it, vi } from 'vitest';

import { checkApiConnection } from '../src/services/connection';

const baseUrl = 'http://192.0.2.1:3000';
const unreachable =
  'Сервер 192.0.2.1:3000 недоступен — сравни результат через Wi-Fi и мобильную сеть';

/** The check against a fetch that answers `respond()` 42 ms after it starts. */
async function check(respond: () => Response | Promise<Response>, url = baseUrl) {
  let clock = 1_000;
  const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    clock += 42;
    return respond();
  });
  const text = await checkApiConnection({ baseUrl: url, fetch, now: () => clock });
  return { text, fetch };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('checkApiConnection', () => {
  it('asks GET /v1/health without a token and shows the response time', async () => {
    const { text, fetch } = await check(() => json(200, { ok: true }), `${baseUrl}/`);
    expect(text).toBe('Сервер доступен · 42 мс');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${baseUrl}/v1/health`);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(new Headers(init?.headers).get('Authorization')).toBeNull();
  });

  it('tells a server without its database from a server that is down', async () => {
    const { text } = await check(() => json(503, { ok: false }));
    expect(text).toBe('Сервер отвечает, но база данных недоступна · 42 мс');
  });

  it.each([
    ['a missing route', () => new Response('<html>Not Found</html>', { status: 404 }), 404],
    ['a proxy without the api', () => new Response('', { status: 503 }), 503],
    ['an API error', () => json(500, { error: { code: 'UNICORE_INTERNAL', message: '' } }), 500],
  ])('shows the status of %s', async (_name, respond, status) => {
    const { text } = await check(respond);
    expect(text).toBe(`Сервер ответил HTTP ${status} — проверь адрес сервера`);
  });

  it.each([
    ['another JSON', () => json(200, { status: 'up' })],
    ['a web page', () => new Response('<html></html>', { status: 200 })],
  ])('does not take %s for UniCore', async (_name, respond) => {
    const { text } = await check(respond);
    expect(text).toBe('Ответ не похож на ответ сервера UniCore');
  });

  it('names the host it could not reach', async () => {
    const { text } = await check(() => {
      throw new TypeError('Network request failed');
    });
    expect(text).toBe(unreachable);
  });

  it('gives up after the timeout', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
        }),
    );
    let text: string | undefined;
    void checkApiConnection({ baseUrl, fetch, timeoutMs: 8000 }).then((value) => {
      text = value;
    });
    await vi.advanceTimersByTimeAsync(7999);
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(text).toBe(unreachable);
  });

  it('asks for the address when it is not set', async () => {
    const fetch = vi.fn();
    await expect(checkApiConnection({ baseUrl: '', fetch })).resolves.toBe(
      'Не задан адрес сервера',
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('checkConnection', () => {
  /** connection.ts as the app gets it with this EXPO_PUBLIC_DATA_MODE. */
  async function connection(mode: string) {
    vi.stubEnv('EXPO_PUBLIC_DATA_MODE', mode);
    vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', baseUrl);
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', 'https://project.supabase.co');
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
    vi.resetModules();
    return import('../src/services/connection');
  }

  it('checks /v1/health in the api mode', async () => {
    const fetch = vi.fn(async () => json(200, { ok: true }));
    vi.stubGlobal('fetch', fetch);
    const { checkConnection } = await connection('api');
    expect(await checkConnection()).toMatch(/^Сервер доступен · \d+ мс$/);
    expect(fetch).toHaveBeenCalledWith(`${baseUrl}/v1/health`, expect.any(Object));
  });

  it('checks the Supabase sign-in service, through the gateway, in the supabase mode', async () => {
    const fetch = vi.fn(async () => json(200, { external: {} }));
    vi.stubGlobal('fetch', fetch);
    const { checkConnection } = await connection('supabase');
    expect(await checkConnection()).toMatch(/^Сервис входа доступен · \d+ мс$/);
    expect(fetch).toHaveBeenCalledWith(`${baseUrl}/auth/v1/settings`, {
      headers: { apikey: 'sb_publishable_test' },
      signal: expect.any(AbortSignal),
    });
  });
});
