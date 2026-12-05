import {
  apiPrefix,
  errorBodySchema,
  errorMessages,
  networkErrorMessage,
  tokensSchema,
  unknownErrorMessage,
  type ErrorCode,
  type Tokens,
} from '@unicore/shared';

import { sessionFromTokens, type Session, type SessionStore } from './session';

export const requestTimeoutMs = 15_000;

const notConfiguredMessage = 'Подключение к серверу не настроено';
const unreadableResponseMessage = 'Не удалось прочитать ответ сервера';

function textFor(code: string): string {
  return Object.prototype.hasOwnProperty.call(errorMessages, code)
    ? errorMessages[code as ErrorCode]
    : unknownErrorMessage;
}

/** The server answered with an error: `message` is the Russian text for its code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** The server's own message: for debugging, never shown to the user. */
  readonly detail: string;

  constructor(status: number, code: string, detail = '') {
    super(textFor(code));
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/** No answer from the server: no connection, the timeout, or a proxy reporting it down. */
export class NetworkError extends Error {
  constructor() {
    super(networkErrorMessage);
    this.name = 'NetworkError';
  }
}

/** Any response schema from @unicore/shared; the app checks answers without depending on zod. */
export type ResponseSchema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
};

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type ApiRequestOptions<T> = {
  /** Sent as JSON; a FormData (photo upload) goes as is, with the boundary fetch sets. */
  body?: unknown;
  /** Without a schema the request resolves to undefined. */
  schema?: ResponseSchema<T>;
  /** Send the access token and refresh it on 401. False for sign-in, sign-up and refresh. */
  auth?: boolean;
  timeoutMs?: number;
};

export type SessionChange = 'signedIn' | 'signedOut' | 'expired';

export type ApiClient = {
  /** `path` goes after /v1, e.g. `/snapshot`. */
  request<T = void>(method: HttpMethod, path: string, options?: ApiRequestOptions<T>): Promise<T>;
  /** The current session: read from the store once, then kept in memory. */
  session(): Promise<Session | null>;
  /** Keeps the tokens of a sign-in or sign-up. */
  setSession(tokens: Tokens): Promise<Session>;
  /** Forgets the session on this device; the server side is the caller's sign-out request. */
  clearSession(): Promise<void>;
  /** Renews the tokens; concurrent callers share one request. Null when signed out. */
  refresh(): Promise<Session | null>;
  onSessionChange(listener: (change: SessionChange) => void): () => void;
};

export type ApiClientOptions = {
  sessionStore: SessionStore;
  /** Defaults to EXPO_PUBLIC_API_BASE_URL. */
  baseUrl?: string;
  /** Defaults to the global fetch at call time: expo/fetch on Android and iOS since SDK 58. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
};

type RawResponse = { status: number; text: string };

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function failure({ status, text }: RawResponse): Error {
  const body = errorBodySchema.safeParse(parseJson(text));
  if (body.success) return new ApiError(status, body.data.error.code, body.data.error.message);
  // Caddy answers for an api container that is down or restarting
  if (status === 502 || status === 503 || status === 504) return new NetworkError();
  return new ApiError(status, 'UNICORE_INTERNAL', `HTTP ${status}`);
}

const authRequired = () => new ApiError(401, 'UNICORE_AUTH_REQUIRED', 'No session');

/** The server refused the refresh token: unknown, revoked, expired or replayed. */
const refusesSession = (status: number) => status >= 400 && status < 500 && status !== 429;

export function createApiClient({
  sessionStore,
  // Read with dot notation only: Expo inlines EXPO_PUBLIC_* variables at build time
  baseUrl = process.env.EXPO_PUBLIC_API_BASE_URL,
  fetch: fetchFn = (input, init) => globalThis.fetch(input, init),
  timeoutMs: defaultTimeoutMs = requestTimeoutMs,
  now = Date.now,
}: ApiClientOptions): ApiClient {
  // undefined until the store is read; null when signed out
  let current: Session | null | undefined;
  let reading: Promise<Session | null> | undefined;
  let refreshing: Promise<Session | null> | undefined;
  const listeners = new Set<(change: SessionChange) => void>();

  function emit(change: SessionChange) {
    for (const listener of [...listeners]) listener(change);
  }

  function session(): Promise<Session | null> {
    if (current !== undefined) return Promise.resolve(current);
    reading ??= sessionStore.read().then((saved) => {
      // A sign-in or sign-out while reading wins over the saved value
      if (current === undefined) current = saved;
      return current;
    });
    return reading;
  }

  async function forget(change: SessionChange) {
    current = null;
    // A value left behind fails to refresh on the next launch and is forgotten then
    await sessionStore.clear().catch(() => {});
    emit(change);
  }

  async function send(
    method: HttpMethod,
    path: string,
    body: unknown,
    accessToken: string | undefined,
    timeoutMs: number,
  ): Promise<RawResponse> {
    if (!baseUrl) throw new Error(notConfiguredMessage);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    let payload: BodyInit | undefined;
    if (typeof FormData !== 'undefined' && body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const controller = new AbortController();
    // Covers reading the body too, not only the headers
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/${apiPrefix}${path}`, {
        method,
        headers,
        body: payload,
        signal: controller.signal,
      });
      return { status: response.status, text: await response.text() };
    } catch {
      throw new NetworkError();
    } finally {
      clearTimeout(timer);
    }
  }

  async function renew(): Promise<Session | null> {
    const used = await session();
    if (!used) return null;
    let tokens: Tokens;
    try {
      tokens = await request('POST', '/auth/refresh', {
        body: { refreshToken: used.refreshToken },
        schema: tokensSchema,
        auth: false,
      });
    } catch (error) {
      // No connection, 5xx or 429 keep the session: the next request tries again
      if (!(error instanceof ApiError && refusesSession(error.status))) throw error;
      if (current !== used) return current ?? null;
      await forget('expired');
      return null;
    }
    // Signed out or in again meanwhile: these tokens belong to a session that is gone
    if (current !== used) return current ?? null;
    const next = sessionFromTokens(tokens, now());
    current = next;
    // A failed write only costs a sign-in on the next launch, not this request
    await sessionStore.write(next).catch(() => {});
    return next;
  }

  // The server takes a second refresh with the same token for a stolen copy and revokes the
  // whole session, so every request that got 401 waits for one shared refresh.
  function refresh(): Promise<Session | null> {
    refreshing ??= renew().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  }

  async function refreshAfter(usedAccessToken: string): Promise<Session | null> {
    if (refreshing) return refreshing;
    const latest = await session();
    // Another request has already refreshed: retry with its token
    return latest?.accessToken === usedAccessToken ? refresh() : latest;
  }

  async function request<T = void>(
    method: HttpMethod,
    path: string,
    { body, schema, auth = true, timeoutMs = defaultTimeoutMs }: ApiRequestOptions<T> = {},
  ): Promise<T> {
    let response: RawResponse;
    if (!auth) response = await send(method, path, body, undefined, timeoutMs);
    else {
      const used = await session();
      if (!used) throw authRequired();
      response = await send(method, path, body, used.accessToken, timeoutMs);
      if (response.status === 401) {
        const next = await refreshAfter(used.accessToken);
        if (!next) throw authRequired();
        response = await send(method, path, body, next.accessToken, timeoutMs);
        // A fresh token refused too: the session is no good
        if (response.status === 401 && current === next) await forget('expired');
      }
    }
    if (response.status < 200 || response.status >= 300) throw failure(response);
    if (!schema) return undefined as T;
    const parsed = schema.safeParse(parseJson(response.text));
    if (!parsed.success) throw new Error(unreadableResponseMessage);
    return parsed.data;
  }

  return {
    request,
    session,
    async setSession(tokens) {
      const next = sessionFromTokens(tokens, now());
      await sessionStore.write(next);
      current = next;
      emit('signedIn');
      return next;
    },
    clearSession: () => forget('signedOut'),
    refresh,
    onSessionChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
