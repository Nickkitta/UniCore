import { expect, vi } from 'vitest';

import {
  createApiClient,
  type ApiClientOptions,
  type SessionChange,
} from '../src/services/apiClient';
import { createSessionStore, sessionKey, type Session } from '../src/services/session';

// A fake UniCore API for the tests of apiClient and httpRepository: a fetch that hands each
// request to a handler, and a client on an in-memory session store.

export const baseUrl = 'https://api.example.test';
export const signedIn: Session = {
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  expiresAt: 1,
};

export type Sent = {
  method: string;
  /** The path after the base URL, with /v1 and the query. */
  path: string;
  /** The access token without "Bearer ", or null when the request had none. */
  token: string | null;
  /** The JSON body parsed, a FormData as is, or undefined. */
  body: unknown;
  init: RequestInit;
};

export function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export const apiError = (status: number, code: string) =>
  json(status, { error: { code, message: `debug: ${code}` } });

export const noContent = () => new Response(null, { status: 204 });

function toSent(input: RequestInfo | URL, init: RequestInit = {}): Sent {
  const url = String(input);
  expect(url.startsWith(`${baseUrl}/`)).toBe(true);
  const token = new Headers(init.headers).get('Authorization');
  return {
    method: init.method ?? 'GET',
    path: url.slice(baseUrl.length),
    token: token === null ? null : token.replace(/^Bearer /, ''),
    body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    init,
  };
}

/** A fetch that hands each request to `handle` as method, path after the base URL and token. */
export function fakeFetch(handle: (sent: Sent) => Response | Promise<Response>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => handle(toSent(input, init)));
}

export type FakeFetch = ReturnType<typeof fakeFetch>;

/** The requests a fake fetch got, in order, without their RequestInit. */
export function sentRequests(fetch: FakeFetch) {
  return fetch.mock.calls.map(([input, init]) => {
    const { method, path, token, body } = toSent(input, init);
    return { method, path, token, body };
  });
}

/** A client on the fake fetch; the store starts with `saved` (signed in by default). */
export function createTestClient(
  fetch: FakeFetch,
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
