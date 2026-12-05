import { expect, test } from '@playwright/test';

import { createSeed } from '../../src/data/seed';
import { noContent, routeApi, snapshotReply } from './fakeApi';

test('partner email survives logout, can be forgotten and never restores the password', async ({
  page,
}) => {
  const email = 'partner@example.test';
  const tokens = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresIn: 900 };
  const state = createSeed();
  const snapshot = {
    ...state,
    session: true,
    profile: {
      ...state.profile,
      id: '00000000-0000-4000-8000-000000000007',
      email,
      accountKind: 'partner' as const,
      company: 'Студия',
    },
  };
  const api = await routeApi(
    page,
    {
      'POST /auth/sign-in': () => ({ json: tokens }),
      'GET /snapshot': () => snapshotReply(snapshot),
      'POST /auth/sign-out': () => noContent(),
    },
    { acceptsToken: (token) => token === tokens.accessToken },
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Партнёр', exact: true }).click();
  await page.getByLabel('Почта', { exact: true }).fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill('sample-password');
  await page.getByLabel('Запомнить почту на устройстве').check();
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'События', exact: true })).toBeVisible();
  // The partner portal goes to the server, which refuses a student account there
  expect(api.requests.filter(({ path }) => path === '/auth/sign-in')).toEqual([
    expect.objectContaining({
      token: null,
      body: { email, password: 'sample-password', portal: 'partner' },
    }),
  ]);
  await page.reload();
  await page.getByRole('tab', { name: 'Профиль', exact: true }).click();
  await page.getByRole('button', { name: 'Выйти из профиля' }).click();
  await expect(page.getByLabel('Почта', { exact: true })).toHaveValue(email);
  await expect(page.getByRole('heading', { name: 'Кабинет партнёра' })).toBeVisible();
  await expect(page.getByLabel('Пароль', { exact: true })).toHaveValue('');
  await expect
    .poll(() => api.requests.filter(({ path }) => path === '/auth/sign-out'))
    .toEqual([expect.objectContaining({ token: null, body: { refreshToken: 'refresh-1' } })]);
  await page.getByLabel('Запомнить почту на устройстве').uncheck();
  await page.reload();
  await expect(page.getByLabel('Почта', { exact: true })).toHaveValue('');
  await expect(page.getByRole('heading', { name: 'Твои люди рядом' })).toBeVisible();
  expect(api.unexpected).toEqual([]);
});
