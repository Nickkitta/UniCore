# UniCore · ВолГУ

Студенческое сообщество на React Native + Expo + TypeScript и собственном сервере на NestJS

Права доступа, ограничения и сидер сервера — в [apps/api/README.md](apps/api/README.md), устройство сервера — в [docs/backend-architecture.md](docs/backend-architecture.md), боевой сервер и выпуск приложения — в [deploy/README.md](deploy/README.md)

Этапы перехода на собственный сервер, задачи и их проверки — в [docs/backend-migration.md](docs/backend-migration.md), работа после него — в [docs/roadmap.md](docs/roadmap.md)

## Быстрый запуск на Android

Node.js 22 LTS и npm. Проект проверен с Node.js 22.22.3.

Репозиторий — монорепозиторий на npm workspaces: приложение лежит в `apps/mobile`, сервер — в `apps/api`, общий код — в `packages/shared`. `npm ci`, `npm start`, `npm run check` и команды сервера (`npm -w apps/api run …`) выполняются из корня репозитория, остальные команды приложения — из `apps\mobile`; в блоках ниже это видно по `cd apps\mobile`.

```powershell
# в корне репозитория
npm.cmd ci
npm.cmd start
```

1. Подключи компьютер и телефон к одной Wi-Fi-сети.
2. Установи совместимый с **SDK 58** [Expo Go для Android](https://expo.dev/go?sdkVersion=58&platform=android&device=true). Если установленный Expo Go уже поддерживает SDK 58, менять его не нужно.
3. В Expo Go выбери сканирование QR. QR появится в терминале; ещё его можно открыть на компьютере по адресу [localhost:8081/connect.html](http://localhost:8081/connect.html).
4. Войди по почте и паролю. Режим данных и параметры подключения задаются в `apps/mobile/.env.local` (шаблон — `apps/mobile/.env.example`): `EXPO_PUBLIC_DATA_MODE=api` — сервер из `apps/api` по адресу `EXPO_PUBLIC_API_BASE_URL` (так и без заданного режима), `mock` — автономный режим. После смены режима перезапусти Expo
5. Меняй файлы в `apps/mobile/src/` (общие типы, справочники и проверки — в `packages/shared/src/`): Expo обновляет приложение через Fast Refresh. Оставляй терминал с сервером открытым; Ctrl+C останавливает его.

В обычном PowerShell подходит `npm`, но `npm.cmd` работает и при запрете запуска PowerShell-скриптов. `npm ci` нужен только после первого скачивания или изменения lock-файла.

Скрипт запуска автоматически выбирает физический LAN-адаптер, исключая VPN и виртуальные сети. Адрес может измениться после переподключения Wi-Fi — скрипт заново создаёт QR при каждом старте. При необходимости задай адрес вручную:

```powershell
$env:REACT_NATIVE_PACKAGER_HOSTNAME='192.168.1.100'
npm.cmd start
```

Просмотр на компьютере: [localhost:8081](http://localhost:8081). Это React Native Web, а не отдельная реализация. Браузерная проверка не заменяет проверку жестов, клавиатуры и safe area на Android.

## Если телефон не подключается

- Проверь одинаковую сеть и выключи VPN на телефоне/ПК на время проверки.
- Если Windows спросит о доступе Node.js к сети, разреши его для своей частной сети. Не нужно полностью отключать брандмауэр.
- Для гостевой Wi-Fi-сети с изоляцией устройств попробуй домашнюю сеть или точку доступа телефона.
- Запасной вариант — `npm.cmd run start:tunnel` из `apps\mobile`. Expo может предложить установить `@expo/ngrok`. В этом режиме используй QR из терминала, а не LAN-страницу `connect.html`; туннель зависит от внешнего сервиса и обычно медленнее.
- При сообщении о несовместимом SDK скачай подходящий Expo Go по ссылке выше. Не обновляй один пакет React Native отдельно от Expo.
- При занятом 8081: `npm.cmd start -- --port 8082`. Страница подключения будет на новом порту.
- Для очистки кеша сборщика: `npm.cmd start -- --clear`.

Официальная [инструкция Expo по запуску](https://docs.expo.dev/get-started/start-developing/). SDK 58 соответствует версии Expo Go на телефоне владельца проекта. Зависимости согласованы через expo install --fix по [инструкции обновления Expo](https://docs.expo.dev/workflow/upgrading-expo-sdk-walkthrough/).

## Что работает

- Вход и регистрация по почте и паролю, сохранение сессии, выход, защищённые маршруты
- Единая лента «События»: поиск, категории и карточки публикаций
- До пяти фотографий, необязательная точка на Яндекс Картах и стоимость участия
- Участие и отмена; запрет вступления в заполненные или начавшиеся встречи.
- Закладки; «Мои планы» с вкладками «Участвую», «Сохранённое», «Организую».
- Создание события с проверкой полей, даты, времени, цены и лимита мест
- Предупреждение перед записью на платное событие, без приёма оплаты в приложении
- Темы «Ночь», «Хвоя» и «Светлая» сохраняются в аккаунте
- Профиль: имя, институт, курс, группа, описание и интересы; редактирование.
- Серверное сохранение, обновление при возвращении в приложение и по жесту, пустые состояния и сообщения об ошибках
- Чат события, помощники организатора и исключение участников
- Партнёры: регистрация по промокоду администратора, события с бейджем
- Согласие на обработку персональных данных при регистрации, удаление аккаунта в профиле
- Обновления по воздуху и окно новой версии APK

В серверном режиме у каждого пользователя своя учётка, профиль, участие и закладки, а встречи доступны всем вошедшим пользователям пилота ВолГУ
Данные хранятся на сервере UniCore и доступны с разных устройств после входа в ту же учётку
Push-уведомления, восстановление пароля и проверка принадлежности к вузу пока не реализованы

Только при явном выборе `EXPO_PUBLIC_DATA_MODE=mock` используются вымышленные события и один локальный профиль с входом по любой корректной почте
В этом режиме данные устройств независимы, а устаревшие события можно сбросить в профиле

## Структура

```text
apps/mobile/                      приложение Expo (@unicore/mobile)
  src/app/                        маршруты Expo Router; вкладки, вход, детали, формы
  src/components/                 общие кнопки, поля, карточки, фильтры, карта, оформление
  src/data/seed.ts                исходные демонстрационные данные
  src/domain/activity.ts          поиск, подсчёт участников, формат цены и дат
  src/services/contracts.ts       интерфейс CampusRepository
  src/services/mockRepository.ts  локальный адаптер AsyncStorage
  src/services/httpRepository.ts  данные и вход через сервер UniCore
  src/services/index.ts           выбор адаптера через EXPO_PUBLIC_DATA_MODE
  src/state/                      загрузка состояния, мутации, ошибки, уведомления
  src/theme.tsx                   палитра и базовые дизайн-токены
  tests/                          тесты логики и браузерные сценарии
  scripts/                        запуск с правильным LAN-адресом, иконки, выпуск OTA и APK
apps/api/                         сервер на NestJS 12 (@unicore/api), описание — apps/api/README.md
packages/shared/src/              @unicore/shared: типы, справочники, схемы API, коды ошибок
docs/                             план перехода на собственный сервер и его архитектура
deploy/                           боевой сервер: compose, Caddy, бэкапы и мониторинг
```

В серверном режиме изменения подтверждает сервер, после записи приложение загружает актуальное состояние; токены сессии хранятся в SecureStore
В автономном режиме изменения последовательно сохраняются в AsyncStorage, реальные токены не используются
При ошибке записи интерфейс не показывает изменение как успешно сохранённое
Списки используют ScrollView, перед большим запуском нужны пагинация и FlatList

## Сервер

Сервер на NestJS 12 обслуживает приложение: вход и сессии, профиль, события, фото, чаты, партнёров, документы о персональных данных и обновления приложения. Права доступа, ограничения и сидер — в [apps/api/README.md](apps/api/README.md), устройство — в [архитектуре](docs/backend-architecture.md), боевой сервер — в [deploy/README.md](deploy/README.md)

### Запуск в Docker (для тестировщиков)

Нужен только Docker Desktop: Node и `npm install` не требуются. Образ собирается из исходников, сервер работает вместе с Postgres 18

```powershell
# в корне репозитория
docker compose -f apps/api/docker-compose.yml up -d --build --wait   # собрать, запустить и дождаться /v1/health
docker compose -f apps/api/docker-compose.yml logs -f api            # лог; ссылки из писем подтверждения — здесь
docker compose -f apps/api/docker-compose.yml down                   # остановить, данные останутся
docker compose -f apps/api/docker-compose.yml down -v                # остановить и удалить данные
```

Сервер слушает порт 3000: [localhost:3000/v1/health](http://localhost:3000/v1/health). После `git pull` снова запустите `up -d --build --wait`, и образ пересоберётся. Без настроек всё работает. Чтобы что-то поменять, задайте переменные в `apps\api\.env` (шаблон — `apps\api\.env.example`) или в окружении перед командой. Из этого файла берутся только переменные ниже, а также `REFRESH_TTL`, `CORS_ORIGINS` и `LOG_LEVEL`; база, секрет и почта всегда свои:

- `AUTH_REQUIRE_EMAIL_VERIFICATION=true` — вход только после перехода по ссылке из письма;
- `PUBLIC_BASE_URL=http://192.168.1.20:3000` — адрес компьютера в локальной сети, чтобы ссылки из писем открывались на телефоне;
- `ACCESS_TTL=60s` — короткий срок токена доступа для проверки обновления сессии.

Секрет JWT и пароль базы в этом файле публичные, поэтому он подходит только для локальной проверки

### Запуск через Node (для разработки)

```powershell
# в корне репозитория; один раз скопируй шаблон и задай JWT_SECRET и FILES_SECRET
Copy-Item apps\api\.env.example apps\api\.env
npm.cmd -w apps/api run start:dev
```

Сервер слушает порт 3000: [localhost:3000/v1/health](http://localhost:3000/v1/health). Без обязательной переменной он не стартует и называет её в ошибке

По умолчанию база — PGlite в `apps/api/.local/pgdata`, Docker не нужен. Postgres 18 для разработки поднимается из `apps/api/docker-compose.dev.yml` на `127.0.0.1:5432`; таблицы сервер создаёт миграциями при старте

```powershell
# в корне репозитория; в apps\api\.env задай DATABASE_URL=postgres://unicore:unicore@localhost:5432/unicore
docker compose -f apps/api/docker-compose.dev.yml up -d --wait
docker compose -f apps/api/docker-compose.dev.yml stop      # остановить, данные останутся
docker compose -f apps/api/docker-compose.dev.yml down -v   # удалить вместе с данными
```

### Администраторы

Права администратора (выдача промокодов партнёрам) назначаются только командой на сервере, адреса для этого нет. Команда запускает собранный сервер: при разработке — после `npm.cmd -w apps/api run build` или `start:dev`; с PGlite — только при остановленном сервере

```powershell
# в корне репозитория
npm.cmd -w apps/api run admin:grant -- me@example.com    # назначить
npm.cmd -w apps/api run admin:revoke -- me@example.com   # снять

# в Docker для тестировщиков, при запущенном docker-compose.yml
docker compose -f apps/api/docker-compose.yml exec api npm run admin:grant -- me@example.com
```

## Наполнение базы

Подготовлен набор на 12 пользователей, 4 сообщества и 16 событий — `apps/api/seed/starter.json`. Формат своего набора и правила сидера — в [apps/api/README.md](apps/api/README.md#сидер)

```powershell
# в корне репозитория; seed и seed:refresh на PGlite — при остановленном сервере
npm.cmd -w apps/api run seed:preview
npm.cmd -w apps/api run seed
npm.cmd -w apps/api run seed:refresh
```

Предпросмотр работает без базы, повторный запуск добавляет недостающие записи, `seed:refresh` переносит даты событий набора на сегодня. Пароли аккаунтов набора — в `apps/api/.local/unicore-seed/`

## Проверки

```powershell
# в корне репозитория
npm.cmd run check

cd apps\mobile
npx.cmd expo-doctor
npx.cmd expo export --platform android --output-dir dist/android
```

`check` в корне запускает проверки каждого workspace: TypeScript, ESLint и Vitest в `apps/mobile` и `packages/shared`, TypeScript, oxlint, unit- и e2e-тесты в `apps/api`. Тесты покрывают сохранение и восстановление, ошибки хранилища, конкурирующие записи, вместимость, создание, профиль, фильтры и даты.

Браузерные сценарии:

```powershell
cd apps\mobile
npx.cmd playwright install chromium
npm.cmd run test:e2e
```

Можно использовать установленный Chrome вместо скачивания Chromium:

```powershell
cd apps\mobile
$env:PLAYWRIGHT_CHROME_PATH='C:\Program Files\Google\Chrome\Application\chrome.exe'
npm.cmd run test:e2e
```

Сценарии режима `api` — вход, регистрация, обновление токена, создание события с фото — идут против подменённых ответов сервера. Настоящий сервер и `.env.local` им не нужны:

```powershell
cd apps\mobile
npx.cmd playwright test --config playwright.backend.config.ts
```

Тесты поднимают локальный сервер Expo при необходимости. Снимки сохраняются в `apps/mobile/preview/`, отчёт об ошибках — в `apps/mobile/test-results/` (оба каталога исключены из Git). Android export проверяет сборку JS/Hermes, но не создаёт APK и не проверяет устройство.

`npm ls` (npm 11.4.1) падает с `Cannot read properties of null (reading 'edgesOut')`, если текущий каталог записан с маленькой буквой диска (`d:\…` — так открывают терминал VS Code и Git Bash). Запускай его из PowerShell, перейдя в каталог с большой буквой: `cd D:\…`.

На 12.11.2026 после перехода на SDK 58 npm audit сообщает о 3 moderate production advisories в цепочке Expo → fingerprint → minimatch; high и critical отсутствуют. Принудительные overrides и `audit fix --force` не применены; перед публичным релизом обновить согласованный набор Expo SDK и повторить проверки.

## Установка отдельным APK

Для установки на Android и передачи друзьям используется профиль `preview` в `apps/mobile/eas.json`
Он создаёт отдельный APK с адресом боевого сервера `https://api.unicore-app.ru` — Expo Go и локальный Metro для работы не нужны
Публичные настройки клиента и карт указаны в профиле сборки, локальные файлы с ключами и паролями исключены через `.easignore`
EAS отправляет на сборку весь репозиторий и читает `.easignore` только из его корня; файл заменяет все `.gitignore`, поэтому новые правила игнорирования добавляй в оба

```powershell
cd apps\mobile
npx --yes eas-cli@latest login
npm run build:apk
```

При первой сборке EAS предложит привязать проект к Expo и создать Android keystore для подписи
Используй один и тот же проект и ключ подписи для следующих версий, чтобы они устанавливались как обновления
После успешной сборки открой выданную ссылку на Android и скачай APK
При установке разреши установку из этого источника, если Android попросит
Тестировщикам APK раздаётся с нашего домена, а не по ссылке EAS: её выпускают командой `npm run release:apk` (порядок — шаг 9 [deploy/README.md](deploy/README.md))
Нужен доступ к интернету, данные общие для всех пользователей
Изменения JS-кода и картинок доходят до установленных APK обновлением по воздуху (`npm run release:ota`); новая сборка нужна, когда меняется нативная часть — библиотека с нативным кодом, SDK или `app.json`
Доступность очереди и квоты зависит от тарифа Expo, оплачивать тариф для запуска автоматически не следует
Профиль `production` предназначен для AAB в магазине и требует отдельной настройки окружения перед выпуском
[Документация Expo об APK](https://docs.expo.dev/build-reference/apk/)

## Дизайн

Направление: графитовый фон `#101211`, лайм `#D4F879` для основного действия, лавандовый `#CAB9F5` для вторичного акцента. Крупные заголовки, контрастные карточки, одна понятная задача на экран. Орбиты — визуальный образ людей вокруг общего интереса. SVG-исходник значка: `apps/mobile/assets/unicore-mark.svg`.

Для отдельных макетов подходят [Figma Starter](https://www.figma.com/pricing/) (бесплатный тариф с ограничениями) и [Penpot](https://penpot.app/pricing/) (бесплатный Professional). На этом этапе можно совершенствовать дизайн непосредственно в приложении. Дальше полезны 2–3 референса и обратная связь после просмотра на телефоне.
