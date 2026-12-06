import { HttpStatus } from '@nestjs/common';
import { minPasswordLength } from '@unicore/shared';
import { escapeHtml } from '../legal/legal-page.js';
import { linkPage } from './link-page.js';
import type { ResetLinkState, ResetOutcome } from './password-reset.service.js';

/** A page for the browser and its status. */
export interface HtmlPage {
  status: number;
  html: string;
}

const results = {
  done: {
    status: HttpStatus.OK,
    mark: '✓',
    title: 'Пароль изменён',
    text: 'Вернись в приложение UniCore и войди с новым паролем. На других устройствах тоже нужно будет войти заново.',
  },
  expired: {
    status: HttpStatus.GONE,
    mark: '!',
    title: 'Ссылка устарела',
    text: 'Ссылка из письма действует 1 час. Открой UniCore, нажми «Забыли пароль?» на экране входа и запроси новое письмо.',
  },
  invalid: {
    status: HttpStatus.NOT_FOUND,
    mark: '!',
    title: 'Ссылка недействительна',
    text: 'Ссылка уже использована или скопирована из письма не целиком. Запроси новое письмо в UniCore: «Забыли пароль?» на экране входа.',
  },
} as const;

const formErrors = {
  weak: `Пароль должен содержать хотя бы ${minPasswordLength} символов.`,
  mismatch: 'Пароли не совпадают — введи один и тот же пароль дважды.',
} as const;

/**
 * The pages of the link to set a new password: the form (200, or 422 with what is wrong with
 * the password), the result, and the problems with the link itself. The token goes back in a
 * hidden field of the form, escaped like every value from a request; the form is posted to
 * the same address without the query, so the token doesn't stay in the address bar.
 */
export function resetPasswordPage(token: string, state: ResetLinkState | ResetOutcome): HtmlPage {
  if (state === 'done' || state === 'expired' || state === 'invalid') {
    const { status, mark, title, text } = results[state];
    return { status, html: linkPage({ title, mark, content: `<p>${text}</p>` }) };
  }

  const error = state === 'valid' ? undefined : formErrors[state];
  const content = `<p>Придумай новый пароль для UniCore — не короче ${minPasswordLength} символов.</p>
  <form method="post" action="reset-password">
    <input type="hidden" name="token" value="${escapeHtml(token)}">
    <label>Новый пароль
      <input type="password" name="password" autocomplete="new-password" minlength="${minPasswordLength}" required autofocus>
    </label>
    <label>Ещё раз
      <input type="password" name="passwordRepeat" autocomplete="new-password" minlength="${minPasswordLength}" required>
    </label>
    ${error ? `<p class="error" role="alert">${error}</p>` : ''}
    <button type="submit">Сохранить пароль</button>
  </form>`;
  return {
    status: error ? HttpStatus.UNPROCESSABLE_ENTITY : HttpStatus.OK,
    html: linkPage({ title: 'Новый пароль', content }),
  };
}
