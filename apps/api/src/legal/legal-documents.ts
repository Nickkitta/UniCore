import { legalDocumentPath, personalDataConsentVersion } from '@unicore/shared';

// The texts of the consent and the privacy policy (task 8.9). A draft by the requirements of
// 152-FZ (part 4 of article 9 for the consent, article 18.1 for the policy): have a lawyer read
// it before the first users. A change of the consent text needs a new personalDataConsentVersion
// in packages/shared; a change of the policy, a new privacyPolicyEdition.

/** The edition of the policy; the consent's is personalDataConsentVersion. */
export const privacyPolicyEdition = '2026-12-06';

/** Who processes the data: from OPERATOR_* on the server, never from the repository. */
export interface Operator {
  name: string;
  address: string;
  email: string;
}

/** Shown while OPERATOR_* are not set. */
export const operatorPlaceholders: Operator = {
  name: '[ФИО оператора]',
  address: '[адрес оператора]',
  email: '[почта для обращений]',
};

export interface LegalSection {
  heading: string;
  paragraphs?: string[];
  items?: string[];
  /** Paragraphs after the list. */
  after?: string[];
}

export interface LegalText {
  title: string;
  /** The edition as YYYY-MM-DD. */
  edition: string;
  intro: string[];
  sections: LegalSection[];
}

/**
 * Those who process the data on behalf of the operator (part 3 of article 6). The requisites as
 * the providers publish them: timeweb.cloud/legal and the data processing agreement
 * yandex.ru/legal/cloud_dpa (checked 06.12.2026).
 */
const processors = [
  'хостинг сервера и базы данных — ООО «ТАЙМВЭБ.КЛАУД» (Timeweb Cloud), ОГРН 1227800052215, ИНН 7810945525, адрес: 420500, Республика Татарстан, м. р-н Верхнеуслонский, г. п. город Иннополис, г. Иннополис, ул. Университетская, д. 7, оф. 605;',
  'отправка писем и хранение резервных копий — ООО «Яндекс.Облако» (Yandex Cloud), ОГРН 1187746678580, ИНН 7704458262, адрес: 119021, г. Москва, ул. Льва Толстого, д. 16, пом. 528.',
];

const purposes = [
  'регистрация и вход в приложение UniCore;',
  'работа сервиса: создание событий и запись на них, общение в чатах событий, показ профиля другим пользователям приложения;',
  'отправка писем для подтверждения почты и служебных уведомлений;',
  'обеспечение безопасности и работоспособности сервиса.',
];

const data = [
  'адрес электронной почты;',
  'имя;',
  'институт, курс и группа;',
  'интересы и сведения о себе, которые указаны в профиле;',
  'для партнёров — название компании и сведения о ней;',
  'созданные события, участие в событиях и сохранённые события;',
  'сообщения в чатах событий;',
  'фотографии, загруженные к событиям;',
  'IP-адрес и технические сведения о запросах к серверу.',
];

const visibleToOthers =
  'Имя, институт, курс, группа, интересы, сведения о себе и, для партнёров, компания видны другим пользователям приложения; сообщения в чате события — его участникам.';

const formatDate = (date: string) => date.split('-').reverse().join('.');

export function consentText(operator: Operator, publicBaseUrl: string): LegalText {
  return {
    title: 'Согласие на обработку персональных данных',
    edition: personalDataConsentVersion,
    intro: [
      'Регистрируясь в приложении UniCore и отмечая согласие, я свободно, своей волей и в своём интересе даю согласие на обработку моих персональных данных на условиях ниже.',
    ],
    sections: [
      {
        heading: 'Оператор',
        paragraphs: [
          `${operator.name}, адрес: ${operator.address}, электронная почта для обращений: ${operator.email}.`,
        ],
      },
      { heading: 'Цели обработки', items: purposes },
      { heading: 'Персональные данные', items: data },
      {
        heading: 'Действия с данными',
        paragraphs: [
          'Сбор, запись, систематизация, накопление, хранение, уточнение (обновление, изменение), извлечение, использование, передача (предоставление, доступ), блокирование, удаление, уничтожение. Обработка автоматизированная, с передачей по сети интернет.',
          visibleToOthers,
        ],
      },
      {
        heading: 'Обработка по поручению оператора',
        paragraphs: [
          'Данные хранятся и обрабатываются на серверах в России. По поручению оператора их обрабатывают:',
        ],
        items: processors,
      },
      {
        heading: 'Срок действия и отзыв',
        paragraphs: [
          'Согласие действует до удаления аккаунта или до отзыва согласия.',
          `Отозвать согласие можно письмом на ${operator.email} или по адресу оператора. После отзыва обработка прекращается, а данные уничтожаются не позднее 30 дней, если иное не требует закон. Пользоваться приложением без согласия нельзя.`,
        ],
      },
      {
        heading: 'Политика обработки',
        paragraphs: [
          `Порядок обработки и защиты данных описан в политике обработки персональных данных: ${publicBaseUrl}${legalDocumentPath('privacy')}`,
        ],
      },
    ],
  };
}

export function privacyText(operator: Operator, publicBaseUrl: string): LegalText {
  return {
    title: 'Политика обработки персональных данных',
    edition: privacyPolicyEdition,
    intro: [
      `Политика определяет, как обрабатываются и защищаются персональные данные пользователей приложения UniCore. Оператор — ${operator.name}, адрес: ${operator.address}, электронная почта для обращений: ${operator.email}.`,
    ],
    sections: [
      {
        heading: 'Правовые основания',
        paragraphs: [
          `Федеральный закон от 27.07.2006 № 152-ФЗ «О персональных данных»; согласие пользователя на обработку персональных данных, которое он даёт при регистрации: ${publicBaseUrl}${legalDocumentPath('consent')}`,
        ],
      },
      { heading: 'Цели обработки', items: purposes },
      {
        heading: 'Чьи данные обрабатываются',
        paragraphs: [
          'Зарегистрированных пользователей приложения: студентов и представителей компаний-партнёров.',
        ],
      },
      { heading: 'Состав данных', items: data },
      {
        heading: 'Порядок и условия обработки',
        paragraphs: [
          'Обработка автоматизированная. Данные хранятся в базах данных на территории России. За границу данные не передаются.',
          visibleToOthers,
          'Другим лицам данные передаются только по поручению оператора или в случаях, которые прямо предусматривает закон. По поручению оператора данные обрабатывают:',
        ],
        items: processors,
      },
      {
        heading: 'Сроки обработки',
        paragraphs: [
          'Данные обрабатываются до удаления аккаунта или до отзыва согласия и уничтожаются не позднее 30 дней после этого. Резервные копии хранятся не дольше 14 дней, журналы сервера — несколько дней.',
        ],
      },
      {
        heading: 'Права пользователя',
        items: [
          'получать сведения об обработке своих персональных данных;',
          'требовать их уточнения, блокирования или уничтожения, если они неполные, устаревшие, неточные или обрабатываются незаконно;',
          'отозвать согласие на обработку;',
          'обжаловать действия оператора в Роскомнадзоре или в суде.',
        ],
        after: [
          'Удалить аккаунт вместе со всеми данными можно в приложении: «Профиль» → «Удалить аккаунт». Данные удаляются сразу, из резервных копий — в течение 14 дней.',
          `Обращения принимаются на ${operator.email} или по адресу оператора. Ответ — в течение 10 рабочих дней.`,
        ],
      },
      {
        heading: 'Меры защиты',
        items: [
          'соединение с сервером шифруется (HTTPS);',
          'пароли хранятся только в виде стойкого хеша;',
          'база данных недоступна из интернета, доступ к серверу — только по ключам;',
          'резервные копии зашифрованы;',
          'число попыток входа ограничено.',
        ],
      },
      {
        heading: 'Изменения политики',
        paragraphs: [
          `Новая редакция публикуется на этой странице. Текущая редакция — от ${formatDate(privacyPolicyEdition)}.`,
        ],
      },
    ],
  };
}
