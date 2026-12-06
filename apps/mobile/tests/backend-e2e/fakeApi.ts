import type { Page, Request, Route } from '@playwright/test';
import {
  apiPrefix,
  createActivityRequestSchema,
  deleteAccountRequestSchema,
  errorBody,
  errorStatus,
  postMessageRequestSchema,
  profilePatchSchema,
  refreshTokenRequestSchema,
  requestPasswordResetRequestSchema,
  resendVerificationRequestSchema,
  setCohostRequestSchema,
  setJoinedRequestSchema,
  setSavedRequestSchema,
  signInRequestSchema,
  signUpRequestSchema,
  snapshotSchema,
  type ApiErrorCode,
  type Snapshot,
} from '@unicore/shared';

// A fake UniCore API for the browser tests: page.route answers the app at apiBaseUrl the way
// apps/api does, with the request schemas and error bodies of @unicore/shared.

/** The server the web build talks to: playwright.backend.config.ts passes it to Expo. */
export const apiBaseUrl = 'https://api.unicore.test';

type Reply = NonNullable<Parameters<Route['fulfill']>[0]>;

export type MultipartPart = { name: string; contentType: string | null; bytes: Buffer };

export type ApiRequest = {
  method: string;
  /** The path after /v1, without the query, e.g. `/activities/<id>/membership`. */
  path: string;
  query: URLSearchParams;
  /** The access token without "Bearer ", or null. */
  token: string | null;
  /** The JSON body as sent (its schema has passed), the parts of a multipart body, or undefined. */
  body: unknown;
  /** Values of the `:name` segments of the route that answered. */
  params: Record<string, string>;
  request: Request;
};

export type ApiRoutes = Record<string, (request: ApiRequest) => Reply | Promise<Reply>>;

// The schemas the server checks bodies with: a mismatch is 422 UNICORE_INVALID_INPUT
const requestSchemas: Record<string, { safeParse(value: unknown): { success: boolean } }> = {
  'POST /auth/sign-in': signInRequestSchema,
  'POST /auth/sign-up': signUpRequestSchema,
  'POST /auth/refresh': refreshTokenRequestSchema,
  'POST /auth/sign-out': refreshTokenRequestSchema,
  'POST /auth/resend-verification': resendVerificationRequestSchema,
  'POST /auth/request-password-reset': requestPasswordResetRequestSchema,
  'PATCH /profile': profilePatchSchema,
  'POST /activities': createActivityRequestSchema,
  'PUT /activities/:id/membership': setJoinedRequestSchema,
  'PUT /activities/:id/saved': setSavedRequestSchema,
  'POST /activities/:id/messages': postMessageRequestSchema,
  'PUT /activities/:id/members/:userId/cohost': setCohostRequestSchema,
  'DELETE /account': deleteAccountRequestSchema,
};

// Open routes of the server: everything else needs Authorization: Bearer
const isPublic = (path: string) =>
  path.startsWith('/auth/') || path === '/health' || path.startsWith('/files/');

/** The error body of apps/api with the status of its code. */
export const apiFailure = (code: ApiErrorCode): Reply => ({
  status: errorStatus[code],
  json: errorBody(code, `fake: ${code}`),
});

export const noContent = (): Reply => ({ status: 204 });

/** A snapshot checked against the contract first, so the fake can't drift from the server. */
export const snapshotReply = (state: Snapshot): Reply => ({ json: snapshotSchema.parse(state) });

function matchRoute(pattern: string, method: string, path: string) {
  const [patternMethod, patternPath] = pattern.split(' ');
  if (patternMethod !== method) return null;
  const names: string[] = [];
  const source = patternPath.replace(/:(\w+)/g, (_, name: string) => {
    names.push(name);
    return '([^/]+)';
  });
  const found = new RegExp(`^${source}$`).exec(path);
  if (!found) return null;
  return Object.fromEntries(
    names.map((name, index) => [name, decodeURIComponent(found[index + 1])]),
  );
}

/** The parts of a multipart/form-data body, or null when the browser didn't expose it. */
export function multipartParts(request: Request): MultipartPart[] | null {
  const type = request.headers()['content-type'] ?? '';
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(type);
  const body = request.postDataBuffer();
  if (!type.startsWith('multipart/form-data') || !boundary || !body) return null;
  const delimiter = `--${boundary[1] ?? boundary[2]}`;
  const parts: MultipartPart[] = [];
  let start = body.indexOf(delimiter);
  while (start !== -1) {
    const headersStart = start + delimiter.length;
    // `--` after the delimiter closes the body
    if (body.subarray(headersStart, headersStart + 2).toString() === '--') break;
    const headersEnd = body.indexOf('\r\n\r\n', headersStart);
    const end = body.indexOf(`\r\n${delimiter}`, headersEnd);
    if (headersEnd === -1 || end === -1) return null;
    const headers = body.subarray(headersStart, headersEnd).toString('utf8');
    parts.push({
      name: /name="([^"]*)"/.exec(headers)?.[1] ?? '',
      contentType: /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1].trim() ?? null,
      bytes: body.subarray(headersEnd + 4, end),
    });
    start = end + 2;
  }
  return parts;
}

/**
 * Answers the app at apiBaseUrl from `routes`, keyed `METHOD /path` with `:name` segments.
 * Like the server, it refuses a protected route without a token `acceptsToken` takes, and a
 * body its schema rejects. Requests no route answers get 404 and land in `unexpected`.
 */
export async function routeApi(
  page: Page,
  routes: ApiRoutes,
  { acceptsToken = () => true }: { acceptsToken?: (token: string) => boolean } = {},
) {
  const requests: Omit<ApiRequest, 'request' | 'params'>[] = [];
  const unexpected: string[] = [];
  await page.route(`${apiBaseUrl}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const prefix = `/${apiPrefix}`;
    const path = url.pathname.startsWith(`${prefix}/`) ? url.pathname.slice(prefix.length) : '';
    const authorization = request.headers()['authorization'];
    const token = authorization ? authorization.replace(/^Bearer /, '') : null;
    const isMultipart = (request.headers()['content-type'] ?? '').startsWith('multipart/');
    const body = isMultipart
      ? multipartParts(request)
      : request.postData()
        ? (request.postDataJSON() as unknown)
        : undefined;
    requests.push({ method, path, query: url.searchParams, token, body });

    const pattern = Object.keys(routes).find((key) => matchRoute(key, method, path));
    if (!pattern) {
      unexpected.push(`${method} ${url.pathname}`);
      return route.fulfill(apiFailure('UNICORE_NOT_FOUND'));
    }
    if (!isPublic(path) && !(token && acceptsToken(token)))
      return route.fulfill(apiFailure('UNICORE_AUTH_REQUIRED'));
    const schemaKey = Object.keys(requestSchemas).find((key) => matchRoute(key, method, path));
    if (schemaKey && !requestSchemas[schemaKey].safeParse(body).success)
      return route.fulfill(apiFailure('UNICORE_INVALID_INPUT'));
    const params = matchRoute(pattern, method, path)!;
    return route.fulfill(
      await routes[pattern]({
        method,
        path,
        query: url.searchParams,
        token,
        body,
        params,
        request,
      }),
    );
  });
  return { requests, unexpected };
}
