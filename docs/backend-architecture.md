# Архитектура сервера UniCore

Целевое устройство `apps/api` — сервера на NestJS 12, который заменил прежний облачный бэкенд. Порядок работ, задачи и проверки — в [плане перехода](backend-migration.md); этот документ описывает, как сервер устроен и почему. Если решение меняется по ходу работы, правится и этот файл, и план.

Источник правил предметной области — сервисы `apps/api` и их тесты: правила перенесены из SQL-функций прежнего бэкенда на этапе 4, сами функции и их тесты удалены в 9.2. Диаграммы — Mermaid: GitHub показывает их сразу, VS Code — с расширением для Mermaid.

## 1. Границы системы

```mermaid
flowchart LR
  user["Студент или партнёр<br/>приложение UniCore<br/>Android, web"]
  admin["Администратор<br/>CLI на сервере"]
  smtp["SMTP-провайдер"]
  backup[("S3 другого провайдера<br/>бэкапы restic")]
  tracker["Tracker.ru"]
  tg["Telegram владельца"]
  owner["Компьютер владельца<br/>release:ota, release:apk"]
  subgraph vps["VPS, docker compose"]
    caddy["Caddy<br/>TLS"]
    api["apps/api<br/>NestJS 12"]
    pg[("PostgreSQL")]
    files[("Каталог фото<br/>PHOTOS_DIR")]
    releases[("Выпуски приложения<br/>deploy/releases")]
    ops["ops<br/>задания по расписанию"]
  end
  user -- "HTTPS /v1/*, /releases/*" --> caddy
  caddy --> api
  owner -- "scp и ssh под deploy" --> releases
  api -- "манифест, android.json" --> releases
  caddy -- "файлы обновлений, APK" --> releases
  admin -- "admin:grant, seed" --> api
  api --> pg
  api --> files
  api -- "письма подтверждения" --> smtp
  pg -. "pg_dump" .-> ops
  files -. "фото" .-> ops
  ops -. "каждую ночь" .-> backup
  tracker -. "GET /v1/health раз в 5 минут" .-> caddy
  ops -- "heartbeat раз в 10 минут:<br/>диск и бэкап в порядке" --> tracker
  tracker -- "оповещения" --> tg
```

Принципы:

- **Модульный монолит.** Один процесс Nest, модули по функциям. Микросервисы и очереди не нужны: 14 таблиц и около 17 адресов.
- **Сервер — единственный источник правды.** Клиент не пишет в базу напрямую; все правила, которые раньше держали RLS и функции PL/pgSQL, живут в сервисах.
- **Процесс без состояния.** Всё хранится в PostgreSQL и каталоге фото, поэтому перезапуск и обновление безопасны. Выпуски приложения — файлы, которые сервер только читает (раздел 7.5).
- **Опрос вместо push.** Приложение, как и сейчас, перезагружает снимок раз в 15 секунд и после каждого изменения. WebSocket — после перехода (раздел 12).

## 2. Пакеты монорепозитория

```mermaid
flowchart LR
  mobile["apps/mobile<br/>Expo"]
  api["apps/api<br/>NestJS"]
  shared["packages/shared<br/>модели, справочники,<br/>контракт API на zod, коды ошибок"]
  mobile --> shared
  api --> shared
  mobile -. "HTTP /v1" .-> api
```

`packages/shared` не зависит ни от Expo и React Native, ни от Nest и Node API — только TypeScript и zod.

Пакет не собирается: Metro и Vitest компилируют его исходники сами, а собранный сервер (`node dist/main.js`) импортирует `.ts`-файлы пакета, и Node снимает с них типы сам (type stripping, без флагов с Node 22.18). Отсюда правила для кода пакета:

- относительные импорты пишутся с `.ts`;
- типы импортируются через `import type`;
- только стираемый синтаксис: без `enum`, `namespace` и параметров-свойств.

Правила проверяют `erasableSyntaxOnly` и `verbatimModuleSyntax` в его `tsconfig.json`. Node не снимает типы с файлов внутри `node_modules`; workspace-симлинк ведёт в `packages/shared`, поэтому в образе сервера пакет должен остаться workspace, а не копией в `node_modules`. Бандлер (rspack) отвергнут в задаче 2.2: лишний сборщик ради одного пакета.

Контракт лежит рядом с моделями и справочниками:

```text
packages/shared/src/
  models.ts      типы приложения и списки значений: themeIds, accountKinds, courses, activityKinds
  catalog.ts     теги, партнёрские бейджи (partnerBadges), институты и группы
  invite.ts      проверка формы создания события на клиенте
  errors.ts      русские тексты всех кодов ошибок
  api/
    prefix.ts      apiPrefix = 'v1'
    common.ts      id (UUID), почта (trim и нижний регистр), категория, строка с длиной после trim
    errors.ts      HTTP-статус каждого кода, тело ошибки
    health.ts      GET /v1/health
    auth.ts        sign-in, sign-up (с редакцией согласия), refresh, sign-out, повторное письмо, ссылка из письма, токены
    profile.ts     PATCH /v1/profile
    snapshot.ts    снимок: событие, профиль, сообщество — z.infer совпадает с models.ts
    activities.ts  создание события, запись, закладки
    rooms.ts       комната (EventRoom), сообщение, помощник
    photos.ts      ответ загрузки, параметры подписанной ссылки
    admin.ts       промокод партнёра
    releases.ts    выпуски приложения: заголовки запроса обновления, файлы current.json и android.json,
                   GET /v1/app/version, пути в RELEASES_DIR; ими пользуются и сервер, и скрипты выпуска
    legal.ts       редакция согласия на обработку персональных данных, адреса страниц согласия и политики
```

Сервер проверяет этими схемами вход (`@Body({ schema })`), приложение — разбирает ими ответы в `httpRepository`. Изменение контракта — один коммит, который правит обе стороны. Типы, выведенные из схем ответа, совпадают с `Snapshot`, `Activity` и `EventRoom` из `models.ts` — это проверяют тесты типов пакета.

## 3. Модули сервера

```mermaid
flowchart TB
  subgraph infra["Глобальная инфраструктура"]
    config["ConfigModule<br/>env и zod"]
    logger["LoggerModule<br/>nestjs-pino"]
    db["DatabaseModule<br/>Drizzle: pg или PGlite"]
    throttler["ThrottlerModule"]
    schedule["ScheduleModule"]
  end
  auth["AuthModule"]
  profile["ProfileModule"]
  activities["ActivitiesModule"]
  rooms["RoomsModule"]
  photos["PhotosModule"]
  snapshot["SnapshotModule"]
  admin["AdminModule"]
  health["HealthModule"]
  mail["MailModule"]
  storage["StorageModule"]
  seed["SeedModule"]
  releases["ReleasesModule"]
  legal["LegalModule"]
  auth --> mail
  auth --> admin
  snapshot --> photos
  photos --> storage
```

`AppModule` импортирует все модули; стрелки — зависимости между функциональными модулями. Циклов нет: проверка прав администратора — отдельный guard в `AdminModule`, а `AuthModule` берёт у него только `PartnerCodesService`.

| Модуль                        | Отвечает за                                                                                                                    | Адреса                                                                                      | Пишет в таблицы                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `AuthModule`                  | регистрация, вход, токены, подтверждение почты, удаление аккаунта, глобальный `AuthGuard`                                      | `/v1/auth/*`, `DELETE /v1/account`                                                          | `users`, `profiles` (при регистрации), `refresh_tokens`, `email_tokens`; удаление аккаунта — каскадом, и файлы фото |
| `ProfileModule`               | свой профиль и тема                                                                                                            | `PATCH /v1/profile`                                                                         | `profiles`                                                                                                          |
| `ActivitiesModule`            | создание событий, запись и отмена, закладки                                                                                    | `POST /v1/activities`, `PUT …/membership`, `PUT …/saved`                                    | `activities`, `participants`, `saved`, `photos` (привязка)                                                          |
| `RoomsModule`                 | комната события: состав, сообщения, помощники, исключение                                                                      | `GET …/room`, `POST …/messages`, `PUT …/members/:userId/cohost`, `DELETE …/members/:userId` | `messages`, `exclusions`, `participants`, `saved`                                                                   |
| `PhotosModule`                | загрузка, подписанные ссылки, раздача файлов, уборка                                                                           | `POST /v1/photos`, `GET /v1/files/:id`                                                      | `photos`, файлы                                                                                                     |
| `SnapshotModule`              | сборка снимка, только чтение                                                                                                   | `GET /v1/snapshot`                                                                          | —                                                                                                                   |
| `AdminModule`                 | права администраторов (`admin:grant`, `admin:revoke`), промокоды партнёров, `AdminGuard`                                       | `POST /v1/admin/partner-codes`                                                              | `admins`, `partner_codes`                                                                                           |
| `HealthModule`                | проверка живости сервера и базы                                                                                                | `GET /v1/health`                                                                            | —                                                                                                                   |
| `ReleasesModule`              | выпуски приложения из `RELEASES_DIR`: манифест обновлений по воздуху, текущий APK (7.5)                                        | `GET /v1/updates/manifest`, `GET /v1/app/version`                                           | — (файлы выпусков пишут скрипты на компьютере владельца)                                                            |
| `LegalModule`                 | согласие на обработку персональных данных и политика обработки: открытые HTML-страницы с данными оператора из `OPERATOR_*` (5) | `GET /v1/legal/consent`, `GET /v1/legal/privacy`                                            | —                                                                                                                   |
| `MailModule` (`@nestjs/mail`) | письма: в лог при разработке, SMTP в проде; настройка — `src/mail/mail.options.ts`                                             | —                                                                                           | —                                                                                                                   |
| `StorageModule`               | `put` / `get` / `delete` файлов: диск или память в тестах                                                                      | —                                                                                           | —                                                                                                                   |
| `SeedModule`                  | сидер: наборы тестовых данных из `apps/api/seed/`, команды `seed*` (раздел 7.4)                                                | —                                                                                           | `users`, `profiles`, `organizations`, `activities` — только строки своих наборов                                    |

Таблицу `organizations` пишет только сидер, адресов для неё нет. Справочник `groups` заполняет миграция `…_groups` (задача 6.3), и больше его не пишет никто.

**Правило владения:** писать в таблицу может только модуль из последней колонки. Читать чужие таблицы через Drizzle можно — так работает снимок, который собирает данные всех модулей одним набором запросов. Исключение — `SeedModule`: строки своих наборов (с `seed_key`) он пишет сам, в том числе в таблицы `AuthModule` и `ActivitiesModule`. Их сервисы этого не умеют: сидеру нужны постоянные id, `seed_key`, подтверждённая почта и прошедшие даты у `seed:refresh`, а ветки ради сидера в регистрации и создании событий не нужны (решение 05.12.2026). Второе исключение — удаление аккаунта (раздел 5): `AuthModule` удаляет строку `users`, внешние ключи каскадом удаляют строки других модулей, а файлы фото удаляемого стирает сам `AccountDeletionService`.

### Слои внутри модуля

```mermaid
flowchart LR
  ctrl["Controller<br/>адрес, схема входа,<br/>@CurrentUser"]
  svc["Service<br/>правила, транзакции,<br/>DomainError"]
  q["Drizzle<br/>db/schema.ts,<br/>*.queries.ts"]
  ctrl --> svc --> q
```

- Контроллер только связывает HTTP с сервисом: читает проверенный вход и текущего пользователя, вызывает один метод сервиса.
- Сервис не знает об HTTP: не бросает `HttpException`, а бросает `DomainError('UNICORE_FULL')`. Поэтому те же сервисы вызывают CLI-команды и сидер.
- Отдельного слоя репозиториев нет: запросы Drizzle и так типизированы. Большие запросы на чтение лежат рядом с сервисом в `*.queries.ts`.
- Транзакция открывается в сервисе. Вспомогательные функции принимают `tx`, чтобы шаги одного сценария шли в одной транзакции.

```ts
async setJoined(userId: string, activityId: string, joined: boolean) {
  await this.db.transaction(async (tx) => {
    const [activity] = await tx
      .select()
      .from(activities)
      .where(eq(activities.id, activityId))
      .for('update');
    if (!activity || (await isExcluded(tx, activityId, userId))) {
      throw new DomainError('UNICORE_NOT_FOUND');
    }
    // организатор, партнёр, начавшееся событие, свободные места — раздел 7.1
  });
}
```

## 4. Путь запроса

```mermaid
flowchart TD
  req["HTTP-запрос"] --> log["pino-http<br/>id запроса, маскировка секретов"]
  log --> guard["AuthGuard, глобальный<br/>Bearer JWT, пропускает @Public()"]
  guard --> thr["AuthThrottlerGuard на AuthController<br/>лимиты на /v1/auth/*"]
  thr --> pipe["StandardSchemaValidationPipe<br/>схемы из packages/shared"]
  pipe --> ctrl["Controller"]
  ctrl --> svc["Service"]
  svc --> dbn[("PostgreSQL или PGlite")]
  svc --> ok["JSON или 204"]
  thr -- "429 UNICORE_RATE_LIMIT" --> filter["Фильтр исключений<br/>{ error: { code, message } }"]
  guard -- "401 UNICORE_AUTH_REQUIRED" --> filter
  pipe -- "422 UNICORE_INVALID_INPUT" --> filter
  svc -- "DomainError" --> filter
```

Все ошибки выходят через один глобальный фильтр `ApiExceptionFilter` (`src/common/api-exception.filter.ts`, подключается в `app.setup.ts`) в формате `{ "error": { "code": "UNICORE_FULL", "message": "…" } }`. Фильтр ловит и то, что брошено вне контроллеров: неизвестный адрес под `/v1` и ошибки разбора тела. Исключения Nest и его пакетов он переводит в код по HTTP-статусу, поэтому `ThrottlerException` и `PayloadTooLargeException` не нужно перечислять по классам:

| Откуда                                                           | Код                      | HTTP                            |
| ---------------------------------------------------------------- | ------------------------ | ------------------------------- |
| `DomainError` из сервиса или `InputValidationPipe`               | код ошибки               | по таблице из `packages/shared` |
| схема входа не прошла                                            | `UNICORE_INVALID_INPUT`  | 422                             |
| битый JSON, неверный `%` в адресе (400 от Express) и другие 4xx  | `UNICORE_INVALID_INPUT`  | 422                             |
| нет или неверный токен доступа                                   | `UNICORE_AUTH_REQUIRED`  | 401                             |
| guard вернул `false` (`ForbiddenException`)                      | `UNICORE_FORBIDDEN`      | 403                             |
| лимит частоты                                                    | `UNICORE_RATE_LIMIT`     | 429                             |
| неизвестный адрес под `/v1`                                      | `UNICORE_NOT_FOUND`      | 404                             |
| файл больше лимита multer или JSON больше 100 КБ                 | `UNICORE_FILE_TOO_LARGE` | 413                             |
| любая другая ошибка, в том числе исключение Nest со статусом 5xx | `UNICORE_INTERNAL`       | 500, стек только в логе         |

`message` у кодов, кроме `UNICORE_INTERNAL`, — текст исключения (у `DomainError` по умолчанию — русский текст кода из `errorMessages`); у 500 — всегда `Internal server error`. Адреса вне `/v1` в контракт не входят: Nest ставит свой обработчик «не найдено» только под глобальным префиксом, и на них отвечает Express своей страницей 404.

Полный список кодов — в разделе «Контракт API» [плана](backend-migration.md#контракт-api), в коде — `errorStatus` в `packages/shared/src/api/errors.ts`.

**Что проверяет схема, а что сервис.** Схема входа проверяет форму данных и ограничения одного поля: длины после trim, диапазоны, списки значений, UUID, формат даты. Её ошибка — всегда 422 `UNICORE_INVALID_INPUT`, в `message` перечислены поля с путями (`partner.company: …`, `id: …`). Контроллер получает уже разобранное значение: строки обрезаны, почта в нижнем регистре, значения по умолчанию подставлены, лишние поля отброшены. Сервис проверяет то, у чего есть свой код (`UNICORE_WEAK_PASSWORD`, `UNICORE_INVALID_TAGS`, `UNICORE_INVALID_PHOTOS`, `UNICORE_PAST`, `UNICORE_INVALID_GROUP`, `UNICORE_INVALID_CODE`), и всё, что зависит от базы или текущего пользователя. Поэтому в схемах `tags` и `photoIds` — просто массивы, а пароль при регистрации — просто строка. Конвейер — `InputValidationPipe` в `src/common/`, наследник `StandardSchemaValidationPipe`, подключается в `app.setup.ts`.

## 5. Авторизация

### Токены

| Токен             | Формат                                      | Срок     | Где хранится                                                  |
| ----------------- | ------------------------------------------- | -------- | ------------------------------------------------------------- |
| доступа           | JWT HS256 (`jose`), `sub` — id пользователя | 15 минут | только у клиента                                              |
| обновления        | 32 случайных байта, base64url               | 30 дней  | у клиента; в базе — sha256 и семья (одна семья — одна сессия) |
| ссылка из письма  | 32 случайных байта                          | 24 часа  | в базе — sha256                                               |
| промокод партнёра | 32 hex-символа                              | 7 дней   | в базе — sha256 от `lower(trim(code))`                        |

В токене доступа нет ролей: права администратора проверяются по таблице `admins` на каждом запросе к `/v1/admin/*`, поэтому `admin:revoke` действует сразу. Пароли — argon2id (`@node-rs/argon2`) не слабее минимума OWASP: 19 МиБ памяти, 2 прохода, 1 поток. Для несуществующей почты сервер всё равно проверяет пароль против заранее вычисленного хеша, чтобы время ответа не выдавало, есть ли аккаунт.

Почта хранится и ищется в виде `normalizeEmail` из `packages/shared` (trim и нижний регистр): на этой функции построена `emailSchema`, а сервис применяет её сам — для CLI и сидера, которые обходят схемы. Пароль короче `minPasswordLength` (8, тоже в `packages/shared`) сервис отклоняет кодом 422 `UNICORE_WEAK_PASSWORD`. Аккаунт и профиль пишутся одной транзакцией; хеш считается до неё. Занятую почту ловит `insert … on conflict (email) do nothing`: пустой результат — 409 `UNICORE_EMAIL_TAKEN`, поэтому две одновременные регистрации с одной почтой не создадут двух аккаунтов.

### Вход и обновление сессии

```mermaid
sequenceDiagram
  autonumber
  participant App as Приложение
  participant API as AuthModule
  participant DB as PostgreSQL
  App->>API: POST /v1/auth/sign-in {email, password, portal}
  API->>DB: пользователь по почте
  API->>API: argon2id, портал, подтверждение почты
  API->>DB: refresh_tokens: новая семья, sha256 токена
  API-->>App: accessToken, refreshToken, expiresIn
  Note over App: токены в SecureStore, на web — в AsyncStorage
  App->>API: GET /v1/snapshot, Bearer
  API-->>App: 401 UNICORE_AUTH_REQUIRED — токен доступа истёк
  App->>API: POST /v1/auth/refresh {refreshToken}
  API->>DB: найти по хешу FOR UPDATE, отметить used_at, выдать следующий в той же семье
  API-->>App: новая пара токенов
  App->>API: повтор GET /v1/snapshot
```

Клиент (`apps/mobile/src/services/apiClient.ts`, задача 7.2 плана) обновляет токен один раз на все запросы, получившие 401 одновременно: они ждут общий промис обновления, а запрос, получивший 401 уже после обновления, повторяется с новым токеном. Повтор — один раз. Сессию на устройстве стирает только отказ сервера в обновлении (4xx, кроме 429) или 401 на новый токен; сбой сети, таймаут, 5xx и 429 её оставляют, и следующий запрос пробует обновить снова. При возврате приложения из фона `CampusProvider` вызывает `setForeground(true)`, и `httpRepository` заранее обновляет токен, если до конца его срока меньше 30 секунд (задача 7.5): снимок после долгой паузы уходит сразу с новым токеном, без лишнего 401. Обновление общее с запросами, получившими 401 в это время, поэтому сервер не примет его за повтор.

Адреса — `AuthController` (`src/auth/auth.controller.ts`): `sign-up` отвечает 201, `sign-in` и `refresh` — 200 с парой токенов, `sign-out` — 204 без тела. Регистрацию и вход ведёт `AuthService`, обновление и выход — `TokensService`.

- Вход проверяет по порядку: пароль, портал, подтверждение почты — только при `AUTH_REQUIRE_EMAIL_VERIFICATION=true`, неподтверждённая почта даёт 403 `UNICORE_EMAIL_NOT_CONFIRMED`. Пароль идёт первым, иначе по одной почте можно было бы узнать тип аккаунта.
- Неверный пароль и неизвестная почта дают одно и то же 401 `UNICORE_INVALID_CREDENTIALS`. Для неизвестной почты пароль проверяется против хеша случайной строки с теми же параметрами argon2id (`verifyPasswordOrDummy` в `src/auth/password.ts`); `UsersService` вычисляет его при старте, поэтому и первый вход отвечает не быстрее обычного.
- Аккаунт другого типа, чем портал, — 403 `UNICORE_WRONG_PORTAL`; сессия не создаётся.
- Каждый вход открывает новую семью refresh-токенов: на двух устройствах — две независимые сессии.

### Жизнь токена обновления

```mermaid
stateDiagram-v2
  [*] --> Active: вход или обновление
  Active --> Used: обновление — выдан следующий токен семьи
  Active --> Revoked: выход или отзыв семьи
  Active --> Expired: прошло 30 дней
  Used --> Revoked: предъявлен повторно — отзыв всей семьи и 401
  Revoked --> [*]
  Expired --> [*]
```

Повторное предъявление использованного токена значит, что его кто-то скопировал. Сервер отзывает всю семью, и обоим владельцам копий приходится входить заново.

Код — `TokensService` (`src/auth/tokens.service.ts`) и функции токена доступа в `src/auth/access-token.ts`; ими же подписывает тестовый помощник `authHeader(user)`.

- В базе хранится sha256 от строки токена, как её прислал клиент: мусор на входе просто не находится.
- Обновление — одна транзакция: строка токена берётся `FOR UPDATE`, затем либо `used_at` и следующий токен той же семьи (срок 30 дней отсчитывается заново), либо отказ. Неизвестный, отозванный и истёкший токен — 401 `UNICORE_AUTH_REQUIRED`.
- При повторе отзыв семьи коммитится, и только потом сервис бросает 401: ошибка внутри транзакции откатила бы отзыв. Повтор пишется в лог `warn` с id сессии и пользователя, без токена.
- Два одновременных обновления одним токеном идут по очереди из-за блокировки строки, и второе выглядит как повтор: сессия отзывается. Поэтому клиент обновляет токен один раз на все запросы, получившие 401.
- Выход (`revoke`) отзывает семью предъявленного токена; неизвестный токен молча пропускается, чтобы выход был идемпотентным.
- Токен доступа проверяется только как HS256 с обязательными `sub` и `exp`; любая ошибка проверки — 401 `UNICORE_AUTH_REQUIRED`.

### Регистрация и подтверждение почты

```mermaid
sequenceDiagram
  autonumber
  participant App as Приложение
  participant API as AuthModule
  participant DB as PostgreSQL
  participant Mail as MailModule
  App->>API: POST /v1/auth/sign-up {email, password, name, partner?, consentVersion}
  API->>DB: одна транзакция: users с редакцией согласия, profiles, для партнёра — погасить промокод
  alt AUTH_REQUIRE_EMAIL_VERIFICATION=false
    API-->>App: токены
  else подтверждение включено
    API->>DB: email_tokens: sha256 ссылки, 24 часа
    API->>Mail: письмо со ссылкой /v1/auth/verify?token=…
    Note over Mail: при разработке ссылка печатается в консоль
    API-->>App: { verificationRequired: true }
    App->>API: GET /v1/auth/verify?token=… из браузера
    API->>DB: users.email_verified_at, ссылка погашена
    API-->>App: HTML «Почта подтверждена»
  end
```

Код — `EmailVerificationService` (`src/auth/email-verification.service.ts`) и страница `src/auth/verify-page.ts`; промокод гасит `PartnerCodesService` (`src/admin/partner-codes.service.ts`).

- **Согласие на обработку персональных данных** (152-ФЗ, задача 8.9) — первое, что проверяет `AuthService.signUp`, ещё до пароля и почты.
  - `consentVersion` из запроса должна совпасть с `personalDataConsentVersion` из `packages/shared/src/api/legal.ts`. Иначе — 422 `UNICORE_CONSENT_REQUIRED`, аккаунт не создаётся. Поле в схеме необязательное, поэтому запрос без него получает понятный код, а не `UNICORE_INVALID_INPUT`.
  - Редакция и время принятия записываются в `users.consent_version` и `consent_accepted_at`. У аккаунтов до 8.9 и у аккаунтов сидера эти поля пустые.
  - Новый текст согласия — это новое значение `personalDataConsentVersion`: так видно, какой текст принял каждый.
  - Тексты согласия и политики обработки — открытые страницы `GET /v1/legal/consent` и `GET /v1/legal/privacy` (`LegalModule`, `src/legal/`). Это HTML без входа, как страница ссылки из письма. ФИО, адрес оператора и почта для обращений берутся из `OPERATOR_*`, а не из репозитория: адрес физлица не должен лежать в git. Без этих переменных на страницах стоят заглушки, а сервер пишет предупреждение при первом открытии страницы.
  - В приложении флажок согласия на экране регистрации по умолчанию снят, и без него запрос не уходит. Ссылки открывают обе страницы в браузере; в профиле тоже есть ссылки на оба документа.

- Партнёр регистрируется с `partner: { company, code }`. В транзакции регистрации после строк `users` и `profiles` (профиль партнёра с компанией) `PartnerCodesService.redeem` гасит код одним запросом: `update partner_codes set used_at, used_by where code_hash = sha256(lower(trim(code))) and used_at is null and expires_at > now() returning`. Пустой результат — 422 `UNICORE_INVALID_CODE`, транзакция откатывается вместе с аккаунтом. Из двух одновременных регистраций с одним кодом вторая ждёт блокировку строки и после повторной проверки `used_at is null` не находит её. Код гасится после вставки пользователя, потому что на него ссылается `used_by`; поэтому при занятой почте (409 `UNICORE_EMAIL_TAKEN`) код остаётся непогашенным.
- Токен ссылки — 32 случайных байта в base64url; в `email_tokens` — sha256, назначение `verify_email`, срок 24 часа. При регистрации он пишется в той же транзакции, что аккаунт и профиль (колбэк `inTransaction` у `UsersService.create`).
- Письмо уходит в фоне после коммита: ответ не ждёт SMTP, а время ответа не выдаёт, есть ли аккаунт. Ошибка отправки пишется в лог с id пользователя, без ссылки; пользователь просит письмо ещё раз. Ссылка строится из `PUBLIC_BASE_URL`.
- `GET /v1/auth/verify` — страница для браузера: подтверждено — 200 «Почта подтверждена»; почта уже подтверждена (повторный переход или почтовый сканер, открывший ссылку первым) — 200 «Почта уже подтверждена», ничего не меняется; ссылка просрочена — 410; неизвестна — 404. Без `token` — 422 JSON по схеме контракта. Заголовки `Cache-Control: no-store` и `Referrer-Policy: no-referrer` — адрес содержит токен.
- `POST /v1/auth/resend-verification` всегда отвечает 204. Новое письмо уходит, только если аккаунт есть, почта не подтверждена и последней ссылке больше минуты; строка пользователя берётся `FOR UPDATE`, поэтому из одновременных запросов письмо одно. Старые ссылки работают до своего срока.
- Почта — пакет `@nestjs/mail`, настройка в `src/mail/mail.options.ts`: `MAIL_TRANSPORT=smtp` — `SmtpTransport` по `SMTP_URL`, `console` — `LogMailTransport`, которому передан логгер, поднимающий текст письма с `debug` до `log`, иначе при `LOG_LEVEL=info` ссылки в консоли не видно. В тестах `createTestApp()` подменяет транспорт на `InMemoryMailTransport` (`mailbox`).

### Сброс пароля

Задача 2.1 [плана развития](roadmap.md). Решения владельца от 07.12.2026: новый пароль вводится на странице сервера в браузере, а не в приложении, поэтому выпуск идёт по воздуху, без нового APK. Уже выданные токены доступа после сброса доживают свой срок.

```mermaid
sequenceDiagram
  participant App as Приложение
  participant API as api
  participant Mail as Почта
  participant Browser as Браузер
  App->>API: POST /v1/auth/request-password-reset {email}
  API-->>App: 204 всегда
  API-)Mail: письмо со ссылкой (в фоне, если аккаунт есть)
  Browser->>API: GET /v1/auth/reset-password?token=…
  API-->>Browser: форма нового пароля (токен не тратится)
  Browser->>API: POST /v1/auth/reset-password (форма)
  API-->>Browser: «Пароль изменён»: новый хеш, сессии отозваны
```

- Код: `PasswordResetService` (`src/auth/password-reset.service.ts`), страницы — `src/auth/reset-password-page.ts`. Общая рамка страниц ссылок из писем — `link-page.ts`, выдача токена письма — `email-tokens.ts`; ими же пользуется подтверждение почты.
- Токен — такой же, как у подтверждения: 32 случайных байта в base64url, в `email_tokens` только sha256. Назначение `reset_password`, срок 1 час. `verify` и сброс ищут токен с учётом назначения, поэтому ссылка одного назначения не работает для другого.
- `POST /v1/auth/request-password-reset` всегда отвечает 204. Письмо уходит, только если аккаунт с такой почтой есть, и не чаще раза в минуту: строка пользователя берётся `FOR UPDATE`, как при повторной отправке подтверждения. Письмо получает и неподтверждённая почта: переход по ссылке доказывает владение ящиком.
- `GET /v1/auth/reset-password?token=…` показывает форму (200), «Ссылка устарела» (410) или «Ссылка недействительна» (404, в том числе для использованной). Токен при этом не тратится, так что почтовый сканер, открывший ссылку первым, ничего не ломает.
- Форма — обычный HTML без JavaScript: `POST /v1/auth/reset-password` с полями `token`, `password`, `passwordRepeat` (`application/x-www-form-urlencoded`, разборщик Express включён в Nest по умолчанию). Токен идёт скрытым полем, а не в адресе. У полей схемы пустые значения по умолчанию, поэтому браузер всегда получает страницу, а не 422 в JSON.
- Порядок проверок: сначала ссылка (просроченная так и называется, какой бы ни был пароль), затем пароль — не короче 8 символов (правило регистрации) и одинаковый в обоих полях. Иначе — та же форма с ошибкой и 422, ничего не меняется, ссылка продолжает работать.
- Успех — одна транзакция: токен `FOR UPDATE` и повторная проверка, новый `password_hash` (argon2id считается до транзакции), `email_verified_at`, если почта ещё не подтверждена, все неиспользованные ссылки сброса пользователя гасятся, все его `refresh_tokens` отзываются (`TokensService.revokeAll`). В лог пишется `Password reset` с id пользователя. Ответ — 200 «Пароль изменён».
- **Токены доступа не отзываются:** `AuthGuard` проверяет только подпись и срок. Уже выданный токен работает до `ACCESS_TTL` (15 минут), а обновить сессию нельзя. Проверка `iat` по полю в `users` означала бы запрос к базе на каждый вызов API; если понадобится «выйти на всех устройствах сразу», это место для неё.
- Заголовки страниц ссылок из писем (и `verify`): `no-store`, `no-referrer`, `X-Frame-Options: DENY` и CSP `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`. Страницу нельзя встроить в чужой сайт, а форма отправляется только на этот сервер. `passwordRepeat` добавлен в пути маскировки логов.
- В приложении под полем пароля есть «Забыли пароль?». Кнопка открывает панель: почта, «Отправить ссылку», ответ «если аккаунт есть, письмо отправлено». В режиме `mock` и при регистрации кнопки нет.

### Удаление аккаунта

Задача 8.10: отзыв согласия по 152-ФЗ — данные уничтожаются, а не обезличиваются. Решение владельца от 06.12.2026: удалять сразу и полностью.

- **Как удаляется.** `AccountDeletionService` (`src/auth/account-deletion.service.ts`) в одной транзакции выполняет `delete from users`. Внешние ключи сами удаляют:
  - профиль, сессии, ссылки из писем, права администратора;
  - события, которые человек создал, — вместе с участниками, закладками, исключениями, чатом и фото;
  - его участие и закладки в чужих событиях и его сообщения в чужих чатах.

  У промокодов ссылка на человека обнуляется (`set null`).

- **Файлы фото** — его собственные и фото его событий — сервис стирает из `FileStorage` после коммита. Файл без строки безвреден, строка без файла была бы битой ссылкой.
- **Сообщества.** Если человек владел сообществом, оно удаляется тоже, а его события остаются без сообщества. Команда об этом пишет. Сейчас сообщества бывают только у аккаунтов сидера.
- **Из приложения** — `DELETE /v1/account` с паролем: «Профиль» → «Удалить аккаунт» → пароль → «Удалить навсегда». Ответ 204, приложение забывает сессию и запомненную почту.
  - Неверный пароль — 403 `UNICORE_WRONG_PASSWORD`, а не 401: на 401 клиент обновил бы сессию и мог бы её забыть.
  - Адрес ограничен `AuthThrottlerGuard`, как вход: украденный токен доступа не позволяет подбирать пароль.
  - Пока токен доступа не истёк, следующий запрос с ним после удаления получает 401.
- **По письму** — команда `account:delete <почта>`. С ключом `--id <id>` она удаляет аккаунт по id: это нужно после восстановления из бэкапа.
- **Журнал удалений** — строка `Account deleted` в логе `api`: id и количество удалённого, без персональных данных. Бэкапы хранятся 14 дней, а база восстанавливается целиком, поэтому после `restore` аккаунты, удалённые после снимка, возвращаются. Их удаляют снова по id из этих строк (`deploy/README.md`).
- **Ограничение:** вместе с аккаунтом исчезают исключения из событий, и исключённый может зарегистрироваться заново.

### Доступ к адресам

- Глобальный `AuthGuard` (`src/auth/auth.guard.ts`, `APP_GUARD` в `AuthModule`) проверяет `Authorization: Bearer <токен>` на всех адресах и кладёт в запрос `{ userId }`; контроллер получает его через `@CurrentUser()` (`src/common/current-user.decorator.ts`). Схема `Bearer` — без учёта регистра, токен — одно слово; нет заголовка, другая схема или токен не прошёл `verifyAccessToken` — 401 `UNICORE_AUTH_REQUIRED`. Свой guard, а не первый пакет Nest `@nestjs/authentication`: тот сам выдаёт токены, ведёт сессии и хеширует пароли и заменил бы весь этот раздел (решение 03.12.2026).
- Guard работает до pipe: запрос без токена получает 401, даже если тело или параметры неверны, — тело чужого запроса не разбирается. На неизвестный адрес guard не срабатывает: там 404 `UNICORE_NOT_FOUND`. Глобальный guard идёт раньше guards контроллера, в том числе `AuthThrottlerGuard`.
- `@Public()` (`src/common/public.decorator.ts`) снимает проверку — токен на таком адресе не читается вовсе: `health`, `sign-in`, `sign-up`, `refresh`, `sign-out`, `resend-verification`, `verify`, `request-password-reset`, `reset-password` (страница и форма) и `GET /v1/files/:id` — у последнего вместо токена подпись в ссылке.
- `@AdminOnly()` с `AdminGuard` (`src/admin/admin.guard.ts`) закрывает `/v1/admin/*`: guard работает после глобального `AuthGuard`, читает право из `admins` на каждый запрос (токен ролей не несёт, поэтому `admin:revoke` действует сразу) и отвечает не-администратору 403 `UNICORE_FORBIDDEN`.
- Тест 3.8 (`test/auth-guard.e2e-spec.ts`) обходит маршруты из метаданных контроллеров (`test/routes.ts`), поэтому новый адрес без `@Public()` автоматически попадает под проверку, а новый открытый адрес нужно явно добавить в список ожидаемых открытых.

## 6. База данных

### Схема

```mermaid
erDiagram
  users ||--|| profiles : "профиль"
  users ||--o{ refresh_tokens : "сессии"
  users ||--o{ email_tokens : "ссылки из писем"
  users ||--o| admins : "права"
  users ||--o{ partner_codes : "выдал или погасил"
  profiles ||--o{ organizations : "владеет"
  profiles ||--o{ activities : "организует"
  organizations |o--o{ activities : "от имени"
  activities ||--o{ participants : "участники"
  profiles ||--o{ participants : "участвует"
  activities ||--o{ saved : "в закладках"
  profiles ||--o{ saved : "сохранил"
  activities ||--o{ exclusions : "исключённые"
  profiles ||--o{ exclusions : "исключён"
  activities ||--o{ messages : "комната"
  profiles ||--o{ messages : "автор"
  profiles ||--o{ photos : "загрузил"
  activities |o--o{ photos : "до 5"
  groups |o..o{ profiles : "проверка в сервисе"

  users {
    uuid id PK
    text email UK "lower и trim"
    text password_hash "argon2id"
    timestamptz email_verified_at "null — не подтверждена"
    text consent_version "редакция принятого согласия"
    timestamptz consent_accepted_at
    timestamptz created_at
  }
  refresh_tokens {
    uuid id PK
    uuid user_id FK
    uuid family_id "одна сессия"
    bytea token_hash UK "sha256"
    timestamptz expires_at
    timestamptz used_at
    timestamptz revoked_at
    timestamptz created_at
  }
  email_tokens {
    bytea token_hash PK "sha256"
    uuid user_id FK
    text purpose "verify_email | reset_password"
    timestamptz expires_at
    timestamptz used_at
    timestamptz created_at
  }
  admins {
    uuid user_id PK, FK
    timestamptz granted_at
  }
  partner_codes {
    bytea code_hash PK "sha256"
    uuid issued_by FK "set null"
    uuid used_by FK "set null"
    timestamptz expires_at
    timestamptz used_at
  }
  profiles {
    uuid id PK, FK "равен users.id"
    text account_kind "student или partner"
    text name "1-40"
    text faculty "до 80"
    text course "пусто или 1-6"
    text group_name "до 20"
    text bio "до 300"
    text[] interests "из категорий"
    text theme "violet, forest, light"
    text company "до 80, у партнёра обязательна"
    text company_about "до 400"
    text seed_key UK
    timestamptz created_at
  }
  groups {
    text faculty PK
    text group_name PK
  }
  organizations {
    uuid id PK
    uuid owner_id FK
    text name "2-80"
    text description "до 500"
    text seed_key UK
    timestamptz created_at
  }
  activities {
    uuid id PK
    uuid host_id FK
    uuid organization_id FK "set null"
    text kind "event или invite"
    text title "5-80"
    text description "15-1500"
    text category "из категорий"
    timestamptz starts_at
    text location "3-120"
    int capacity "2-100"
    int price_rub "0-1000000"
    float8 latitude "обе или ни одной"
    float8 longitude
    text[] tags "до 4 из eventTags"
    bool featured
    text partner_badge
    text seed_key UK
    timestamptz created_at
  }
  participants {
    uuid activity_id PK, FK
    uuid user_id PK, FK
    bool is_cohost
    timestamptz created_at
  }
  saved {
    uuid activity_id PK, FK
    uuid user_id PK, FK
    timestamptz created_at
  }
  exclusions {
    uuid activity_id PK, FK
    uuid user_id PK, FK
    timestamptz created_at
  }
  messages {
    uuid id PK
    uuid activity_id FK
    uuid author_id FK
    text body "1-1000 после trim"
    timestamptz sent_at
  }
  photos {
    uuid id PK "имя файла"
    uuid owner_id FK
    uuid activity_id FK "null — не прикреплено"
    smallint position "0-4"
    int size_bytes
    timestamptz created_at
  }
```

Внешние ключи на пользователя и событие — `on delete cascade`; `organization_id`, `issued_by` и `used_by` — `on delete set null`. Идентификаторы — `uuid` с `gen_random_uuid()`, время — `timestamptz`.

### Что проверяет база, а что сервис

База держит то, что видно по одной строке; сервис — правила, которым нужны другие строки или текущий пользователь.

| В базе: CHECK, UNIQUE, внешние ключи                                          | В сервисе                                                                     |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| длины и диапазоны полей, списки значений (`kind`, `category`, `theme`, бейдж) | дата события в будущем                                                        |
| координаты: обе пустые или обе в пределах                                     | теги — из `eventTags` и без повторов                                          |
| у партнёра есть компания, а институт, курс и группа пустые                    | пара институт–группа есть в `groups`, если изменилась (пустая пара допустима) |
| не больше одной записи и одной закладки на пару событие–пользователь          | свободные места под `SELECT … FOR UPDATE`                                     |
| не больше 5 фото: `position` 0–4 и `unique (activity_id, position)`           | фото принадлежат автору и ещё не прикреплены                                  |
| почта уникальна                                                               | доступ к комнате, права помощника, исключение, публикация от сообщества       |

Список тегов не дублируется в CHECK: источник — `eventTags` в `packages/shared`, и база не должна расходиться с ним при изменении справочника.

Правило партнёра `ProfileService` проверяет и сам, до записи, чтобы ответить 422, а не 500 от CHECK. Поле чужого типа аккаунта может быть только пустым: у партнёра — институт, курс и группа, у студента — компания и её описание. Иначе ответ — 422 `UNICORE_INVALID_INPUT`. Пустые строки допустимы, поэтому клиент может прислать профиль целиком.

### Индексы

- `activities (created_at desc, id)` — порядок ленты; `(host_id)`, `(organization_id)`, `(starts_at)`.
- `participants (user_id)`, `saved (user_id)`, `exclusions (user_id)` — «мои» списки в снимке.
- `organizations (owner_id)` — свои сообщества в снимке.
- `messages (activity_id, sent_at desc, id desc)` — последние 100 сообщений комнаты.
- `refresh_tokens (family_id)`, `refresh_tokens (user_id)`; `email_tokens (user_id, created_at desc)` — ограничение повторной отправки письма.
- Фото события ищутся по `unique (activity_id, position)`, отдельный индекс по `activity_id` не нужен; частичный `photos (created_at) where activity_id is null` — уборка неприкреплённых.

### Отличия от схемы прежнего бэкенда

| Было                                                   | Стало                                                                                           |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `auth.users` и сессии облачной авторизации             | свои `users`, `refresh_tokens`, `email_tokens`                                                  |
| префикс `unicore_` (база общая с другими приложениями) | без префикса                                                                                    |
| `activities.photo_paths text[]` и Storage              | таблица `photos`: владелец, привязка, порядок; файлы на диске                                   |
| владелец удалял своё неприкреплённое фото из Storage   | маршрута удаления нет: неприкреплённые фото убирает сервер через сутки                          |
| триггеры: регистрация партнёра, проверка группы        | код сервиса в той же транзакции                                                                 |
| RLS и функции `security definer` с `auth.uid()`        | `AuthGuard` и сервисы; пользователь базы у сервера — владелец своей схемы, не суперпользователь |
| —                                                      | новые поля: `partner_codes.used_by`, `exclusions.created_at`, `admins.granted_at`               |

### Миграции

Схема описана в `apps/api/src/db/schema.ts` (Drizzle 1.0). `npm -w apps/api run db:generate` создаёт папку миграции `apps/api/drizzle/<время>_<имя>/` с `migration.sql` и `snapshot.json`, она коммитится. Применённую миграцию не правят: изменения — новой миграцией.

Сервер сам применяет недостающие миграции при старте, до того как начнёт принимать запросы, — при разработке, в тестах и в проде одинаково. Если миграция не прошла, сервер не стартует. Причина — PGlite: его папку данных может открыть только один процесс, и отдельный `db:migrate` при работающем `start:dev` её испортил бы. `db:migrate` (drizzle-kit, та же таблица `drizzle.__drizzle_migrations`) остаётся для ручного запуска при остановленном сервере.

Списки значений в CHECK берутся из `packages/shared` — тех же, что проверяют схемы API: категории, темы, виды аккаунта и события, курс, бейджи партнёров. Литералом в `schema.ts` остаются только назначения одноразовых токенов из писем (`verify_email`, `reset_password` — миграция `…_password_reset`). Если список или порядок значений поменяется, `db:generate` создаст миграцию с новым CHECK.

Справочник групп — данные, а не схема: его заполняет пользовательская миграция `20261204223916_groups` (`db:generate -- --custom`), один `insert` пар `starterGroups` из `packages/shared/src/catalog.ts`. Сам `db:generate` изменение каталога не заметит, поэтому `src/db/database.spec.ts` сверяет таблицу после миграций со `starterGroups`: если каталог поменялся без новой миграции, тест падает. Новая миграция добавляет или удаляет пары; на выбранные раньше группы профилей она не влияет — пару проверяет сервис, и только когда она меняется.

## 7. Ключевые сценарии

### 7.1 Запись на событие

```mermaid
sequenceDiagram
  autonumber
  participant App as Приложение
  participant C as ActivitiesController
  participant S as ActivitiesService
  participant DB as PostgreSQL
  App->>C: PUT /v1/activities/:id/membership {joined: true}
  C->>S: setJoined(userId, id, true)
  S->>DB: BEGIN, затем SELECT события FOR UPDATE
  Note over S,DB: параллельные записи на это событие ждут здесь
  S->>DB: исключён? организатор? партнёр? уже участник? началось?
  S->>DB: занято = место организатора-студента + участники
  alt мест нет
    S->>DB: ROLLBACK
    S-->>C: DomainError UNICORE_FULL
    C-->>App: 409
  else место есть
    S->>DB: INSERT participants, затем COMMIT
    C-->>App: 204
  end
  App->>C: GET /v1/snapshot
```

Повторная запись ничего не меняет — запрос задаёт желаемое состояние, поэтому его безопасно повторить после обрыва сети. Блокировка строки события делает проверку мест и вставку атомарными: тест 4.10 шлёт 20 параллельных записей на 4 свободных места и ждёт ровно 4 успеха.

### 7.2 Событие с фотографиями

```mermaid
sequenceDiagram
  autonumber
  participant App as Приложение
  participant P as PhotosModule
  participant A as ActivitiesModule
  participant FS as Каталог фото
  participant DB as PostgreSQL
  loop до 5 фото
    App->>P: POST /v1/photos, multipart, поле file, JPEG до 5 МиБ
    P->>P: сигнатура JPEG
    P->>FS: записать файл
    P->>DB: INSERT photos, activity_id = null
    P-->>App: { id }
  end
  App->>A: POST /v1/activities {…, photoIds}
  A->>DB: BEGIN, затем INSERT activities
  A->>DB: UPDATE photos SET activity_id, position WHERE свои и не прикреплены
  alt обновлено меньше строк, чем photoIds
    A->>DB: ROLLBACK
    A-->>App: 422 UNICORE_INVALID_PHOTOS
  else все фото подошли
    A->>DB: COMMIT
    A-->>App: { id }
  end
  App->>P: GET /v1/files/:id?exp=…&sig=… — ссылка из снимка
  P->>P: проверить HMAC и срок
  P->>FS: прочитать файл
  P-->>App: image/jpeg
```

Если создание события не удалось, загруженные фото остаются неприкреплёнными, и через 24 часа их удаляет уборка: на сервере — каждый час в начале часа (`@nestjs/schedule`, задача `photos-cleanup`), вручную — команда `photos:cleanup`; фото уходит в течение часа после того, как ему исполнились сутки. Сначала удаляется строка, потом файл: файл без строки безвреден, а строка без файла дала бы битую ссылку; файл, который не удалось удалить, пишется в лог и остаётся. С привязкой к событию уборка не пересекается: `DELETE … WHERE activity_id IS NULL` и `UPDATE … WHERE activity_id IS NULL` упираются в блокировку одной строки, и вторая видит изменённое условие — фото либо прикреплено, либо удалено (а событие получает 422).

Приложение (`apps/mobile/src/services/httpRepository.ts`, задача 7.3 плана) грузит фото по одному через `apiClient`, чтобы `photoIds` шли в порядке автора, с таймаутом 60 секунд вместо 15. В `FormData` на телефоне кладётся `File` из `expo-file-system` (он реализует `Blob`; так документация SDK 58 описывает загрузку через `expo/fetch`), на web — `Blob` из base64 (`photoFile.web.ts`). Если создание события не удалось, клиент фото не удаляет.

**Удаления по запросу нет.** Ни один маршрут не удаляет фото и не меняет его привязку: клиент фото не удаляет, а неприкреплённые убирает уборка. Прикреплённое фото уходит только каскадом вместе с событием или аккаунтом, а маршрутов для этого тоже нет. `DELETE /v1/photos/:id` — 404 `UNICORE_NOT_FOUND`, как любой неизвестный адрес. Тест `test/attached-photos.e2e-spec.ts` перечисляет маршруты под `/v1/photos` и `/v1/files` и все DELETE-маршруты приложения: новый ломает тест, и что станет с фото, решается осознанно (задача 5.6).

**Подписанная ссылка:** `sig = base64url(HMAC-SHA256(FILES_SECRET, id + "." + exp))`. `exp` — начало часа через один: ссылка, выданная в 14:00–14:59, действует до 16:00, то есть больше часа и не больше двух. Поэтому снимки, которые приложение запрашивает каждые 15 секунд, в течение часа отдают одну и ту же ссылку, и картинка берётся из кеша, а не скачивается заново. Ответ файла — `Cache-Control: private, max-age=3600` и `X-Content-Type-Options: nosniff`. Сначала проверяется подпись (403 `UNICORE_BAD_SIGNATURE`), потом база: неприкреплённое фото не отдаётся никому, даже с верной подписью (404) — ссылки на него не выдаются. В логе запросов подпись маскируется (`sig=[Redacted]`).

### 7.3 Снимок

`GET /v1/snapshot` собирается в одной транзакции только для чтения с уровнем `repeatable read`, чтобы счётчики и списки были согласованы, как в прежней SQL-функции. Запросы:

1. свой профиль с почтой и `isAdmin`;
2. справочник `groups`;
3. свои сообщества;
4. события без тех, откуда пользователь исключён, — с организатором, сообществом и числом участников без текущего пользователя одним запросом (`left join` и коррелированный подзапрос `count`, без N+1);
5. фото этих событий по порядку — подписанные ссылки в `photoUrls`;
6. `joinedIds` и `savedIds`.

Путей к файлам фото в событии нет: интерфейс читает только `photoUrls` (прежнее поле `photoPaths` удалено из `Activity` в 9.1). Формулы `attendees`, `hostInfo` и партнёрских полей — в задаче 4.6 плана.

### 7.4 Сидер

Наполняет базу набором тестовых данных: `apps/api/seed/starter.json` — 12 студентов, 4 сообщества, 16 событий. Формат набора — тот же, что у прежнего сидера.

```mermaid
flowchart LR
  set["набор JSON"] --> plan["buildSeedPlan<br/>проверка, постоянные id"]
  plan --> check["проверка владения<br/>только чтение"]
  check --> file["пароли новых аккаунтов<br/>в файл, pending"]
  file --> tx["одна транзакция:<br/>проверка ещё раз,<br/>insert … on conflict do nothing"]
  tx --> done["в файле — created"]
```

- **Код:** `src/seed/`. План — `seed-plan.ts`, файл паролей — `seed-accounts.ts`, запись — `SeedService` в `SeedModule`. Команды — `src/cli/seed.commands.ts`.
- **Постоянные id.** `buildSeedPlan` выводит id из пространства имён набора, типа и ключа строки (`seedId`: sha1 → UUID, как у прежнего сидера) и метит строки `seed_key` вида `<набор>:<тип>:<ключ>`. Поэтому повторный запуск находит свои строки и добавляет только недостающие.
- **Проверка набора** — до базы: длины, списки значений из `packages/shared`, связи, почта только `@example.com`, пара институт–группа из `starterGroups`, даты. Ошибка — `DomainError('UNICORE_INVALID_INPUT')` с именем строки.
- **Владение.** Сидер не трогает чужое. Если под id или `seed_key` набора лежит строка с другой меткой, если у аккаунта набора другая почта или почта набора занята другим аккаунтом, — это конфликт: ничего не пишется, даже файл паролей. Существующие строки набора не меняются: правки названий и профилей сохраняются.
- **Аккаунты.** У каждого нового аккаунта случайный пароль. Файл `<SEED_ACCOUNTS_DIR>/<набор>.accounts.json` пишется до транзакции со статусом `pending`, после коммита статус меняется на `created`. Если запуск упал, следующий берёт те же пароли. Почта подтверждена, вход — сразу. Пароли в консоль не выводятся. Если файл потерян, пароли существующих аккаунтов неизвестны, и `seed` сообщает, сколько их.
- **`seed:refresh`** — то же, что `seed`, и ещё переносит `starts_at` событий набора на даты от `--start-date` (по умолчанию сегодня по Волгограду): `update … where id = … and seed_key = …`.
- **`seed:preview`** проверяет набор и печатает события, не открывая базу. Поэтому он работает без `.env` и при запущенном сервере: `runCommand` не создаёт приложение для `OfflineCommand`, а `AppModule` импортирует только для команд с базой.

### 7.5 Обновление приложения

Задача 8.12. Установленный APK обновляется двумя путями:

- **По воздуху** — новый JS-код и картинки без нового APK. `expo-updates` в APK при каждом холодном запуске спрашивает `GET /v1/updates/manifest` (протокол Expo Updates v1). Новое обновление скачивается в фоне и включается при следующем запуске или сразу — по кнопке «Перезапустить» на плашке.
- **Новым APK** — когда меняется нативная часть. Приложение спрашивает `GET /v1/app/version` при запуске и при возврате из фона (не чаще раза в 30 минут):
  - `versionCode` ниже текущего — окно «Доступна версия …» со списком изменений и кнопкой «Позже» (до следующего запуска);
  - ниже `minVersionCode` — экран «Обновите приложение» без «Позже».

  «Скачать» открывает APK в браузере, Android ставит его поверх, и вход сохраняется: ключ подписи EAS тот же, а `versionCode` растёт с каждой сборкой (`autoIncrement`, `appVersionSource: remote`).

```mermaid
sequenceDiagram
  participant owner as Компьютер владельца
  participant releases as deploy/releases
  participant caddy as Caddy
  participant api as api
  participant app as Приложение
  owner->>owner: release:ota — expo export, манифест, подпись ключом
  owner->>releases: scp файлов, затем mv current.json
  app->>caddy: GET /v1/updates/manifest с runtime version и id текущего кода
  caddy->>api: прокси
  api->>releases: читает current.json своей runtime version
  api-->>app: 200 манифест и expo-signature, или 204
  app->>caddy: GET /releases/assets/… — файлы, которых у телефона нет
  caddy->>releases: file_server
  app->>app: проверяет подпись и хеши, новый код — со следующего запуска
```

- **Совместимость.** Обновление приходит только APK с той же runtime version. Политика `fingerprint` считает её хешем нативной части: зависимости с нативным кодом и их версии, `app.json` и файлы, на которые он ссылается. `apps/mobile/fingerprint.config.js` повторяет пресет `balanced` и вдобавок исключает npm-скрипты: иначе правка `lint` отрезала бы выданные APK от обновлений. Нового APK требуют библиотека с нативным кодом, SDK Expo, `app.json`, иконки и сам `fingerprint.config.js`. Содержимое сертификата в хеш не входит, поэтому новый сертификат — только под новым именем файла.
- **Подпись.** Закрытый ключ лежит на компьютере владельца (`%USERPROFILE%\.unicore\update-keys`, копия — в менеджере паролей). Сертификат `apps/mobile/certs/certificate.pem` встроен в APK (`updates.codeSigningCertificate`). Скрипт подписывает манифест RSA-SHA256 при выпуске; сервер хранит строку манифеста с подписью и отдаёт их байт в байт. Манифест с чужой подписью приложение отвергает, поэтому даже взломанный сервер не разошлёт свой код. Потерянный ключ — новый APK с новым сертификатом для всех.
- **Каталог выпусков** — `deploy/releases` на сервере. Он смонтирован только для чтения: в `api` как `/releases` (`RELEASES_DIR`), в Caddy как `/srv/releases`.

  ```text
  assets/<sha256-base64url>.<ext>                 файлы обновлений, общие для всех выпусков → /releases/assets/*
  apk/unicore-<version>-<versionCode>.apk          APK → /releases/apk/*
  android.json                                     текущий APK: versionCode, minVersionCode, runtime version, изменения
  updates/android/<runtime>/current.json           текущее обновление: манифест строкой и подпись
  updates/android/<runtime>/history/…              копии прежних выпусков
  ```

  Сервер читает только `current.json` и `android.json`, базы нет. Файлы отдаёт Caddy: так работает докачка по Range, а перезапуск `api` не обрывает скачивание. Скрипт сначала кладёт файлы, затем заменяет `current.json` или `android.json` одним `mv`: читатель видит старый файл или новый, а все файлы нового манифеста уже на месте. В restic каталог не входит: обновление пересобирается из git, APK хранятся у владельца, а телефоны без каталога продолжают работать на своём коде.

- **Какое обновление новее** — решает `createdAt` манифеста. Телефон берёт обновление, только если оно новее запущенного; у кода, встроенного в APK, это время сборки. Поэтому откат — повторный выпуск предыдущего коммита, а `release:ota` сверяет часы компьютера с сервером.
- **Скрипты выпуска** (`apps/mobile/scripts/release/`, команды `npm run release:ota` и `release:apk` из корня) работают на компьютере владельца, а не командой сервера: экспорту нужны исходники приложения, а ключ не должен попадать на сервер. `release:ota` экспортирует код с `EXPO_PUBLIC_*` профиля `preview` из `eas.json` (не из `.env`) и отказывается выпускать незакоммиченный код или обновление для runtime version, которой нет у текущего APK. После загрузки он проверяет, что телефон получит: манифест через Caddy, подпись и хеш каждого файла. `release:apk` берёт готовую сборку EAS (её ссылки живут две недели), сверяет её runtime version с компьютером и проверяет ссылку на APK.
- **Без EAS Update.** CDN Expo может не открываться из российских мобильных сетей (решение владельца 06.12.2026). EAS только собирает APK.
- **Будущая production-сборка** с тем же `updates.url` и той же runtime version получила бы обновления preview. До неё нужен свой канал (`updates.requestHeaders` с `expo-channel-name` и папка на сервере) или свой адрес.

## 8. Конфигурация

Переменные проверяются zod-схемой при старте; без обязательной сервер не запускается и называет её.

| Переменная                                            | По умолчанию            | Назначение                                                                                                                                                                                          |
| ----------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                | `3000`                  | порт HTTP                                                                                                                                                                                           |
| `DATABASE_URL`                                        | —                       | Postgres (`postgres://` или `postgresql://`); пустая или не заданная — PGlite в `PGLITE_DIR`. Для разработки — `docker-compose.dev.yml`                                                             |
| `PGLITE_DIR`                                          | `.local/pgdata`         | файлы PGlite для разработки, путь от текущего каталога (`apps/api` у скриптов `npm -w`); `memory://` — база в памяти, так в тестах                                                                  |
| `JWT_SECRET`                                          | обязательна             | подпись токенов доступа, не короче 32 символов                                                                                                                                                      |
| `ACCESS_TTL`, `REFRESH_TTL`                           | `15m`, `30d`            | сроки токенов: целое и `s`, `m`, `h` или `d`, без единицы — секунды; для проверки 7.7 — `ACCESS_TTL=60s`                                                                                            |
| `FILES_SECRET`                                        | обязательна             | подпись ссылок на фото, не короче 32 символов и не равна `JWT_SECRET`                                                                                                                               |
| `PUBLIC_BASE_URL`                                     | `http://localhost:3000` | адрес в ссылках на фото и в письмах                                                                                                                                                                 |
| `PHOTOS_DIR`                                          | `.local/photos`         | каталог файлов, путь от рабочего каталога; сервер создаёт его при старте и без него не стартует                                                                                                     |
| `SEED_ACCOUNTS_DIR`                                   | `.local/unicore-seed`   | каталог файлов с паролями аккаунтов сидера (`<набор>.accounts.json`), путь от рабочего каталога; нужен только командам `seed` и `seed:refresh`                                                      |
| `RELEASES_DIR`                                        | `.local/releases`       | каталог выпусков приложения (раздел 7.5), путь от рабочего каталога; сервер его только читает, без него манифест отвечает 204, а `/v1/app/version` — `android: null`. На боевом — `/releases`       |
| `AUTH_REQUIRE_EMAIL_VERIFICATION`                     | `false`                 | вход только после подтверждения почты                                                                                                                                                               |
| `MAIL_TRANSPORT`                                      | `console`               | `console` — письма в лог (разработка), `smtp` — отправка через `SMTP_URL`                                                                                                                           |
| `SMTP_URL`, `MAIL_FROM`                               | —                       | обязательны при `MAIL_TRANSPORT=smtp`: `smtp://user:password@host:587` или `smtps://…`; отправитель `Имя <адрес>`. Пустые — не заданы; при `console` отправитель — `UniCore <no-reply@example.com>` |
| `OPERATOR_NAME`, `OPERATOR_ADDRESS`, `OPERATOR_EMAIL` | —                       | оператор персональных данных в согласии и политике обработки: ФИО, адрес, почта для обращений (задача 8.9). Только в `.env` на сервере, не в репозитории; пустые — на страницах заглушки            |
| `CORS_ORIGINS`                                        | `http://localhost:8081` | откуда разрешены запросы из браузера (Expo web, Playwright), через запятую; пустая — ниоткуда, так на боевом сервере                                                                                |
| `TRUST_PROXY`                                         | `false`                 | за Caddy — адрес прокси для Express `trust proxy` (`uniquelocal`, подсеть), чтобы лимиты считались по IP клиента; `true` отклоняется                                                                |
| `LOG_LEVEL`                                           | `info`                  | уровень pino                                                                                                                                                                                        |

Шаблон — `apps/api/.env.example`; настоящие значения лежат только на сервере.

### Боевое окружение

Один VPS в России с docker compose: [deploy/docker-compose.prod.yml](../deploy/docker-compose.prod.yml). Пошаговая инструкция — [deploy/README.md](../deploy/README.md). Настройки и секреты лежат в `deploy/.env` только на сервере, шаблон — `deploy/.env.example`; переменные сервера из таблицы выше compose задаёт сам или берёт из этого файла.

| Сервис     | Образ                                 | Наружу           | Тома                                                                   | Назначение                                                                                                                                            |
| ---------- | ------------------------------------- | ---------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caddy`    | `caddy:2`                             | 80, 443, 443/udp | `caddy_data` (сертификаты), `caddy_config`, `deploy/releases` (чтение) | TLS от Let's Encrypt для `UNICORE_DOMAIN`, HTTP→HTTPS, наружу только `/v1/*` и файлы выпусков `/releases/assets/*`, `/releases/apk/*`; сжатие ответов |
| `api`      | `apps/api/Dockerfile`                 | —                | `photos` (`PHOTOS_DIR`), `deploy/releases` (`RELEASES_DIR`, чтение)    | сервер; миграции при старте; healthcheck — `/v1/health` из Dockerfile                                                                                 |
| `postgres` | `postgres:18`                         | —                | `pgdata`                                                               | база                                                                                                                                                  |
| `ops`      | `deploy/ops/` на `postgres:18-alpine` | —                | `photos`, `restic_cache`, `ops_state`                                  | busybox `crond`: бэкап и heartbeat; `restore`                                                                                                         |

- **IP клиента.** Опубликован только Caddy. Caddy заменяет `X-Forwarded-For` клиента его адресом, а `api` принимает заголовок только из сети Docker (`TRUST_PROXY=uniquelocal`). Подделать IP для лимитов входа нельзя: порт `api` снаружи закрыт. У домена только запись A: по IPv6 Docker передавал бы соединение через свой прокси, и Caddy видел бы адрес Docker.
- **Без CORS:** `CORS_ORIGINS` пустой — web-версии на сервере нет, приложению CORS не нужен.
- **Логи:** у всех контейнеров `json-file` с `max-size: 10m` и `max-file: 5`; у всех `restart: unless-stopped`, поэтому после перезагрузки VPS сервисы поднимаются сами.
- **Почта:** до настройки SMTP — `MAIL_TRANSPORT=console` и вход без подтверждения почты, после — `smtp` и `AUTH_REQUIRE_EMAIL_VERIFICATION=true` (задача 8.5 плана).

Задания `ops` выполняются по времени Волгограда (`TZ=Europe/Volgograd`), их вывод — в `docker compose logs ops`:

| Задание     | Когда          | Что делает                                                                                                                                                                                                                                                                     | Сообщает в      |
| ----------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| `backup`    | 03:30          | `pg_dump -Fc` через `restic backup --stdin-from-command` (ошибка дампа роняет снимок), каталог фото, `forget --keep-daily 14 --prune`, `restic check`; снимки с `--host unicore`, иначе `forget` не узнал бы старые. Успех — время в `/state/last-backup-ok` (том `ops_state`) | —               |
| `heartbeat` | раз в 10 минут | ping, только если `df` по `/` и каталогу фото меньше `DISK_ALERT_PERCENT` (80) и последний успешный бэкап не старше `BACKUP_MAX_AGE_HOURS` (26 часов); иначе — строка `heartbeat withheld: …` с причиной                                                                       | `HEARTBEAT_URL` |
| `restore`   | вручную        | дамп из снимка `db` → `pg_restore --clean --single-transaction`, фото из снимка `photos`; отказывается, если `api` отвечает                                                                                                                                                    | —               |

- **Оповещения** шлёт Tracker.ru (российский сервис, бесплатный тариф) в Telegram и вторым каналом на почту или в MAX. Он сам раз в 5 минут запрашивает `https://<домен>/v1/health`, поэтому упавший `api`, недоступная база (503) и упавший VPS видны одинаково. Heartbeat от `ops` пропадает, если переполнен диск, бэкап упал или не запускался больше суток или остановлен сам `ops`. Без `HEARTBEAT_URL` проверка выполняется, но никуда не сообщает. Ping — пустой `GET`, персональных данных в нём нет. Healthchecks.io не подходит: с 2022 года он отклоняет ping'и с российских IP.
- **Бэкапы** — репозиторий restic в S3 другого провайдера, зашифрован `RESTIC_PASSWORD`, который хранится и вне сервера. Восстановление: `up -d --wait postgres`, затем `run --rm --no-deps ops restore`, затем `up -d --wait`. Без `--no-deps` `run` запустил бы `api`.
- **Обновление:** `git pull` и `docker compose up -d --build --wait`; миграции применяются при старте `api`.
- **Выпуски приложения** — каталог `deploy/releases`, bind-mount только для чтения в `api` и Caddy. Его пишут скрипты выпуска с компьютера владельца по SSH под `deploy` (раздел 7.5). Каталог создаётся до `up`: без него compose не запускается (`create_host_path: false`), иначе Docker создал бы его от root и скрипты не смогли бы в него писать.
- **Скрипты и `crontab`** хранятся с LF (`.gitattributes`); Dockerfile `ops` вдобавок срезает `\r`, чтобы образ собирался и из копии на Windows.

## 9. Логи и безопасность

- **Логи** — JSON-строки от pino (`nestjs-pino`, параметры — `src/common/logger.params.ts`), в том числе служебные сообщения Nest. На каждый запрос под `/v1` — одна строка с UUID запроса; тот же UUID уходит клиенту в заголовке `X-Request-Id`. Исключение — успешный `GET /v1/health` (`httpLogLevel` возвращает `silent`): healthcheck контейнера зовёт его каждые 5 секунд, `ops` — каждую минуту, и такие строки вытеснили бы настоящие запросы из ротации логов; ответ 503 пишется как любая ошибка. Адрес клиента `req.remoteAddress` — `req.ip` Express по правилам `TRUST_PROXY`: за Caddy это IP клиента из `X-Forwarded-For`, а не адрес Caddy; порт соединения не пишется. Уровень строки — по ответу: 2xx/3xx — `info`, 4xx — `warn`, 5xx — `error`; у ошибки в строке есть `errorCode`, а у 500 ещё и `err` со стеком (фильтр кладёт исключение в `res.err`, отдельной строки нет). Тела запросов не пишутся. Маскируются заголовки `authorization` и `cookie`, параметры `sig` и `token` в адресе и в `req.query` (`token` — одноразовая ссылка подтверждения почты), поля `password`, `passwordRepeat`, `refreshToken`, `token` на верхнем и втором уровне записанного объекта. Уровень — `LOG_LEVEL`; e2e-тесты идут с `silent`. В `start:dev` вывод читаемый через `pino-pretty`, `start` и прод пишут JSON.
  - Запрос, который отклонил разборщик тела (битый JSON, тело больше 100 КБ), получает ответ в формате контракта, но строки в логе и `X-Request-Id` у него нет: Nest ставит разборщик тела раньше middleware модулей, в том числе pino-http.
- **Лимиты** — `@nestjs/throttler` на `/v1/auth/*` (`src/auth/rate-limits.ts`). `AuthThrottlerGuard` стоит на `AuthController`, а не глобально; у каждого адреса свои счётчики, окно — 5 минут, после превышения запросы отклоняются те же 5 минут:

  | Счётчик | Ключ                                              | Адреса                                                                                                                  | Лимит |
  | ------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----- |
  | `ip`    | `req.ip`, IPv6 — по подсети /64                   | `sign-in`, `sign-up`, `resend-verification`, `verify`, `request-password-reset`, `reset-password`, `DELETE /v1/account` | 30    |
  | `ip`    | то же                                             | `refresh`, `sign-out` (`@Throttle`)                                                                                     | 150   |
  | `email` | почта из тела, `normalizeEmail` (guard — до pipe) | адреса с почтой в теле                                                                                                  | 5     |

  По IP лимит щедрый: студенты в университетской сети выходят в интернет с одного адреса, а каждое приложение обновляет токен раз в 15 минут. Перебор паролей одной почты с разных адресов останавливает счётчик `email`. Превышение — 429 `UNICORE_RATE_LIMIT` с русским текстом кода и стандартным `Retry-After` в секундах; заголовки `X-RateLimit-*` выключены. Счётчики хранятся в памяти процесса — для нескольких экземпляров нужен Redis (раздел 12). За прокси нужен `TRUST_PROXY` с адресом прокси, иначе все клиенты выглядят одним IP; `X-Forwarded-For` принимается только от этого адреса. Порт `api` наружу не открыт, поэтому `X-Forwarded-For` приходит только от Caddy и его нельзя подделать.

- **CORS** — только адреса из `CORS_ORIGINS`. Приложению на телефоне CORS не нужен, браузеру — нужен.
- **Размеры** — JSON до 100 КБ (по умолчанию в Express), фото до 5 МиБ (5 242 880 байт, `maxPhotoBytes`) через `limits.fileSize` у multer.
- **Секреты** — `JWT_SECRET` и `FILES_SECRET` разные, хранятся только в `.env` на сервере. В git — только шаблоны.
- **Здоровье** — `GET /v1/health` выполняет `SELECT 1` и отвечает `{ "ok": true }`, а если база вернула ошибку или не ответила за 2 секунды — 503 и `{ "ok": false }`. Статус ставит контроллер, а не исключение, поэтому глобальный фильтр ошибок этот ответ не трогает. Пул `pg` ждёт соединения не дольше 3 секунд и после перезапуска Postgres открывает новые соединения сам — сервер перезапускать не нужно. На это смотрит healthcheck контейнера и внешний мониторинг (задача 8.7).

## 10. Тестирование

| Уровень             | Что проверяет                                           | Где запускается                                              |
| ------------------- | ------------------------------------------------------- | ------------------------------------------------------------ |
| сервисы             | правила этапа 4 без HTTP                                | Vitest на PGlite в памяти                                    |
| HTTP                | контракт, коды ошибок, guards, лимиты — через supertest | Vitest, `createTestApp()` с PGlite                           |
| конкурентность      | `SELECT … FOR UPDATE` при 20 параллельных записях       | Vitest на настоящем Postgres, если задан `TEST_DATABASE_URL` |
| клиент              | `apiClient` и `httpRepository` с подменённым `fetch`    | Vitest в `apps/mobile`                                       |
| выпуски             | манифест обновления, подпись, решение об окне APK       | Vitest в `apps/mobile` и `test/releases.e2e-spec.ts`         |
| браузерные сценарии | интерфейс против подменённых ответов нового API         | Playwright                                                   |

`createTestApp()` держит почту и файлы приложения в памяти: письма — в `mailbox`, файлы — в `files` (`MemoryFileStorage` вместо `FileStorage` на диске). Диск проверяют тесты `DiskFileStorage` во временном каталоге и `test/storage.e2e-spec.ts`. Выпуски приложения тесты читают из своего временного `RELEASES_DIR`.

Обновления по воздуху и окно APK проверить в тестах до конца нельзя: `expo-updates` работает только в установленном APK. Тесты проверяют части: сервер отдаёт манифест байт в байт с подписью; манифест из вывода `expo export` (`tests/releaseManifest.test.mjs`) проверяется сертификатом; логику окон — `decideAppUpdate`. Остальное — проверка на телефоне в задаче 8.12. В Expo Go, dev-сборке и на web `AppUpdates` ничего не делает, поэтому браузерные сценарии не видят запросов к `/v1/app/version`.

Сценарии SQL-тестов прежнего бэкенда повторены на HTTP под теми же именами: `test/database-scenarios.e2e-spec.ts` и `test/moderation.e2e-spec.ts`; список соответствия — в заметке к этапу 4 плана миграции. Сами SQL-тесты удалены в 9.2.

Браузерные сценарии (`apps/mobile/tests/backend-e2e`, конфиг `playwright.backend.config.ts`) запускают web в режиме `api` против подмены `/v1` из `tests/backend-e2e/fakeApi.ts`. Подмена ведёт себя как сервер в том, что видит клиент:

- маршрут без токена, кроме `/v1/auth/*`, `/v1/health` и `/v1/files/*`, получает 401;
- тело, которое отвергает схема запроса из `@unicore/shared`, получает 422 `UNICORE_INVALID_INPUT`;
- ошибки приходят телом `{ error: { code, message } }` со статусом из `errorStatus`;
- снимок перед ответом проходит `snapshotSchema`.

Поэтому расхождение приложения с контрактом роняет и эти тесты.

PGlite — один процесс и одно соединение, поэтому блокировки в нём не конкурируют: для 4.10 нужен настоящий Postgres из `docker-compose.dev.yml`. Тест — `src/activities/activities.concurrency.spec.ts`, он идёт в обычном `vitest run` и без `TEST_DATABASE_URL` пропускается, сообщив в выводе, как его запустить. `TEST_DATABASE_URL` указывает на сервер: тест создаёт на нём временную базу `unicore_test_…`, применяет миграции и удаляет её после себя (роли нужно право создавать базы). Запуск: `docker compose -f apps/api/docker-compose.dev.yml up -d --wait`, затем `TEST_DATABASE_URL=postgres://unicore:unicore@localhost:5432/unicore npm -w apps/api test`.

## 11. Каталоги `apps/api`

```text
apps/api/
  src/
    main.ts             создаёт приложение, вызывает configureApp и слушает PORT
    app.setup.ts        configureApp: логгер pino, префикс v1, CORS, trust proxy, глобальные pipe и фильтр, shutdown hooks; общий для main.ts и тестов
    app.module.ts
    config/env.ts       zod-схема окружения и тип Env
    common/             InputValidationPipe, DomainError, ApiExceptionFilter, logger.params.ts (pino-http и маскировка),
                        public.decorator.ts — @Public, current-user.decorator.ts — @CurrentUser
    db/                 schema.ts; database.ts — открытие Postgres или PGlite, миграции при старте, типы Db и Tx;
                        database.module.ts — DatabaseModule поверх DrizzleModule из @nestjs/drizzle
    auth/               password.ts — argon2id, минимальная длина, проверка с заглушкой; users.service.ts — аккаунт с профилем
                        одной транзакцией и проверка пароля и портала; access-token.ts — подпись и проверка JWT доступа;
                        tokens.service.ts — сессии и ротация refresh-токенов; email-verification.service.ts — ссылки
                        подтверждения, письма, повторная отправка; verify-page.ts — HTML-страница ссылки;
                        auth.service.ts — регистрация и вход; auth.controller.ts — /v1/auth/*; rate-limits.ts —
                        лимиты частоты и AuthThrottlerGuard; auth.guard.ts — глобальный AuthGuard;
                        account.controller.ts — DELETE /v1/account; account-deletion.service.ts — удаление аккаунта
                        одним delete from users с каскадом, затем файлы фото
    profile/            profile.controller.ts — PATCH /v1/profile; profile.service.ts — правка своего профиля
                        в транзакции: поля по типу аккаунта, пара институт–группа по groups, интересы без повторов
    activities/         activities.controller.ts — POST /v1/activities; activities.service.ts — создание события
                        в транзакции: правила партнёра и бейджа, своё сообщество, теги, дата в будущем;
                        привязка фото из photoIds (свои и неприкреплённые, по одному UPDATE на фото, иначе
                        UNICORE_INVALID_PHOTOS и откат события) — ActivitiesModule пишет photos сам;
                        запись и отмена под SELECT … FOR UPDATE по событию; закладки под FOR SHARE;
                        activities.concurrency.spec.ts — 20 параллельных записей на Postgres (TEST_DATABASE_URL)
    rooms/              rooms.controller.ts — GET …/room, POST …/messages; rooms.service.ts — roomAccess (организатор
                        или участник, иначе UNICORE_ROOM_DENIED), состав для организатора и помощников, последние
                        100 сообщений; сообщение — под FOR SHARE по событию; помощники и исключение — под
                        FOR UPDATE по событию
    photos/             photos.controller.ts — POST /v1/photos (FileInterceptor: поле file, в памяти, до 5 МиБ);
                        photos.service.ts — upload: сигнатура JPEG (jpeg.ts), файл в FileStorage, потом строка
                        photos (при ошибке файл удаляется), read — файл по ссылке: подпись, затем прикреплено ли фото;
                        photo-links.ts — PhotoLinks: url и verify, exp — начало часа через один;
                        files.controller.ts — GET /v1/files/:id (@Public, по подписи); cleanup в photos.service.ts —
                        неприкреплённые старше суток: строка, потом файл; photo-cleanup.task.ts — @Cron раз в час
    storage/            file-storage.ts — абстрактный FileStorage (put / get / delete; он же токен внедрения) и
                        правило ключа: id фото, UUID в нижнем регистре, — никаких путей и расхождений регистра;
                        disk-file-storage.ts — файл <PHOTOS_DIR>/<key>, запись через .incoming и rename;
                        memory-file-storage.ts — Map для тестов; storage.module.ts — глобальный StorageModule
    snapshot/           snapshot.controller.ts — GET /v1/snapshot; snapshot.service.ts — сборка ответа в транзакции
                        repeatable read только для чтения, формулы hostInfo и attendees, photoUrls через PhotoLinks; snapshot.queries.ts — запросы
    admin/              admin.module.ts; admins.service.ts — выдача и снятие прав администратора, isAdmin;
                        partner-codes.service.ts — хеш промокода, выдача и погашение при регистрации партнёра;
                        admin.guard.ts — AdminGuard и @AdminOnly (в admin/, а не в common/: common не зависит
                        от функциональных модулей); admin.controller.ts — POST /v1/admin/partner-codes
    mail/               mail.options.ts — транспорт @nestjs/mail из MAIL_TRANSPORT: SMTP или лог
    health/
    releases/           updates.controller.ts — GET /v1/updates/manifest (протокол Expo Updates v1: заголовки
                        проверяются вручную, ответ — 204 или манифест байт в байт с expo-signature);
                        app-version.controller.ts — GET /v1/app/version; releases.service.ts — current.json и
                        android.json из RELEASES_DIR по схемам из @unicore/shared (раздел 7.5)
    legal/              legal-documents.ts — тексты согласия и политики (черновик для юриста) и редакция политики;
                        legal-page.ts — HTML-страница документа с экранированием; legal.service.ts — страницы
                        с данными OPERATOR_*, собранные при старте; legal.controller.ts — GET /v1/legal/consent и /privacy
    cli/                команды сервера без HTTP: cli.ts — Command и runCommand (разбор аргументов, контекст Nest
                        из AppModule, строка «База: …», коды выхода 0/1/2; OfflineCommand — без приложения и базы);
                        admin.commands.ts; входные файлы admin-grant.ts, admin-revoke.ts; account.commands.ts и
                        account-delete.ts; photos.commands.ts и
                        photos-cleanup.ts; seed.commands.ts и seed.ts, seed-refresh.ts, seed-preview.ts. Скрипты
                        запускают dist/cli/…
    seed/               seed-plan.ts — проверка набора и строки с постоянными id; seed-accounts.ts — файл паролей;
                        seed.service.ts — запись набора одной транзакцией (раздел 7.4); seed.module.ts
  seed/                 наборы сидера (JSON), рядом с dist, как drizzle/: starter.json
  drizzle/              сгенерированные SQL-миграции
  test/                 e2e-тесты; app.ts — createTestApp (с mailbox — InMemoryMailTransport), users.ts — createUser
                        (пароль testPassword) и authHeader; partner-codes.ts — createPartnerCode; routes.ts —
                        listRoutes, маршруты приложения из метаданных контроллеров
  drizzle.config.ts
  nest-cli.json
  vitest.config.ts
  docker-compose.dev.yml  Postgres 18 для разработки и теста конкурентности (4.10), только на 127.0.0.1:5432
  docker-compose.yml    сервер и Postgres в Docker для тестировщиков, без Node; секрет и пароль публичные
  Dockerfile            многоэтапный образ сервера; контекст — корень репозитория (.dockerignore там же)
  .env.example
```

Модули лежат прямо в `src/` — так их создаёт `nest generate module`.

## 12. Развитие после перехода

В объём перехода не входит, но архитектура это допускает без переделки:

- **Чат в реальном времени** — `RoomsGateway` на `@nestjs/websockets` в том же процессе рассылает новые сообщения; снимок остаётся для всего остального.
- **Push-уведомления** — таблица токенов Expo Push и отправка из сервисов при записи на событие или новом сообщении.
- **Пагинация ленты** — курсор по `(created_at, id)`, когда событий станут сотни.
- **Сброс пароля** — `email_tokens.purpose = 'reset_password'`. Удаление аккаунта сделано в задаче 8.10 (раздел 5).
- **Несколько экземпляров сервера** — понадобятся общее хранилище фото (S3-совместимое) и общее хранилище лимитов (Redis); сейчас не нужно.
- **Админка** — отдельный web-клиент того же API под `AdminGuard`.

## 13. Открытые вопросы

Сейчас нет. Решения этого документа, которых не хватало в плане, 27.11.2026 разнесены по задачам:

| Решение                                                                    | Задачи плана  |
| -------------------------------------------------------------------------- | ------------- |
| CORS для браузера (`CORS_ORIGINS`)                                         | 2.1           |
| `TRUST_PROXY` за Caddy, порт `api` закрыт снаружи                          | 2.1, 3.7, 8.3 |
| поля `partner_codes.used_by`, `exclusions.created_at`, `admins.granted_at` | 2.3, 3.5      |
| `/v1/health` проверяет базу: 503 и `{ "ok": false }`                       | 2.3, 2.4, 8.7 |
| в событии нет `photoPaths`, только `photoUrls`                             | 2.5, 9.1      |
| партнёрские бейджи — `partnerBadges` в `catalog.ts`                        | 2.5, 4.3      |
| ссылки на фото, стабильные в течение часа, `FILES_SECRET`                  | 5.4           |

Новый открытый вопрос записывается сюда, а после решения — переносится в задачу плана.
