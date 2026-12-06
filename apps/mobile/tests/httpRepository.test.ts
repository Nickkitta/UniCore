import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  errorMessages,
  errorStatus,
  snapshotSchema,
  type InviteInput,
  type PhotoDraft,
  type Profile,
  type Snapshot,
  type Tokens,
  personalDataConsentVersion,
} from '@unicore/shared';

import { createSeed } from '../src/data/seed';
import { createHttpRepository, sessionRenewalMarginMs } from '../src/services/httpRepository';
import { signedOutSnapshot } from '../src/services/snapshot';
import {
  apiError,
  createTestClient,
  fakeFetch,
  json,
  noContent,
  sentRequests,
  signedIn,
  type FakeFetch,
  type Sent,
} from './fakeApi';

type Route = (sent: Sent) => Response | Promise<Response>;

const snapshot = snapshotSchema.parse({ ...createSeed(), session: true }) as Snapshot;
const tokens: Tokens = { accessToken: 'access-2', refreshToken: 'refresh-2', expiresIn: 900 };
const snapshotRequest = (token = 'access-1') => ({
  method: 'GET',
  path: '/v1/snapshot',
  token,
  body: undefined,
});

/** `routes['METHOD /v1/path']` answers its requests, GET /v1/snapshot gives `state`, the rest 204. */
function server(routes: Record<string, Route> = {}, state: Snapshot = snapshot) {
  return fakeFetch((sent) => {
    const route = routes[`${sent.method} ${sent.path}`];
    if (route) return route(sent);
    if (sent.method === 'GET' && sent.path === '/v1/snapshot') return json(200, state);
    return noContent();
  });
}

function setup(fetch: FakeFetch = server(), options: Parameters<typeof createTestClient>[1] = {}) {
  const test = createTestClient(fetch, options);
  const photoFile = vi.fn(
    (photo: PhotoDraft) => new Blob([`jpeg ${photo.uri}`], { type: 'image/jpeg' }),
  );
  // The same clock as the client of createTestClient
  const repo = createHttpRepository({
    client: test.client,
    photoFile,
    now: options.now ?? (() => 1_000),
  });
  const notified = vi.fn();
  repo.subscribe?.(notified);
  return { ...test, fetch, photoFile, repo, notified };
}

const student: Profile = {
  ...snapshot.profile,
  name: 'Аня',
  faculty: 'ИМИТ',
  course: '2',
  group: 'ПИ-231',
  bio: 'Люблю походы',
  interests: ['Спорт', 'Учёба'],
};
const partner: Profile = {
  ...snapshot.profile,
  accountKind: 'partner',
  name: 'Олег',
  faculty: '',
  course: '',
  group: '',
  bio: 'Менеджер',
  company: 'ООО Ромашка',
};

const invite = (extra: Partial<InviteInput> = {}): InviteInput => ({
  title: 'Вечер настолок',
  category: 'Общение',
  description: 'Играем в настольные игры в коворкинге',
  startsAt: new Date(Date.now() + 86_400_000).toISOString(),
  location: 'Корпус Г',
  capacity: 10,
  ...extra,
});
const photos: PhotoDraft[] = [
  { uri: 'file:///cache/one.jpg', base64: 'AAAA' },
  { uri: 'file:///cache/two.jpg', base64: 'BBBB' },
];

describe('http repository', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [
      'setTheme',
      (repo: ReturnType<typeof setup>['repo']) => repo.setTheme('forest'),
      { method: 'PATCH', path: '/v1/profile', body: { theme: 'forest' } },
      true,
    ],
    [
      'toggleSaved',
      (repo: ReturnType<typeof setup>['repo']) => repo.toggleSaved('act-1', true),
      { method: 'PUT', path: '/v1/activities/act-1/saved', body: { saved: true } },
      true,
    ],
    [
      'toggleJoined',
      (repo: ReturnType<typeof setup>['repo']) => repo.toggleJoined('act-1', false),
      { method: 'PUT', path: '/v1/activities/act-1/membership', body: { joined: false } },
      true,
    ],
    [
      'setCohost',
      (repo: ReturnType<typeof setup>['repo']) => repo.setCohost('act-1', 'user-2', true),
      {
        method: 'PUT',
        path: '/v1/activities/act-1/members/user-2/cohost',
        body: { enabled: true },
      },
      true,
    ],
    [
      'removeMember',
      (repo: ReturnType<typeof setup>['repo']) => repo.removeMember('act-1', 'user-2'),
      { method: 'DELETE', path: '/v1/activities/act-1/members/user-2', body: undefined },
      true,
    ],
    [
      'postMessage',
      (repo: ReturnType<typeof setup>['repo']) => repo.postMessage('act-1', 'Привет'),
      { method: 'POST', path: '/v1/activities/act-1/messages', body: { body: 'Привет' } },
      false,
    ],
  ])('%s sends its request with the token', async (_, call, request, reloads) => {
    const { repo, fetch } = setup();
    const result = await call(repo);
    expect(sentRequests(fetch)).toEqual([
      { ...request, token: 'access-1' },
      ...(reloads ? [snapshotRequest()] : []),
    ]);
    expect(result).toEqual(reloads ? snapshot : undefined);
  });

  it('puts ids into paths encoded', async () => {
    const { repo, fetch } = setup();
    await repo.toggleSaved('a/1', true);
    await repo.removeMember('a/1', 'u?2');
    expect(sentRequests(fetch).map(({ path }) => path)).toEqual([
      '/v1/activities/a%2F1/saved',
      '/v1/snapshot',
      '/v1/activities/a%2F1/members/u%3F2',
      '/v1/snapshot',
    ]);
  });

  it('loads the snapshot with the token', async () => {
    const { repo, fetch } = setup();
    await expect(repo.load()).resolves.toEqual(snapshot);
    expect(sentRequests(fetch)).toEqual([snapshotRequest()]);
  });

  it('answers a signed-out snapshot without calling the server when there is no session', async () => {
    const { repo, fetch } = setup(server(), { saved: null });
    const state = await repo.load();
    expect(state).toEqual(signedOutSnapshot());
    // No example account in place of a real one
    expect(state.session).toBe(false);
    expect(state.activities).toEqual([]);
    expect(state.profile.id).toBe('');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails without a server address instead of answering with local data', async () => {
    const fetch = server({ 'POST /v1/auth/sign-in': () => json(200, tokens) });
    const { repo } = setup(fetch, { baseUrl: '' });
    await expect(repo.load()).rejects.toThrow('Подключение к серверу не настроено');
    await expect(repo.signIn('ann@example.com', 'secret-1')).rejects.toThrow(
      'Подключение к серверу не настроено',
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shows the sign-in screen, not an error, when the server refuses the session', async () => {
    const fetch = server({
      'GET /v1/snapshot': () => apiError(401, 'UNICORE_AUTH_REQUIRED'),
      'POST /v1/auth/refresh': () => apiError(401, 'UNICORE_AUTH_REQUIRED'),
    });
    const { repo, changes, stored, notified } = setup(fetch);
    await expect(repo.load()).resolves.toEqual(signedOutSnapshot());
    expect(changes).toEqual(['expired']);
    expect(stored()).toBeNull();
    expect(notified).toHaveBeenCalledTimes(1);
  });

  it('keeps an error that is not about the session', async () => {
    const { repo } = setup(server({ 'GET /v1/snapshot': () => apiError(500, 'UNICORE_INTERNAL') }));
    await expect(repo.load()).rejects.toThrow(errorMessages.UNICORE_INTERNAL);
  });

  it('rejects a malformed snapshot', async () => {
    const { repo } = setup(server({ 'GET /v1/snapshot': () => json(200, { profile: {} }) }));
    await expect(repo.load()).rejects.toThrow('Не удалось прочитать ответ сервера');
  });

  it('signs in without a token, keeps the session and loads with the new token', async () => {
    const fetch = server({ 'POST /v1/auth/sign-in': () => json(200, tokens) });
    const { repo, stored, changes, notified } = setup(fetch, { saved: null });
    await expect(repo.signIn(' Ann@Example.com ', 'secret-1', 'partner')).resolves.toEqual(
      snapshot,
    );
    expect(sentRequests(fetch)).toEqual([
      {
        method: 'POST',
        path: '/v1/auth/sign-in',
        token: null,
        body: { email: 'ann@example.com', password: 'secret-1', portal: 'partner' },
      },
      snapshotRequest('access-2'),
    ]);
    expect(stored()).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' });
    expect(changes).toEqual(['signedIn']);
    expect(notified).toHaveBeenCalledTimes(1);
  });

  it('signs in through the student portal by default', async () => {
    const fetch = server({ 'POST /v1/auth/sign-in': () => json(200, tokens) });
    const { repo } = setup(fetch, { saved: null });
    await repo.signIn('ann@example.com', 'secret-1');
    expect(sentRequests(fetch)[0].body).toMatchObject({ portal: 'student' });
  });

  it('asks for the password without calling the server', async () => {
    const { repo, fetch } = setup(server(), { saved: null });
    await expect(repo.signIn('ann@example.com')).rejects.toThrow('Введи пароль');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps no session when the account belongs to the other portal', async () => {
    const fetch = server({ 'POST /v1/auth/sign-in': () => apiError(403, 'UNICORE_WRONG_PORTAL') });
    const { repo, stored, changes } = setup(fetch, { saved: null });
    await expect(repo.signIn('ann@example.com', 'secret-1', 'partner')).rejects.toThrow(
      errorMessages.UNICORE_WRONG_PORTAL,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(stored()).toBeNull();
    expect(changes).toEqual([]);
  });

  it.each([
    [
      'a wrong password',
      'UNICORE_INVALID_CREDENTIALS',
      (repo: ReturnType<typeof setup>['repo']) => repo.signIn('ann@example.com', 'wrong-1'),
      'Неверная почта или пароль',
    ],
    [
      'an email that is not confirmed',
      'UNICORE_EMAIL_NOT_CONFIRMED',
      (repo: ReturnType<typeof setup>['repo']) => repo.signIn('ann@example.com', 'secret-1'),
      'Подтверди почту',
    ],
    [
      'too many emails',
      'UNICORE_RATE_LIMIT',
      (repo: ReturnType<typeof setup>['repo']) => repo.resendConfirmation('ann@example.com'),
      errorMessages.UNICORE_RATE_LIMIT,
    ],
    [
      'too many reset requests',
      'UNICORE_RATE_LIMIT',
      (repo: ReturnType<typeof setup>['repo']) => repo.requestPasswordReset('ann@example.com'),
      errorMessages.UNICORE_RATE_LIMIT,
    ],
  ] as const)('tells %s and keeps no session', async (_, code, call, message) => {
    const fetch = server({
      'POST /v1/auth/sign-in': () => apiError(errorStatus[code], code),
      'POST /v1/auth/resend-verification': () => apiError(errorStatus[code], code),
      'POST /v1/auth/request-password-reset': () => apiError(errorStatus[code], code),
    });
    const { repo, stored, changes } = setup(fetch, { saved: null });
    await expect(call(repo)).rejects.toThrow(message);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(stored()).toBeNull();
    expect(changes).toEqual([]);
  });

  it('signs up and loads the profile when the server answers with tokens', async () => {
    const fetch = server({ 'POST /v1/auth/sign-up': () => json(201, tokens) });
    const { repo, stored } = setup(fetch, { saved: null });
    await expect(repo.signUp(' Ann@Example.com', 'long-password', 'Аня')).resolves.toEqual(
      snapshot,
    );
    expect(sentRequests(fetch)).toEqual([
      {
        method: 'POST',
        path: '/v1/auth/sign-up',
        token: null,
        body: {
          email: 'ann@example.com',
          password: 'long-password',
          name: 'Аня',
          consentVersion: personalDataConsentVersion,
        },
      },
      snapshotRequest('access-2'),
    ]);
    expect(stored()).toMatchObject({ accessToken: 'access-2' });
  });

  it('stays signed out when the email has to be confirmed first', async () => {
    const fetch = server({
      'POST /v1/auth/sign-up': () => json(201, { verificationRequired: true }),
    });
    const { repo, stored, changes } = setup(fetch, { saved: null });
    await expect(repo.signUp('ann@example.com', 'long-password', 'Аня')).resolves.toEqual(
      signedOutSnapshot(),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(stored()).toBeNull();
    expect(changes).toEqual([]);
  });

  it('sends the company and the code of a partner', async () => {
    const fetch = server({
      'POST /v1/auth/sign-up': () => json(201, { verificationRequired: true }),
    });
    const { repo } = setup(fetch, { saved: null });
    const code = '0123456789abcdef0123456789abcdef';
    await repo.signUp('oleg@example.com', 'long-password', 'Олег', {
      company: 'ООО Ромашка',
      code,
    });
    expect(sentRequests(fetch)[0].body).toEqual({
      email: 'oleg@example.com',
      password: 'long-password',
      name: 'Олег',
      partner: { company: 'ООО Ромашка', code },
      consentVersion: personalDataConsentVersion,
    });
  });

  it('asks to resend the confirmation without a token', async () => {
    const { repo, fetch } = setup(server(), { saved: null });
    await expect(repo.resendConfirmation(' Ann@Example.com ')).resolves.toBeUndefined();
    expect(sentRequests(fetch)).toEqual([
      {
        method: 'POST',
        path: '/v1/auth/resend-verification',
        token: null,
        body: { email: 'ann@example.com' },
      },
    ]);
  });

  it('asks for a password reset link without a token', async () => {
    const { repo, fetch } = setup(server(), { saved: null });
    await expect(repo.requestPasswordReset(' Ann@Example.com ')).resolves.toBeUndefined();
    expect(sentRequests(fetch)).toEqual([
      {
        method: 'POST',
        path: '/v1/auth/request-password-reset',
        token: null,
        body: { email: 'ann@example.com' },
      },
    ]);
  });

  it('forgets the session on the device, then revokes it on the server', async () => {
    let storedWhenRevoked: unknown = 'not revoked';
    const fetch = server({
      'POST /v1/auth/sign-out': () => {
        storedWhenRevoked = stored();
        return noContent();
      },
    });
    const { repo, stored, changes, notified } = setup(fetch);
    await expect(repo.signOut()).resolves.toEqual(signedOutSnapshot());
    expect(sentRequests(fetch)).toEqual([
      {
        method: 'POST',
        path: '/v1/auth/sign-out',
        token: null,
        body: { refreshToken: signedIn.refreshToken },
      },
    ]);
    expect(storedWhenRevoked).toBeNull();
    expect(stored()).toBeNull();
    expect(changes).toEqual(['signedOut']);
    expect(notified).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no connection', () => Promise.reject(new TypeError('Network request failed'))],
    ['a server error', () => apiError(500, 'UNICORE_INTERNAL')],
  ])('signs out on the device even with %s', async (_, failure) => {
    const { repo, stored } = setup(server({ 'POST /v1/auth/sign-out': failure }));
    await expect(repo.signOut()).resolves.toEqual(signedOutSnapshot());
    expect(stored()).toBeNull();
  });

  it('signs out without calling the server when there is no session', async () => {
    const { repo, fetch } = setup(server(), { saved: null });
    await expect(repo.signOut()).resolves.toEqual(signedOutSnapshot());
    expect(fetch).not.toHaveBeenCalled();
  });

  it('deletes the account with the password, then forgets the session on the device', async () => {
    const { repo, fetch, stored } = setup(server({ 'DELETE /v1/account': () => noContent() }));
    await expect(repo.deleteAccount('long-password')).resolves.toEqual(signedOutSnapshot());
    expect(sentRequests(fetch)).toEqual([
      {
        method: 'DELETE',
        path: '/v1/account',
        token: 'access-1',
        body: { password: 'long-password' },
      },
    ]);
    expect(stored()).toBeNull();
  });

  it('keeps the account and the session on a wrong password', async () => {
    const { repo, stored } = setup(
      server({ 'DELETE /v1/account': () => apiError(403, 'UNICORE_WRONG_PASSWORD') }),
    );
    await expect(repo.deleteAccount('wrong')).rejects.toThrow(errorMessages.UNICORE_WRONG_PASSWORD);
    expect(stored()).toMatchObject({ accessToken: 'access-1' });
  });

  it('asks for the password without calling the server', async () => {
    const { repo, fetch } = setup();
    await expect(repo.deleteAccount('')).rejects.toThrow('Введи пароль');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends the fields of a student profile', async () => {
    const { repo, fetch } = setup();
    await expect(repo.updateProfile(student)).resolves.toEqual(snapshot);
    expect(sentRequests(fetch)).toEqual([
      {
        method: 'PATCH',
        path: '/v1/profile',
        token: 'access-1',
        body: {
          name: 'Аня',
          faculty: 'ИМИТ',
          course: '2',
          group: 'ПИ-231',
          bio: 'Люблю походы',
          interests: ['Спорт', 'Учёба'],
        },
      },
      snapshotRequest(),
    ]);
  });

  it('sends the fields of a partner profile', async () => {
    const { repo, fetch } = setup();
    await repo.updateProfile(partner);
    expect(sentRequests(fetch)[0].body).toEqual({
      name: 'Олег',
      bio: 'Менеджер',
      company: 'ООО Ромашка',
      companyAbout: '',
    });
  });

  it.each([
    ['a student without a group', { ...student, group: ' ' }, 'Заполни имя, институт и группу'],
    ['a student without a name', { ...student, name: '' }, 'Заполни имя, институт и группу'],
    ['a student without a course', { ...student, course: '' }, 'Укажи курс от 1 до 6'],
    ['a student in course 7', { ...student, course: '7' }, 'Укажи курс от 1 до 6'],
    ['a partner without a company', { ...partner, company: ' ' }, 'Укажи имя и компанию'],
  ])('checks %s without calling the server', async (_, profile, message) => {
    const { repo, fetch } = setup();
    await expect(repo.updateProfile(profile)).rejects.toThrow(message);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('inverts the saved and joined state from the snapshot when no value is given', async () => {
    const state = { ...snapshot, savedIds: ['act-1'], joinedIds: [] };
    const fetch = server({}, state);
    const { repo } = setup(fetch);
    await repo.toggleSaved('act-1');
    await repo.toggleJoined('act-1');
    expect(sentRequests(fetch).filter(({ method }) => method === 'PUT')).toEqual([
      {
        method: 'PUT',
        path: '/v1/activities/act-1/saved',
        token: 'access-1',
        body: { saved: false },
      },
      {
        method: 'PUT',
        path: '/v1/activities/act-1/membership',
        token: 'access-1',
        body: { joined: true },
      },
    ]);
  });

  it('sends the intended membership state on repeated requests, not a toggle', async () => {
    // The server remembers the join, so a toggle would send `false` the second time
    const state: Snapshot = { ...snapshot, joinedIds: [] };
    const fetch = server(
      {
        'PUT /v1/activities/act-1/membership': ({ body }) => {
          state.joinedIds = (body as { joined: boolean }).joined ? ['act-1'] : [];
          return noContent();
        },
      },
      state,
    );
    const { repo } = setup(fetch);
    await repo.toggleJoined('act-1', true);
    await repo.toggleJoined('act-1', true);
    expect(sentRequests(fetch).filter(({ method }) => method === 'PUT')).toEqual([
      {
        method: 'PUT',
        path: '/v1/activities/act-1/membership',
        token: 'access-1',
        body: { joined: true },
      },
      {
        method: 'PUT',
        path: '/v1/activities/act-1/membership',
        token: 'access-1',
        body: { joined: true },
      },
    ]);
  });

  it('does not turn a refusal into fresh data', async () => {
    const fetch = server({
      'PUT /v1/activities/act-1/membership': () => apiError(409, 'UNICORE_FULL'),
    });
    const { repo } = setup(fetch);
    await expect(repo.toggleJoined('act-1', true)).rejects.toThrow('Все места уже заняты');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('uploads the photos one by one, then creates the event with their ids in order', async () => {
    let uploads = 0;
    const fetch = server({
      'POST /v1/photos': () => json(201, { id: `photo-${++uploads}` }),
      'POST /v1/activities': () => json(201, { id: 'event-1' }),
    });
    const { repo, photoFile } = setup(fetch);
    const input = invite({
      photos,
      priceRub: 300,
      coordinates: { latitude: 48.7, longitude: 44.5 },
      tags: ['Настолки'],
      partnerBadge: 'Стажировка',
      organizationId: 'org-1',
    });
    await expect(repo.createInvite(input)).resolves.toEqual(snapshot);
    expect(photoFile.mock.calls.map(([photo]) => photo)).toEqual(photos);
    const sent = sentRequests(fetch);
    expect(sent.map(({ method, path, token }) => `${method} ${path} ${token}`)).toEqual([
      'POST /v1/photos access-1',
      'POST /v1/photos access-1',
      'POST /v1/activities access-1',
      'GET /v1/snapshot access-1',
    ]);
    for (const [index, photo] of photos.entries()) {
      const form = sent[index].body as FormData;
      expect([...form.keys()]).toEqual(['file']);
      await expect((form.get('file') as Blob).text()).resolves.toBe(`jpeg ${photo.uri}`);
    }
    expect(sent[2].body).toEqual({
      title: input.title,
      description: input.description,
      location: input.location,
      category: input.category,
      startsAt: input.startsAt,
      capacity: 10,
      priceRub: 300,
      coordinates: { latitude: 48.7, longitude: 44.5 },
      tags: ['Настолки'],
      partnerBadge: 'Стажировка',
      organizationId: 'org-1',
      photoIds: ['photo-1', 'photo-2'],
    });
  });

  it('creates an event without photos with the defaults of the contract', async () => {
    const fetch = server({ 'POST /v1/activities': () => json(201, { id: 'event-1' }) });
    const { repo, photoFile } = setup(fetch);
    const input = invite();
    await repo.createInvite(input);
    expect(photoFile).not.toHaveBeenCalled();
    const sent = sentRequests(fetch);
    expect(sent.map(({ path }) => path)).toEqual(['/v1/activities', '/v1/snapshot']);
    expect(sent[0].body).toEqual({
      title: input.title,
      description: input.description,
      location: input.location,
      category: input.category,
      startsAt: input.startsAt,
      capacity: 10,
      priceRub: 0,
      coordinates: null,
      tags: [],
      organizationId: null,
      photoIds: [],
    });
  });

  it('checks the form without calling the server', async () => {
    const { repo, fetch, photoFile } = setup();
    await expect(repo.createInvite(invite({ title: 'Йо', photos }))).rejects.toThrow(
      'Добавь название от 5 символов',
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(photoFile).not.toHaveBeenCalled();
  });

  it('leaves the uploaded photos to the server when the event is refused', async () => {
    let uploads = 0;
    const fetch = server({
      'POST /v1/photos': () => json(201, { id: `photo-${++uploads}` }),
      'POST /v1/activities': () => apiError(409, 'UNICORE_PAST'),
    });
    const { repo } = setup(fetch);
    await expect(repo.createInvite(invite({ photos }))).rejects.toThrow(errorMessages.UNICORE_PAST);
    expect(sentRequests(fetch).map(({ method, path }) => `${method} ${path}`)).toEqual([
      'POST /v1/photos',
      'POST /v1/photos',
      'POST /v1/activities',
    ]);
  });

  it('stops at a refused photo', async () => {
    const fetch = server({ 'POST /v1/photos': () => apiError(413, 'UNICORE_FILE_TOO_LARGE') });
    const { repo } = setup(fetch);
    await expect(repo.createInvite(invite({ photos }))).rejects.toThrow(
      errorMessages.UNICORE_FILE_TOO_LARGE,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('gives a photo upload a minute instead of 15 seconds', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetch = server({
      'POST /v1/photos': ({ init }) =>
        new Promise<Response>((_, reject) => {
          signal = init.signal ?? undefined;
          signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    });
    const { repo } = setup(fetch);
    const result = expect(repo.createInvite(invite({ photos }))).rejects.toThrow(
      'Не удалось связаться с сервером',
    );
    await vi.advanceTimersByTimeAsync(59_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await result;
  });

  it('opens the room of an event', async () => {
    const room = {
      isCohost: true,
      members: [{ id: 'user-2', name: 'Оля', isCohost: false }],
      messages: [{ id: 'm1', name: 'Оля', body: 'Привет', sentAt: '2026-12-05T10:00:00.000Z' }],
    };
    const fetch = server({ 'GET /v1/activities/act-1/room': () => json(200, room) });
    const { repo } = setup(fetch);
    await expect(repo.room('act-1')).resolves.toEqual(room);
    expect(sentRequests(fetch)).toEqual([
      { method: 'GET', path: '/v1/activities/act-1/room', token: 'access-1', body: undefined },
    ]);
  });

  it('issues a partner code', async () => {
    const fetch = server({ 'POST /v1/admin/partner-codes': () => json(201, { code: 'abc123' }) });
    const { repo } = setup(fetch);
    await expect(repo.issuePartnerCode()).resolves.toBe('abc123');
    expect(sentRequests(fetch)).toEqual([
      { method: 'POST', path: '/v1/admin/partner-codes', token: 'access-1', body: undefined },
    ]);
  });

  it('refuses to reset shared data', async () => {
    const { repo, fetch } = setup();
    await expect(repo.reset()).rejects.toThrow('Сброс общих данных из приложения недоступен');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stops notifying after unsubscribing', async () => {
    const fetch = server({ 'POST /v1/auth/sign-in': () => json(200, tokens) });
    const { repo } = setup(fetch, { saved: null });
    const listener = vi.fn();
    const unsubscribe = repo.subscribe!(listener);
    await repo.signIn('ann@example.com', 'secret-1');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    await repo.signOut();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('http repository back in the foreground', () => {
  // createTestClient's clock stands at 1 000 ms; signedIn expired at 1 ms
  const expiringIn = (ms: number) => ({ ...signedIn, expiresAt: 1_000 + ms });
  const refreshRequest = {
    method: 'POST',
    path: '/v1/auth/refresh',
    token: null,
    body: { refreshToken: 'refresh-1' },
  };
  /** The server takes only the token it issued last, like after a long pause. */
  const strictServer = () =>
    server({
      'POST /v1/auth/refresh': () => json(200, tokens),
      'GET /v1/snapshot': (sent) =>
        sent.token === 'access-2' ? json(200, snapshot) : apiError(401, 'UNICORE_AUTH_REQUIRED'),
    });

  it('renews an expired session before anything else', async () => {
    const { repo, fetch, stored, changes } = setup(strictServer());
    await expect(repo.setForeground!(true)).resolves.toBeUndefined();
    expect(sentRequests(fetch)).toEqual([refreshRequest]);
    expect(stored()).toEqual({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      expiresAt: 901_000,
    });
    expect(changes).toEqual([]);
  });

  it('renews a session that expires within the margin', async () => {
    const { repo, fetch } = setup(strictServer(), {
      saved: expiringIn(sessionRenewalMarginMs - 10_000),
    });
    await repo.setForeground!(true);
    expect(sentRequests(fetch)).toEqual([refreshRequest]);
  });

  it('leaves a fresh session alone', async () => {
    const { repo, fetch } = setup(strictServer(), { saved: expiringIn(10 * 60_000) });
    await repo.setForeground!(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('calls nobody without a session or when going to the background', async () => {
    const signedOut = setup(strictServer(), { saved: null });
    await signedOut.repo.setForeground!(true);
    expect(signedOut.fetch).not.toHaveBeenCalled();
    const background = setup(strictServer());
    await background.repo.setForeground!(false);
    expect(background.fetch).not.toHaveBeenCalled();
  });

  it('keeps the session when there is no connection', async () => {
    const fetch = server({
      'POST /v1/auth/refresh': () => {
        throw new TypeError('Network request failed');
      },
    });
    const { repo, stored, changes } = setup(fetch);
    await expect(repo.setForeground!(true)).resolves.toBeUndefined();
    expect(stored()).toEqual(signedIn);
    expect(changes).toEqual([]);
  });

  it('signs out and notifies when the server refuses the session', async () => {
    const fetch = server({ 'POST /v1/auth/refresh': () => apiError(401, 'UNICORE_AUTH_REQUIRED') });
    const { repo, stored, changes, notified } = setup(fetch);
    await expect(repo.setForeground!(true)).resolves.toBeUndefined();
    expect(stored()).toBeNull();
    expect(changes).toEqual(['expired']);
    expect(notified).toHaveBeenCalledTimes(1);
  });

  it('lets the load that follows go with the new token, without a 401', async () => {
    const { repo, fetch } = setup(strictServer());
    await repo.setForeground!(true);
    await expect(repo.load()).resolves.toEqual(snapshot);
    expect(sentRequests(fetch)).toEqual([refreshRequest, snapshotRequest('access-2')]);
  });

  it('shares one refresh with a load that runs at the same time', async () => {
    const { repo, fetch } = setup(strictServer());
    const [, state] = await Promise.all([repo.setForeground!(true), repo.load()]);
    expect(state).toEqual(snapshot);
    const sent = sentRequests(fetch);
    expect(sent.filter((request) => request.path === '/v1/auth/refresh')).toHaveLength(1);
    expect(sent.at(-1)).toEqual(snapshotRequest('access-2'));
  });
});
