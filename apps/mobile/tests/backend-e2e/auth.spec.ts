import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import {
  errorMessages,
  type Activity,
  type Snapshot,
  type Tokens,
  personalDataConsentVersion,
} from '@unicore/shared';

import { sessionKey, type Session } from '../../src/services/session';
import {
  apiBaseUrl,
  apiFailure,
  noContent,
  routeApi,
  snapshotReply,
  type MultipartPart,
} from './fakeApi';

const savedSession = (page: Page) =>
  page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? 'null') as Session | null,
    sessionKey,
  );

// The web build against a fake /v1: no server, no accounts, no email
test('real auth UI: confirmation, failed login, session restore and refresh, server writes', async ({
  page,
}) => {
  const id = '00000000-0000-4000-8000-000000000001';
  const email = 'tester@example.test';
  const password = 'test-password-123';
  const snapshot: Snapshot = {
    version: 1,
    session: true,
    profile: {
      id,
      name: 'Никита',
      email,
      faculty: 'ИМИТ',
      course: '4',
      group: 'ПИ-231',
      bio: '',
      interests: [],
      theme: 'violet',
    },
    activities: [],
    organizations: [
      { id: '00000000-0000-4000-8000-000000000002', name: 'Код и кофе', description: '' },
    ],
    joinedIds: [],
    savedIds: [],
  };
  // The server takes the last pair it issued; a refresh rotates both tokens
  let issued = 0;
  let accessToken = '';
  let refreshToken = '';
  const issue = (): Tokens => {
    issued++;
    accessToken = `access-${issued}`;
    refreshToken = `refresh-${issued}`;
    return { accessToken, refreshToken, expiresIn: 900 };
  };
  let wrongPassword = true;
  // The parts of each upload by photo id; null if the browser hides a multipart body
  const photos = new Map<string, MultipartPart[] | null>();
  let created: Activity | undefined;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://api-maps.yandex.ru/**', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.ymaps={ready:function(fn){fn()},Map:function(){this.controls={add:function(){}};this.geoObjects={add:function(){}};this.events={add:function(name,fn){window.pickTestPoint=function(){fn({get:function(){return [48.7,44.5]}})}}};this.getCenter=function(){return [48.7,44.5]}},Placemark:function(){this.geometry={setCoordinates:function(){}}},control:{Button:function(){this.events={add:function(){}}}},geocode:function(){return Promise.resolve({geoObjects:{get:function(){return null}}})}}`,
    }),
  );
  const api = await routeApi(
    page,
    {
      'POST /auth/sign-up': () => ({ status: 201, json: { verificationRequired: true } }),
      'POST /auth/resend-verification': () => apiFailure('UNICORE_RATE_LIMIT'),
      'POST /auth/sign-in': ({ body }) => {
        const sent = body as { email: string; password: string };
        if (wrongPassword || sent.email !== email || sent.password !== password)
          return apiFailure('UNICORE_INVALID_CREDENTIALS');
        return { json: issue() };
      },
      // A refresh token works once: a replay is refused, as on the server
      'POST /auth/refresh': ({ body }) =>
        (body as { refreshToken: string }).refreshToken === refreshToken
          ? { json: issue() }
          : apiFailure('UNICORE_AUTH_REQUIRED'),
      'POST /auth/sign-out': () => noContent(),
      'GET /snapshot': () => snapshotReply(snapshot),
      'POST /photos': ({ body }) => {
        const photoId = randomUUID();
        photos.set(photoId, body as MultipartPart[] | null);
        return { status: 201, json: { id: photoId } };
      },
      'POST /activities': ({ body }) => {
        const input = body as {
          title: string;
          description: string;
          category: Activity['category'];
          startsAt: string;
          location: string;
          capacity: number;
          priceRub: number;
          coordinates: Activity['coordinates'];
          tags: string[];
          organizationId: string | null;
          photoIds: string[];
        };
        created = {
          id: randomUUID(),
          kind: 'invite',
          title: input.title,
          description: input.description,
          category: input.category,
          startsAt: input.startsAt,
          location: input.location,
          capacity: input.capacity,
          priceRub: input.priceRub,
          coordinates: input.coordinates,
          tags: input.tags,
          photoUrls: input.photoIds.map(
            (photoId) => `${apiBaseUrl}/v1/files/${photoId}?exp=4102444800&sig=test`,
          ),
          organizationId: input.organizationId,
          organizationName: snapshot.organizations!.find(
            (organization) => organization.id === input.organizationId,
          )?.name,
          host: 'Никита',
          hostId: id,
          hostInfo: 'ИМИТ · 4 курс',
          attendees: 1,
        };
        snapshot.activities.unshift(created);
        return { status: 201, json: { id: created.id } };
      },
      'GET /files/:id': ({ params, query }) => {
        const parts = photos.get(params.id);
        if (!parts || !query.get('sig')) return apiFailure('UNICORE_NOT_FOUND');
        return { contentType: 'image/jpeg', body: parts[0].bytes };
      },
      'PUT /activities/:id/membership': ({ params, body }) => {
        const joined = (body as { joined: boolean }).joined;
        snapshot.joinedIds = joined ? [params.id] : [];
        return noContent();
      },
      'PATCH /profile': ({ body }) => {
        Object.assign(snapshot.profile, body);
        return noContent();
      },
    },
    { acceptsToken: (token) => token === accessToken },
  );
  const sent = (method: string, path: string) =>
    api.requests.filter((request) => request.method === method && request.path === path);

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Попробовать без заполнения' })).toHaveCount(0);
  // Signed out: the app asks the server for nothing
  expect(api.requests).toEqual([]);

  await page.getByRole('button', { name: 'Создать аккаунт', exact: true }).click();
  await page.getByLabel('Имя', { exact: true }).fill('Никита');
  await page.getByLabel('Почта', { exact: true }).fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  // The consent box starts unchecked, and without it nothing goes to the server
  const consent = page.getByRole('checkbox', { name: 'Согласие на обработку персональных данных' });
  await expect(consent).not.toBeChecked();
  await expect(page.getByRole('link', { name: 'политикой их обработки' })).toBeVisible();
  await page.getByRole('button', { name: 'Зарегистрироваться', exact: true }).click();
  await expect(page.getByText('Отметь согласие на обработку персональных данных')).toBeVisible();
  expect(sent('POST', '/auth/sign-up')).toEqual([]);
  await consent.click();
  await expect(consent).toBeChecked();
  await page.getByRole('button', { name: 'Зарегистрироваться', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Подтверди почту' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'События', exact: true })).toHaveCount(0);
  expect(sent('POST', '/auth/sign-up')).toEqual([
    expect.objectContaining({
      token: null,
      body: { email, password, name: 'Никита', consentVersion: personalDataConsentVersion },
    }),
  ]);
  await page.getByRole('button', { name: 'Отправить письмо ещё раз' }).click();
  await expect(page.getByRole('alert')).toHaveText(errorMessages.UNICORE_RATE_LIMIT);
  expect(sent('POST', '/auth/resend-verification')).toEqual([
    expect.objectContaining({ token: null, body: { email } }),
  ]);

  await page.getByRole('button', { name: 'Перейти ко входу' }).click();
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByText('Неверная почта или пароль').first()).toBeVisible();
  await page.getByRole('alert').click();
  await expect(page.getByText('Неверная почта или пароль', { exact: true })).toBeVisible();
  expect(await savedSession(page)).toBeNull();
  wrongPassword = false;
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^События$/ })).toBeVisible();
  expect(sent('POST', '/auth/sign-in').at(-1)).toMatchObject({
    token: null,
    body: { email, password, portal: 'student' },
  });
  expect(await savedSession(page)).toMatchObject({
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
  });

  // The session survives a reload
  await page.reload();
  await expect(page.getByRole('heading', { name: /^События$/ })).toBeVisible();
  expect(sent('POST', '/auth/refresh')).toEqual([]);

  // The access token expires on the server: one refresh, then the snapshot again
  accessToken = '';
  const before = api.requests.length;
  await page.reload();
  await expect(page.getByRole('heading', { name: /^События$/ })).toBeVisible();
  await expect
    .poll(() => savedSession(page))
    .toMatchObject({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
    });
  const afterExpiry = api.requests.slice(before);
  expect(afterExpiry.filter(({ path }) => path === '/auth/refresh')).toEqual([
    expect.objectContaining({ token: null, body: { refreshToken: 'refresh-1' } }),
  ]);
  expect(afterExpiry.find(({ path }) => path === '/snapshot')?.token).toBe('access-1');
  expect(sent('GET', '/snapshot').at(-1)?.token).toBe('access-2');

  await page.getByRole('tab', { name: 'События', exact: true }).click();
  await page.getByRole('button', { name: 'Создать событие', exact: true }).first().click();
  await page.getByLabel('Название', { exact: true }).fill('Наш первый общий инвайт');
  await page.getByLabel('Место', { exact: true }).fill('Главный корпус');
  await page.getByLabel('Описание', { exact: true }).fill('Познакомимся и обсудим будущие встречи');
  await page.getByRole('button', { name: 'Код и кофе', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Добавить фото', exact: true }).click();
  await (await chooser).setFiles(['assets/unicore-logo.png', 'assets/unicore-logo.png']);
  await expect(page.getByRole('button', { name: 'Добавить фото · 2/5' })).toBeVisible();
  await page.getByRole('switch', { name: 'Платное участие' }).click();
  await page.getByLabel('Стоимость за человека, ₽').fill('500');
  await page.getByRole('button', { name: 'Добавить точку на карте' }).click();
  const map = page.frameLocator('iframe');
  await map.locator('#map').waitFor();
  await expect
    .poll(() =>
      page
        .frames()
        .find((f) => f !== page.mainFrame())
        ?.evaluate(() => typeof (window as unknown as { pickTestPoint: unknown }).pickTestPoint),
    )
    .toBe('function');
  await page
    .frames()
    .find((f) => f !== page.mainFrame())!
    .evaluate(() => (window as unknown as { pickTestPoint: () => void }).pickTestPoint());
  await expect(page.getByText('48.70000, 44.50000')).toBeVisible();
  await page.getByRole('button', { name: 'Сохранить точку', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Изменить точку на карте' })).toBeVisible();
  await page.getByRole('button', { name: 'Опубликовать событие', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Открыть: Наш первый общий инвайт', exact: true }),
  ).toBeVisible();

  // Photos first, one by one, then the event with their ids in that order
  const uploads = sent('POST', '/photos');
  expect(uploads).toHaveLength(2);
  for (const upload of uploads) expect(upload.token).toBe('access-2');
  // One JPEG in the field `file`: the web build sends what expo-image-manipulator made
  for (const parts of photos.values()) {
    expect(parts?.map(({ name, contentType }) => ({ name, contentType }))).toEqual([
      { name: 'file', contentType: 'image/jpeg' },
    ]);
    expect([...parts![0].bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  }
  const [createRequest] = sent('POST', '/activities');
  expect(api.requests.indexOf(createRequest)).toBeGreaterThan(api.requests.indexOf(uploads[1]));
  expect(createRequest.body).toMatchObject({
    title: 'Наш первый общий инвайт',
    priceRub: 500,
    organizationId: snapshot.organizations![0].id,
    coordinates: { latitude: 48.7, longitude: 44.5 },
    photoIds: [...photos.keys()],
  });
  expect(created).toMatchObject({ organizationName: 'Код и кофе' });
  await expect(page.getByRole('img', { name: 'Фото события 1' })).toBeVisible();
  await expect
    .poll(() => api.requests.filter(({ path }) => path.startsWith('/files/')).length)
    .toBeGreaterThan(0);
  await page.screenshot({ path: 'preview/posts-dark.png' });

  // View the same paid event as an attendee, verify consent precedes the write
  created!.hostId = 'another-user';
  const membership = `/activities/${created!.id}/membership`;
  await page.reload();
  await page.getByRole('button', { name: 'Открыть: Наш первый общий инвайт' }).click();
  await expect(
    page.getByText('Код и кофе', { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Участвовать · 500 ₽' }).click();
  expect(sent('PUT', membership)).toEqual([]);
  await expect(page.getByText('Запись не является оплатой', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  expect(sent('PUT', membership)).toEqual([]);
  await page.getByRole('button', { name: 'Участвовать · 500 ₽' }).click();
  await page.getByRole('button', { name: 'Записаться за 500 ₽' }).click();
  await expect(page.getByRole('button', { name: 'Отменить участие' })).toBeVisible();
  expect(sent('PUT', membership)).toEqual([
    expect.objectContaining({ token: 'access-2', body: { joined: true } }),
  ]);

  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await page.getByRole('tab', { name: 'Профиль', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Профиль', exact: true })).toBeVisible();
  await page.getByRole('radio', { name: 'Тема: Светлая' }).click();
  await expect(page.getByRole('radio', { name: 'Тема: Светлая' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  expect(sent('PATCH', '/profile')).toEqual([
    expect.objectContaining({ token: 'access-2', body: { theme: 'light' } }),
  ]);
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Тема: Светлая' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.screenshot({ path: 'preview/profile-light.png' });
  await expect(page.getByRole('button', { name: 'Сбросить демоданные' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Выйти из профиля', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Войти', exact: true })).toBeVisible();
  await expect
    .poll(() => sent('POST', '/auth/sign-out'))
    .toEqual([expect.objectContaining({ token: null, body: { refreshToken: 'refresh-2' } })]);
  expect(await savedSession(page)).toBeNull();
  await page.goto('/create');
  await expect(page.getByRole('button', { name: 'Войти', exact: true })).toBeVisible();
  expect(api.unexpected).toEqual([]);
  expect(errors).toEqual([]);
});
