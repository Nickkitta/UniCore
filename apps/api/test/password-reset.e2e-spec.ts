import {
  passwordResetLinkTtlMs,
  PasswordResetService,
} from '../src/auth/password-reset.service.js';
import { createTestApp, type TestApp } from './app.js';
import { createUser, testPassword } from './users.js';

// Roadmap 2.1: a forgotten password. The app asks for a link, the link opens a page of this
// server with a form, the form sets the new password and ends every session.
describe('password reset', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  const newPassword = 'a brand new password';
  const requestReset = (email: string) =>
    t.http().post('/v1/auth/request-password-reset').send({ email });
  const signIn = (email: string, password: string) =>
    t.http().post('/v1/auth/sign-in').send({ email, password, portal: 'student' });
  /** The form as a browser sends it: application/x-www-form-urlencoded. */
  const sendForm = (form: Record<string, string>) =>
    t.http().post('/v1/auth/reset-password').type('form').send(form);

  /** The path and query of the link in the latest mail to `email`, for supertest. */
  async function linkFor(email: string) {
    // The mail goes out in the background, after the response.
    const mail = await vi.waitFor(() => t.mailbox.assertSent({ to: email }));
    expect(mail.subject).toBe('Сброс пароля в UniCore');
    const url = mail.link('/v1/auth/reset-password');
    expect(url.origin).toBe('http://localhost:3000');
    return { path: `${url.pathname}${url.search}`, token: url.searchParams.get('token') ?? '' };
  }

  function expectLinkPageHeaders(page: { headers: Record<string, string> }) {
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect(page.headers['content-security-policy']).toContain("form-action 'self'");
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  }

  it('answers 204 for any email and mails only an existing account', async () => {
    const user = await createUser(t.db);
    await requestReset(user.email).expect(204);
    await requestReset('nobody@example.test').expect(204);

    await vi.waitFor(() => t.mailbox.assertSent({ to: user.email }));
    t.mailbox.assertNotSent({ to: 'nobody@example.test' });
    await requestReset('not an email').expect(422);
  });

  it('sets a new password through the page from the email and ends every session', async () => {
    const user = await createUser(t.db);
    const session = (await signIn(user.email, testPassword).expect(200)).body;

    await requestReset(user.email).expect(204);
    const { path, token } = await linkFor(user.email);

    const form = await t.http().get(path).expect(200);
    expectLinkPageHeaders(form);
    expect(form.text).toContain('Новый пароль');
    expect(form.text).toContain('<form method="post" action="reset-password">');
    expect(form.text).toContain(`name="token" value="${token}"`);

    const weak = await sendForm({ token, password: 'short', passwordRepeat: 'short' }).expect(422);
    expectLinkPageHeaders(weak);
    expect(weak.text).toContain('Пароль должен содержать хотя бы 8 символов.');
    const mistyped = await sendForm({
      token,
      password: newPassword,
      passwordRepeat: `${newPassword}!`,
    }).expect(422);
    expect(mistyped.text).toContain('Пароли не совпадают');
    // Neither changed anything.
    await signIn(user.email, testPassword).expect(200);

    const done = await sendForm({
      token,
      password: newPassword,
      passwordRepeat: newPassword,
    }).expect(200);
    expectLinkPageHeaders(done);
    expect(done.text).toContain('Пароль изменён');

    await signIn(user.email, newPassword).expect(200);
    const refused = await signIn(user.email, testPassword).expect(401);
    expect(refused.body.error.code).toBe('UNICORE_INVALID_CREDENTIALS');
    // The sessions signed in before the reset, the one above included, can't be renewed.
    const renewed = await t
      .http()
      .post('/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken })
      .expect(401);
    expect(renewed.body.error.code).toBe('UNICORE_AUTH_REQUIRED');

    // The link worked once.
    expect((await t.http().get(path).expect(404)).text).toContain('Ссылка недействительна');
    await sendForm({
      token,
      password: 'yet another password',
      passwordRepeat: 'yet another password',
    }).expect(404);
  });

  it('says an expired link expired, on the page and in the form', async () => {
    const user = await createUser(t.db);
    const token = await t.app
      .get(PasswordResetService)
      .issue(t.db, user.id, new Date(Date.now() - passwordResetLinkTtlMs - 1));

    const page = await t.http().get(`/v1/auth/reset-password?token=${token}`).expect(410);
    expectLinkPageHeaders(page);
    expect(page.text).toContain('Ссылка устарела');
    await sendForm({ token, password: newPassword, passwordRepeat: newPassword }).expect(410);
    await signIn(user.email, testPassword).expect(200);
  });

  it('answers a browser with a page, never JSON, for a link or a form without a token', async () => {
    const page = await t.http().get('/v1/auth/reset-password').expect(404);
    expectLinkPageHeaders(page);
    expect(page.text).toContain('Ссылка недействительна');

    const form = await sendForm({}).expect(404);
    expectLinkPageHeaders(form);
    expect(form.text).toContain('Ссылка недействительна');
  });
});
