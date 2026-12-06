import { HttpStatus } from '@nestjs/common';
import type { VerifyOutcome } from './email-verification.service.js';
import { linkPage } from './link-page.js';

interface Page {
  status: number;
  title: string;
  text: string;
}

const pages: Record<VerifyOutcome, Page> = {
  verified: {
    status: HttpStatus.OK,
    title: 'Почта подтверждена',
    text: 'Вернись в приложение UniCore и войди в аккаунт.',
  },
  already: {
    status: HttpStatus.OK,
    title: 'Почта уже подтверждена',
    text: 'Ссылка больше не нужна — просто войди в приложение UniCore.',
  },
  expired: {
    status: HttpStatus.GONE,
    title: 'Ссылка устарела',
    text: 'Ссылка из письма действует 24 часа. Открой UniCore и нажми «Отправить письмо ещё раз».',
  },
  invalid: {
    status: HttpStatus.NOT_FOUND,
    title: 'Ссылка недействительна',
    text: 'Проверь, что ссылка скопирована из письма целиком, или запроси новое письмо в приложении UniCore.',
  },
};

/**
 * The page a browser shows for the link from the email. The texts are fixed and the page
 * holds no user data and loads nothing from outside.
 */
export function verifyPage(outcome: VerifyOutcome): { status: number; html: string } {
  const { status, title, text } = pages[outcome];
  const mark = status === HttpStatus.OK ? '✓' : '!';
  return { status, html: linkPage({ title, mark, content: `<p>${text}</p>` }) };
}
