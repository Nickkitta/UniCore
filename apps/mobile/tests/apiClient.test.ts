import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  healthResponseSchema,
  networkErrorMessage,
  unknownErrorMessage,
  type Tokens,
} from '@unicore/shared';

import {
  ApiError,
  createApiClient,
  NetworkError,
  type ApiClientOptions,
  type SessionChange,
} from '../src/services/apiClient';
import { createSessionStore, sessionKey, type Session } from '../src/services/session';

const baseUrl = 'https://api.example.test';
const signedIn: Session = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: 1 };
const renewed: Tokens = { accessToken: 'access-2', refreshToken: 'refresh-2', expiresIn: 900 };
const ok = { schema: healthResponseSchema };

type Sent = {
  method: string;
  path: string;
  token: string | null;
  body: unknown;
  init: RequestInit;
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const apiError = (status: number, code: string) =>
  json(status, { error: { code, message: `debug: ${code}` } });

const html = (status: number) =>
  new Response('<html>Bad Gateway</html>', { status, headers: { 'Content-Type': 'text/html' } });

/** A fetch that hands each request to `handle` as method, path after the base URL and token. */
function fakeFetch(handle: (sent: Sent) => Response | Promise<Response>) {
  return vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    expect(url.startsWith(`${baseUrl}/`)).toBe(true);
    const token = new Headers(init.headers).get('Authorization');
    return handle({
      method: init.method ?? 'GET',
      path: url.slice(baseUrl.length),
      token: token === null ? null : token.replace(/^Bearer /, ''),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      init,
    });
  });
}

/** Answers 200 to the renewed token, 401 to any other, and `refresh` to POST /v1/auth/refresh. */
function tokenServer(refresh: (sent: Sent) => Response | Promise<Response>) {
  return fakeFetch((sent) => {
    if (sent.path === '/v1/auth/refresh') return refresh(sent);
    return sent.token === renewed.accessToken
      ? json(200, { ok: true })
      : apiError(401, 'UNICORE_AUTH_REQUIRED');
  });
}

function setup(
  fetch: ReturnType<typeof fakeFetch>,
  { saved = signedIn, ...options }: Partial<ApiClientOptions> & { saved?: Session | null } = {},
) {
  const items = new Map<string, string>();
  if (saved) items.set(sessionKey, JSON.stringify(saved));
  const sessionStore = createSessionStore({
    getItem: async (key) => items.get(key) ?? null,
    setItem: async (key, value) => void items.set(key, value),
    removeItem: async (key) => void items.delete(key),
  });
  const client = createApiClient({ baseUrl, sessionStore, fetch, now: () => 1_000, ...options });
  const changes: SessionChange[] = [];
  client.onSessionChange((change) => changes.push(change));
  const stored = () => {
    const raw = items.get(sessionKey);
    return raw === undefined ? null : (JSON.parse(raw) as Session);
  };
  return { client, changes, stored };
}

const refreshCalls = (fetch: ReturnType<typeof fakeFetch>) =>
  fetch.mock.calls.filter(([input]) => String(input).endsWith('/v1/auth/refresh')).length;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

describe('api client', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends JSON with the access token to the base URL under /v1', async () => {
    const fetch = fakeFetch(() => new Response(null, { status: 204 }));
    const { client } = setup(fetch, { baseUrl: `${baseUrl}/` });
    await expect(
      client.request('PUT', '/activities/a1/saved', { body: { saved: true } }),
    ).resolves.toBeUndefined();
    const [input, init] = fetch.mock.calls[0];
    expect(input).toBe(`${baseUrl}/v1/activities/a1/saved`);
    expect(init?.method).toBe('PUT');
    expect(init?.body).toBe('{"saved":true}');
    expect(new Headers(init?.headers)).toEqual(
      new Headers({
        Accept: 'application/json',
        Authorization: 'Bearer access-1',
        'Content-Type': 'application/json',
      }),
    );
  });

  it('sends FormData as is, leaving the content type to fetch', async () => {
    const fetch = fakeFetch(() => json(201, { id: 'p1' }));
    const { client } = setup(fetch);
    const form = new FormData();
    form.append('file', new Blob(['jpeg']), 'photo.jpg');
    await client.request('POST', '/photos', { body: form });
    const init = fetch.mock.calls[0][1];
    expect(init?.body).toBe(form);
    expect(new Headers(init?.headers).has('Content-Type')).toBe(false);
  });

  it('parses the answer with the schema', async () => {
    const fetch = fakeFetch(() => json(200, { ok: true }));
    const { client } = setup(fetch);
    await expect(client.request('GET', '/health', ok)).resolves.toEqual({ ok: true });
  });

  it.each([
    ['another shape', json(200, { ok: 'yes' })],
    ['no JSON', html(200)],
  ])('rejects an answer of %s', async (_, response) => {
    const { client } = setup(fakeFetch(() => response));
    await expect(client.request('GET', '/health', ok)).rejects.toThrow(
      'Не удалось прочитать ответ сервера',
    );
  });

  it('refreshes once for three requests that got 401 at the same time', async () => {
    const held = deferred();
    const fetch = tokenServer(async ({ token, body }) => {
      expect(token).toBeNull();
      expect(body).toEqual({ refreshToken: 'refresh-1' });
      await held.promise;
      return json(200, renewed);
    });
    const { client, changes, stored } = setup(fetch);
    const results = Promise.all([
      client.request('GET', '/snapshot', ok),
      client.request('GET', '/activities/a1/room', ok),
      client.request('PUT', '/activities/a1/saved', { body: { saved: true }, ...ok }),
    ]);
    await vi.waitFor(() => expect(refreshCalls(fetch)).toBe(1));
    // let the other 401 answers reach the client while the refresh is still running
    await new Promise((done) => setTimeout(done, 10));
    held.resolve();
    await expect(results).resolves.toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(refreshCalls(fetch)).toBe(1);
    const tokens = fetch.mock.calls
      .map(([, init]) => new Headers(init?.headers).get('Authorization'))
      .filter((token) => token !== null);
    expect(tokens.sort()).toEqual([
      'Bearer access-1',
      'Bearer access-1',
      'Bearer access-1',
      'Bearer access-2',
      'Bearer access-2',
      'Bearer access-2',
    ]);
    const next = { accessToken: 'access-2', refreshToken: 'refresh-2', expiresAt: 901_000 };
    expect(await client.session()).toEqual(next);
    expect(stored()).toEqual(next);
    expect(changes).toEqual([]);
  });

  it('retries a 401 that arrives after a refresh with the new token, without refreshing again', async () => {
    const late = deferred();
    const fetch = fakeFetch(async ({ path, token }) => {
      if (path === '/v1/auth/refresh') return json(200, renewed);
      if (token === renewed.accessToken) return json(200, { ok: true });
      if (path === '/v1/snapshot') await late.promise;
      return apiError(401, 'UNICORE_AUTH_REQUIRED');
    });
    const { client } = setup(fetch);
    const slow = client.request('GET', '/snapshot', ok);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await expect(client.request('GET', '/activities/a1/room', ok)).resolves.toEqual({ ok: true });
    late.resolve();
    await expect(slow).resolves.toEqual({ ok: true });
    expect(refreshCalls(fetch)).toBe(1);
  });

  it('signs out when the server refuses the refresh', async () => {
    const fetch = tokenServer(() => apiError(401, 'UNICORE_AUTH_REQUIRED'));
    const { client, changes, stored } = setup(fetch);
    const results = await Promise.allSettled([
      client.request('GET', '/snapshot', ok),
      client.request('GET', '/activities/a1/room', ok),
      client.request('PATCH', '/profile', { body: { name: 'Аня' } }),
    ]);
    for (const result of results) {
      expect(result.status).toBe('rejected');
      const error = (result as PromiseRejectedResult).reason;
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status: 401, code: 'UNICORE_AUTH_REQUIRED' });
      expect(error.message).toBe('Войди в аккаунт ещё раз');
    }
    expect(refreshCalls(fetch)).toBe(1);
    expect(await client.session()).toBeNull();
    expect(stored()).toBeNull();
    expect(changes).toEqual(['expired']);
    // signed out: the next request doesn't reach the server
    const calls = fetch.mock.calls.length;
    await expect(client.request('GET', '/snapshot', ok)).rejects.toMatchObject({
      code: 'UNICORE_AUTH_REQUIRED',
    });
    expect(fetch).toHaveBeenCalledTimes(calls);
  });

  it.each([
    ['no connection', () => Promise.reject(new TypeError('Network request failed')), NetworkError],
    ['a proxy error', () => html(503), NetworkError],
    ['the rate limit', () => apiError(429, 'UNICORE_RATE_LIMIT'), ApiError],
    ['a server error', () => apiError(500, 'UNICORE_INTERNAL'), ApiError],
  ])('keeps the session when the refresh fails with %s', async (_, failure, kind) => {
    let fail = true;
    const fetch = tokenServer(() => (fail ? failure() : json(200, renewed)));
    const { client, changes, stored } = setup(fetch);
    await expect(client.request('GET', '/snapshot', ok)).rejects.toBeInstanceOf(kind);
    expect(await client.session()).toEqual(signedIn);
    expect(stored()).toEqual(signedIn);
    expect(changes).toEqual([]);
    fail = false;
    await expect(client.request('GET', '/snapshot', ok)).resolves.toEqual({ ok: true });
    expect(refreshCalls(fetch)).toBe(2);
  });

  it('signs out when the server refuses the renewed token too', async () => {
    const fetch = fakeFetch(({ path }) =>
      path === '/v1/auth/refresh' ? json(200, renewed) : apiError(401, 'UNICORE_AUTH_REQUIRED'),
    );
    const { client, changes, stored } = setup(fetch);
    await expect(client.request('GET', '/snapshot', ok)).rejects.toMatchObject({
      status: 401,
      code: 'UNICORE_AUTH_REQUIRED',
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await client.session()).toBeNull();
    expect(stored()).toBeNull();
    expect(changes).toEqual(['expired']);
  });

  it('drops the tokens of a refresh that ends after signing out', async () => {
    const held = deferred();
    const fetch = tokenServer(async () => {
      await held.promise;
      return json(200, renewed);
    });
    const { client, changes, stored } = setup(fetch);
    const pending = client.request('GET', '/snapshot', ok);
    await vi.waitFor(() => expect(refreshCalls(fetch)).toBe(1));
    await client.clearSession();
    held.resolve();
    await expect(pending).rejects.toMatchObject({ code: 'UNICORE_AUTH_REQUIRED' });
    expect(await client.session()).toBeNull();
    expect(stored()).toBeNull();
    expect(changes).toEqual(['signedOut']);
  });

  it('keeps the tokens of a sign-in and forgets them on sign-out', async () => {
    const fetch = fakeFetch(() => json(200, { ok: true }));
    const { client, changes, stored } = setup(fetch, { saved: null });
    expect(await client.session()).toBeNull();
    const next = { accessToken: 'access-2', refreshToken: 'refresh-2', expiresAt: 901_000 };
    await expect(client.setSession(renewed)).resolves.toEqual(next);
    expect(stored()).toEqual(next);
    await client.request('GET', '/snapshot', ok);
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get('Authorization')).toBe(
      'Bearer access-2',
    );
    await client.clearSession();
    expect(await client.session()).toBeNull();
    expect(stored()).toBeNull();
    expect(changes).toEqual(['signedIn', 'signedOut']);
  });

  it('asks to sign in without calling the server when there is no session', async () => {
    const fetch = fakeFetch(() => json(200, { ok: true }));
    const { client } = setup(fetch, { saved: null });
    await expect(client.request('GET', '/snapshot', ok)).rejects.toMatchObject({
      status: 401,
      code: 'UNICORE_AUTH_REQUIRED',
      message: 'Войди в аккаунт ещё раз',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends sign-in without the token and never refreshes on its 401', async () => {
    const fetch = fakeFetch(() => apiError(401, 'UNICORE_INVALID_CREDENTIALS'));
    const { client, changes } = setup(fetch);
    await expect(
      client.request('POST', '/auth/sign-in', {
        body: { email: 'a@example.com', password: 'wrong', portal: 'student' },
        auth: false,
      }),
    ).rejects.toMatchObject({
      status: 401,
      code: 'UNICORE_INVALID_CREDENTIALS',
      message: 'Неверная почта или пароль',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new Headers(fetch.mock.calls[0][1]?.headers).has('Authorization')).toBe(false);
    expect(await client.session()).toEqual(signedIn);
    expect(changes).toEqual([]);
  });

  it.each([
    ['a known code', apiError(409, 'UNICORE_FULL'), 409, 'UNICORE_FULL', 'Все места уже заняты'],
    [
      'a code newer than the app',
      apiError(409, 'UNICORE_NEW'),
      409,
      'UNICORE_NEW',
      unknownErrorMessage,
    ],
    ['a prototype key', apiError(400, 'constructor'), 400, 'constructor', unknownErrorMessage],
    ['a page instead of JSON', html(500), 500, 'UNICORE_INTERNAL', unknownErrorMessage],
  ])('turns an error with %s into its text', async (_, response, status, code, message) => {
    const { client } = setup(fakeFetch(() => response));
    const error = await client.request('PUT', '/activities/a1/membership').catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, code, message });
  });

  it('keeps the server message for debugging only', async () => {
    const { client } = setup(fakeFetch(() => apiError(409, 'UNICORE_PAST')));
    await expect(client.request('PUT', '/activities/a1/membership')).rejects.toMatchObject({
      message: 'Эта встреча уже началась',
      detail: 'debug: UNICORE_PAST',
    });
  });

  it.each([
    ['fetch fails', () => Promise.reject(new TypeError('Network request failed'))],
    ['the proxy answers 502', () => html(502)],
    ['the proxy answers 504', () => html(504)],
  ])('shows the network error when %s', async (_, respond) => {
    const { client } = setup(fakeFetch(respond));
    const error = await client.request('GET', '/snapshot', ok).catch((e) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.message).toBe(networkErrorMessage);
    expect(networkErrorMessage).toMatch(/^Не удалось связаться с сервером/);
  });

  it('gives up after 15 seconds', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetch = fakeFetch(
      ({ init }) =>
        new Promise<Response>((_, reject) => {
          signal = init.signal ?? undefined;
          signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );
    const { client } = setup(fetch);
    const result = expect(client.request('GET', '/snapshot', ok)).rejects.toThrow(
      networkErrorMessage,
    );
    await vi.advanceTimersByTimeAsync(14_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await result;
  });

  it('fails without a server address', async () => {
    const fetch = fakeFetch(() => json(200, { ok: true }));
    const { client } = setup(fetch, { baseUrl: '' });
    await expect(client.request('GET', '/snapshot', ok)).rejects.toThrow(
      'Подключение к серверу не настроено',
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});
