import { expect, test } from '@playwright/test';
import { errorMessages } from '@unicore/shared';

import { createSeed } from '../../src/data/seed';
import { apiFailure, noContent, routeApi, snapshotReply } from './fakeApi';

test('deletes the account only with the right password, then signs out and forgets the email', async ({
  page,
}) => {
  const email = 'leaving@example.test';
  const password = 'sample-password';
  const tokens = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresIn: 900 };
  const state = createSeed();
  const snapshot = { ...state, session: true, profile: { ...state.profile, email } };
  const api = await routeApi(
    page,
    {
      'POST /auth/sign-in': () => ({ json: tokens }),
      'GET /snapshot': () => snapshotReply(snapshot),
      'DELETE /account': ({ body }) =>
        (body as { password: string }).password === password
          ? noContent()
          : apiFailure('UNICORE_WRONG_PASSWORD'),
    },
    { acceptsToken: (token) => token === tokens.accessToken },
  );
  const deletions = () => api.requests.filter((request) => request.path === '/account');

  await page.goto('/');
  await page.getByLabel('Почта', { exact: true }).fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.getByLabel('Запомнить почту на устройстве').check();
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('tab', { name: 'Профиль', exact: true }).click();

  // The first tap only asks: nothing goes to the server, and "Отмена" closes the question
  await page.getByRole('button', { name: 'Удалить аккаунт', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Удалить аккаунт?' })).toBeVisible();
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Удалить аккаунт?' })).toHaveCount(0);
  expect(deletions()).toEqual([]);

  await page.getByRole('button', { name: 'Удалить аккаунт', exact: true }).click();
  await page.getByLabel('Пароль', { exact: true }).fill('wrong-password');
  await page.getByRole('button', { name: 'Удалить навсегда', exact: true }).click();
  await expect(page.getByText(errorMessages.UNICORE_WRONG_PASSWORD).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Удалить аккаунт?' })).toBeVisible();

  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Удалить навсегда', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Твои люди рядом' })).toBeVisible();
  expect(deletions()).toEqual([
    expect.objectContaining({
      method: 'DELETE',
      token: 'access-1',
      body: { password: 'wrong-password' },
    }),
    expect.objectContaining({ method: 'DELETE', token: 'access-1', body: { password } }),
  ]);
  // The account is gone, so is the email remembered on this device
  await expect(page.getByLabel('Почта', { exact: true })).toHaveValue('');
  await page.reload();
  await expect(page.getByLabel('Почта', { exact: true })).toHaveValue('');
  expect(api.unexpected).toEqual([]);
});
