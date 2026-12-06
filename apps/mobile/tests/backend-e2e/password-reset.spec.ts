import { expect, test } from '@playwright/test';
import { errorMessages } from '@unicore/shared';

import { apiFailure, noContent, routeApi } from './fakeApi';

// Roadmap 2.1: "Забыли пароль?" asks the server for a link; the new password itself is set on
// the server's page the link opens, outside the app.
test('asks for a password reset link from the sign-in screen', async ({ page }) => {
  const email = 'forgetful@example.test';
  let limited = false;
  const api = await routeApi(page, {
    'POST /auth/request-password-reset': () =>
      limited ? apiFailure('UNICORE_RATE_LIMIT') : noContent(),
  });
  const resetRequests = () =>
    api.requests.filter((request) => request.path === '/auth/request-password-reset');

  await page.goto('/');
  await page.getByLabel('Почта', { exact: true }).fill(email.toUpperCase());
  await page.getByRole('button', { name: 'Забыли пароль?', exact: true }).click();

  // The panel takes the email typed on the form; the form itself is hidden meanwhile
  await expect(page.getByRole('heading', { name: 'Сброс пароля' })).toBeVisible();
  await expect(page.getByLabel('Пароль', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Почта', { exact: true })).toHaveValue(email.toUpperCase());

  // A malformed email doesn't go to the server
  await page.getByLabel('Почта', { exact: true }).fill('not-an-email');
  await page.getByRole('button', { name: 'Отправить ссылку', exact: true }).click();
  await expect(page.getByText('Введи почту в формате name@example.com')).toBeVisible();
  expect(resetRequests()).toEqual([]);

  await page.getByLabel('Почта', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Отправить ссылку', exact: true }).click();
  await expect(page.getByText(`Если аккаунт с почтой ${email} есть`)).toBeVisible();
  expect(resetRequests()).toEqual([
    expect.objectContaining({ method: 'POST', token: null, body: { email } }),
  ]);

  // A repeat the server refuses as too frequent says so in the panel
  limited = true;
  await page.getByRole('button', { name: 'Отправить ещё раз', exact: true }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: errorMessages.UNICORE_RATE_LIMIT }).first(),
  ).toBeVisible();
  expect(resetRequests()).toHaveLength(2);

  // Back to the form: the password field and the portal choice return
  await page.getByRole('button', { name: 'Вернуться ко входу', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Сброс пароля' })).toHaveCount(0);
  await expect(page.getByLabel('Пароль', { exact: true })).toBeVisible();
  await expect(page.getByText('Студент', { exact: true })).toBeVisible();

  // Registration has no "Забыли пароль?"
  await page.getByRole('button', { name: 'Создать аккаунт', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Забыли пароль?', exact: true })).toHaveCount(0);
  expect(api.unexpected).toEqual([]);
});
