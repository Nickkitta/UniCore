import type { ChangelogEntry } from '../services/changelog';

/**
 * «Что нового» after an update: the app shows the entries newer than the last one seen, once.
 * Before a release (`npm run release:ota`, `npm run release:apk`) add an entry with the next id
 * on top, in the words of the people who use the app. A fresh install shows nothing.
 */
export const changelog: ChangelogEntry[] = [
  {
    id: 4,
    date: '2026-12-07',
    changes: [
      'Забыл пароль? На экране входа нажми «Забыли пароль?» — придёт письмо со ссылкой, по которой можно задать новый',
    ],
  },
  {
    id: 3,
    date: '2026-12-06',
    changes: [
      'Аккаунт можно удалить в профиле: вместе с ним удаляются твои события, сообщения и фото',
    ],
  },
  {
    id: 2,
    date: '2026-12-06',
    changes: [
      'При регистрации нужно отметить согласие на обработку персональных данных',
      'Внизу профиля — ссылки на политику обработки и текст согласия',
    ],
  },
  {
    id: 1,
    date: '2026-12-06',
    changes: [
      'Приложение обновляется само: новая версия скачивается в фоне и включается после перезапуска',
      'Когда нужна новая сборка, приложение покажет, что изменилось, и даст ссылку на APK',
    ],
  },
];
