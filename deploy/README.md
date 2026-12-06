# Боевой сервер UniCore

Сервер API на одном VPS в docker compose. Задачи и проверки — этап 8 в [docs/backend-migration.md](../docs/backend-migration.md), устройство — раздел «Боевое окружение» в [docs/backend-architecture.md](../docs/backend-architecture.md).

| Файл                      | Что это                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `docker-compose.prod.yml` | `caddy` (TLS, порты 80 и 443), `api`, `postgres`, `ops` (бэкап, проверки диска и здоровья)                |
| `Caddyfile`               | домен из `UNICORE_DOMAIN`, наружу только `/v1/*` и файлы выпусков `/releases/assets/*`, `/releases/apk/*` |
| `releases/`               | выпуски приложения (шаг 9): создаётся на сервере, пишут скрипты выпуска, в git не попадает                |
| `.env.example`            | шаблон `deploy/.env` — настройки и секреты, которые лежат только на сервере                               |
| `ops/`                    | образ служебного контейнера: скрипты `backup`, `restore`, `heartbeat`                                     |

Наружу открыт только Caddy. `api` и `postgres` доступны лишь внутри сети compose, поэтому `X-Forwarded-For` приходит к `api` только от Caddy (`TRUST_PROXY=uniquelocal`). Не добавляйте им `ports`: Docker открывает опубликованные порты в обход `ufw`.

Все команды `docker compose …` ниже выполняются в `/opt/unicore/deploy`: `COMPOSE_FILE` из `deploy/.env` указывает на `docker-compose.prod.yml`, поэтому `-f` не нужен. После правки `deploy/.env` выполните `docker compose up -d`: `restart` новые значения не подхватывает.

## 1. VPS (задача 8.1)

Ubuntu 24.04 LTS, 1–2 vCPU (для тестов хватит одного), 2–4 ГБ памяти, публичный IPv4, без публичного IPv6.

Войдите по SSH-ключу: `ssh root@<IP>` (Timeweb Cloud) или `ssh ubuntu@<IP>` (VK Cloud и другие образы с пользователем `ubuntu`), затем `sudo -i`. Дальше — под root:

```bash
# обновления системы; обновления безопасности потом ставятся сами
apt update && apt upgrade -y && apt install -y unattended-upgrades git

# пользователь deploy с sudo (adduser спросит пароль — он нужен для sudo, не для входа)
adduser deploy && usermod -aG sudo deploy
# его ключ — строки ssh-… из ключей root и ubuntu: в облачных образах у root перед ключом
# стоит команда «Please login as ubuntu», с ней deploy не войдёт
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
grep -h '^ssh-' /root/.ssh/authorized_keys /home/ubuntu/.ssh/authorized_keys 2>/dev/null | sort -u > /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys
chmod 600 /home/deploy/.ssh/authorized_keys
cat /home/deploy/.ssh/authorized_keys   # ваш ключ ssh-ed25519 …; пусто — впишите строку из своего id_ed25519.pub через echo '…' >
```

**Не закрывая эту сессию**, в новом окне проверьте `ssh deploy@<IP>` и `sudo -v` (пароль deploy). Только после этого запретите вход по паролю. Ubuntu читает `sshd_config.d/` первым, а облачный `50-cloud-init.conf` может разрешать пароль, поэтому настройка — в своём файле с префиксом `00-`:

```bash
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\n' > /etc/ssh/sshd_config.d/00-unicore.conf
sshd -t && systemctl restart ssh
sshd -T | grep -E '^(passwordauthentication|permitrootlogin)'   # no, prohibit-password

# межсетевой экран: SSH, HTTP, HTTPS и HTTP/3 (--force: без вопроса y/n, SSH уже разрешён)
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw --force enable

# swap 2 ГБ: сборка образа и Postgres на 1–2 ГБ памяти
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# Docker Engine и compose plugin из пакетов Ubuntu
apt install -y docker.io docker-compose-v2
usermod -aG docker deploy
docker compose version
```

Если у провайдера есть свой межсетевой экран (группы безопасности в VK Cloud, firewall в Timeweb Cloud), в нём тоже должны быть открыты TCP 22, 80 и 443, при желании UDP 443.

Новее Docker — по [инструкции Docker для Ubuntu](https://docs.docker.com/engine/install/ubuntu/). Если с сервера не скачиваются образы с Docker Hub, добавьте зеркало реестра в `/etc/docker/daemon.json`: `{ "registry-mirrors": ["https://mirror.gcr.io"] }` или зеркало своего хостинга, затем `systemctl restart docker`.

Проверка 8.1: с телефона в мобильной сети без VPN открывается `http://<IP>` — до запуска Caddy ответа не будет, поэтому проверяйте после шага 3 или временно через `python3 -m http.server 80`.

## 2. Домен и DNS (задача 8.3)

Запись **A** поддомена API (например, `api.<домен>`) на IP сервера. Запись **AAAA не добавляйте**: по IPv6 Docker передаёт соединение через свой прокси, и Caddy видит вместо клиента адрес Docker — лимиты входа считались бы для всех вместе.

## 3. Запуск (задачи 8.3, 8.4)

Дальше — под `deploy`: войдите заново, `ssh deploy@<IP>`, чтобы применилась группа `docker`. Без этого `docker` ответит `permission denied` на `docker.sock`.

```bash
sudo mkdir -p /opt/unicore && sudo chown deploy:deploy /opt/unicore
git clone -b backend https://github.com/Nickkitta/UniCore.git /opt/unicore   # ветка backend, пока она не слита в main
cd /opt/unicore/deploy
cp .env.example .env && chmod 600 .env
openssl rand -hex 24   # POSTGRES_PASSWORD
openssl rand -hex 32   # JWT_SECRET, ещё раз — FILES_SECRET, ещё раз — RESTIC_PASSWORD
nano .env              # UNICORE_DOMAIN и секреты; почта и бэкапы — шаги 6 и 7; оператор — раздел «Согласие и политика»
mkdir -p releases      # выпуски приложения (шаг 9): без каталога compose не запустится

docker compose up -d --build --wait
docker compose ps      # caddy, api, postgres и ops — Up, у api и postgres — healthy
```

Сервер сам применяет миграции при старте. Caddy запрашивает сертификат Let's Encrypt сразу при запуске, поэтому до `up` проверьте, что `getent hosts api.<домен>` на сервере возвращает его IP. Если DNS ещё не готов, Caddy повторяет попытки с паузами (`docker compose logs caddy`), а у Let's Encrypt есть лимит неудачных проверок в час.

**Проверки 8.3** — с другой машины, не с сервера:

```bash
curl -I https://<домен>/v1/health                  # HTTP/2 200
curl -I http://<домен>/v1/health                   # 308, Location: https://…
curl -m 5 http://<IP>:3000/v1/health               # нет ответа: порт закрыт
curl -vI https://<домен>/v1/health 2>&1 | grep -E 'issuer|expire'   # Let's Encrypt, срок в будущем
```

На сервере — реальный IP клиента в логе: `docker compose logs api | grep '"/v1/health"' | tail -3` — в `req.remoteAddress` ваш внешний адрес, а не `172.x` (адрес Caddy). Раз в минуту туда же пишет проверка здоровья из `ops` со своим адресом — ищите строку со своим IP.

**Проверка 8.4:** `docker compose restart`, затем вход, лента и фото в приложении на месте; `git grep -n JWT_SECRET` в репозитории находит только шаблоны и публичное значение в `apps/api/docker-compose.yml`.

## 4. Администратор и данные

```bash
docker compose exec api node dist/cli/admin-grant.js <email>    # выдать права (на Postgres — при работающем сервере)
docker compose exec api node dist/cli/admin-revoke.js <email>
```

**Удаление аккаунта по письму** (задача 8.10). Пользователь может удалить аккаунт сам кнопкой в профиле; если просьба пришла на `OPERATOR_EMAIL`, удалите аккаунт командой. Закон даёт на это 30 дней. Убедитесь, что письмо пришло с адреса аккаунта.

```bash
docker compose exec api node dist/cli/account-delete.js <email>   # аккаунт, его события, сообщения и фото — сразу
```

Каждое удаление оставляет в логе строку `Account deleted` с id аккаунта, без персональных данных.

Стартовый набор сидера, если тестировщикам нужны примеры событий:

```bash
docker compose exec api node dist/cli/seed.js
docker compose cp api:/app/apps/api/.local/unicore-seed ./unicore-seed   # пароли аккаунтов набора: забрать и хранить у себя
```

Файл паролей лежит в контейнере и пропадёт при его пересоздании; повторный `seed` пароли существующих аккаунтов не узнает.

## 5. Обновление

```bash
docker compose exec ops backup                  # бэкап перед обновлением
cd /opt/unicore && git pull && cd deploy
mkdir -p releases                               # один раз, если сервер поднят до задачи 8.12
docker compose up -d --build --wait             # миграции применятся при старте api
docker image prune -f                           # старые образы занимают диск
```

## 6. Почта (задача 8.5)

Письма подтверждения уходят через Yandex Cloud Postbox (выбор — заметка 8.5 в плане).

1. **Сервисный аккаунт** в том же каталоге, что и адрес Postbox: роль `postbox.sender`. В нём — **API-ключ** с областью действия `yc.postbox.send`. Ключ от бакета бэкапов для почты не подходит.
2. **Адрес:** Postbox → «Создать адрес» → домен (`unicore-app.ru`), подпись DKIM — «Простая». Postbox покажет две записи CNAME.
3. **DNS домена:**
   - две CNAME из Postbox — имя без домена, если DNS-сервис его подставляет сам;
   - TXT на корне: `v=spf1 include:spf.postbox.yandexcloud.net ~all`. Запись SPF на домене одна: если она уже есть, добавьте в неё `include:spf.postbox.yandexcloud.net` перед `~all`;
   - TXT на `_dmarc`: `v=DMARC1; p=none`.

   Дождитесь статуса DKIM `Success` на странице адреса.

4. **`deploy/.env`**, затем `docker compose up -d`:

   ```ini
   MAIL_TRANSPORT=smtp
   SMTP_URL=smtps://<идентификатор API-ключа>:<секрет>@postbox.cloud.yandex.net:465
   MAIL_FROM=UniCore <no-reply@unicore-app.ru>
   AUTH_REQUIRE_EMAIL_VERIFICATION=true
   ```

   Символы `/`, `+`, `=`, `@` и `:` в секрете заменяются %-кодами.

**`MailTimeoutError: Mail connect timed out` в логе `api`** означает, что хостинг закрыл исходящие SMTP-порты. Timeweb Cloud закрывает их на новых серверах и открывает по запросу в поддержку. Проверка: `nc -vz -w 5 postbox.cloud.yandex.net 465` (и 587) должна выдать `succeeded`. Аккаунт, письмо которому не ушло, заново не регистрируют, а запрашивают письмо ещё раз: `POST /v1/auth/resend-verification` с `{ "email": … }`.

Проверка 8.5: зарегистрируйте адреса Gmail, Яндекса и Mail.ru (`POST /v1/auth/sign-up` или из приложения). Письмо должно прийти во «Входящие», ссылка из него — подтвердить почту. Пока SMTP не настроен (`console`), ссылки видны в `docker compose logs api`.

## 7. Бэкапы (задача 8.6)

Каждую ночь в 03:30 по Волгограду `ops` сохраняет дамп базы (`pg_dump -Fc`) и каталог фото в репозиторий restic. Он лежит в S3 у **другого** провайдера, не у того, где VPS, и зашифрован `RESTIC_PASSWORD`. Снимки старше 14 дней удаляются, после каждого бэкапа выполняется `restic check`. Время последнего успешного бэкапа `ops` хранит в томе `ops_state`: по нему heartbeat понимает, что бэкап свежий (раздел 8).

1. Создайте бакет и ключ доступа к нему, впишите в `deploy/.env` `RESTIC_REPOSITORY=s3:https://<адрес S3>/<бакет>/unicore`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` и, если нужен, `AWS_DEFAULT_REGION`. Выполните `docker compose up -d`.
2. **Сохраните `RESTIC_PASSWORD` в менеджере паролей.** Без него бэкап не расшифровать, а при потере сервера пропадёт и `deploy/.env`.
3. Создайте репозиторий и сделайте первый бэкап:

   ```bash
   docker compose exec ops restic init
   docker compose exec ops backup
   docker compose exec ops restic snapshots       # снимки с тегами db и photos
   ```

**Восстановление** — на чистом экземпляре: другой VPS или Docker на своём компьютере, где в `deploy/.env` стоят `UNICORE_DOMAIN=localhost`, свободные `HTTP_PORT` и `HTTPS_PORT`, те же `RESTIC_*` и `AWS_*`, остальные секреты новые. **Не запускайте `restore` на боевом сервере ради проверки**: он заменит базу.

```bash
docker compose up -d --wait postgres            # только база: api не должен писать во время восстановления
docker compose run --rm --no-deps ops restore   # последний снимок; или restore <id снимка>
docker compose up -d --build --wait
```

`--no-deps` обязателен: без него `run` запустит и `api`, и `restore` откажется работать. База заменяется одной транзакцией: при ошибке она остаётся прежней.

**Удалённые аккаунты после восстановления на боевом сервере.** Аккаунты, удалённые после снимка, вернутся вместе с базой. До `restore` сохраните их id, после — удалите снова:

```bash
docker compose logs --no-log-prefix api | grep '"Account deleted"' > deleted-accounts.log   # до restore
# после restore — для каждого userId из файла:
docker compose exec api node dist/cli/account-delete.js --id <userId>
```

Проверка 8.6: на восстановленном экземпляре вход, лента и фото работают; дата проверки — в заметке к этапу.

## 8. Мониторинг (задача 8.7)

Оповещения шлёт [Tracker.ru](https://tracker.ru) — российский сервис, бесплатный тариф. Healthchecks.io не подходит: он с 2022 года отклоняет ping'и с российских IP (ответ 403 `Blocked`).

- **Внешняя проверка сайта:** Tracker.ru раз в 5 минут запрашивает `https://<домен>/v1/health` со своих серверов. Упавший `api`, недоступная база (503) и упавший VPS видны одинаково.
- **Heartbeat от `ops`:** раз в 10 минут `heartbeat` отправляет ping на `HEARTBEAT_URL`, но только если диски заполнены меньше чем на `DISK_ALERT_PERCENT` (80%) и последний успешный бэкап был не позже `BACKUP_MAX_AGE_HOURS` (26) часов назад. Если ping'и прекратились — переполнен диск, бэкап упал или не запускался, остановлен `ops` — Tracker.ru оповещает. Причина — в `docker compose logs ops` (строка `heartbeat withheld: …`).

1. Зарегистрируйтесь на tracker.ru и подключите уведомления: бот Telegram, а вторым каналом — почту или MAX. Telegram в России работает с перебоями, второй канал страхует.
2. Добавьте сайт `https://<домен>/v1/health`, проверка раз в 5 минут, ожидаемый ответ 200.
3. Добавьте heartbeat-монитор: ожидаемый интервал 10 минут, допуск 10–15 минут. Его адрес `https://hb.tracker.ru/ping/<token>` впишите в `deploy/.env` как `HEARTBEAT_URL`. Старые строки `HC_*` и `HEALTH_URL` из `.env` можно удалить.
4. `docker compose up -d --build --wait`. Если бэкапа ещё не было, сделайте его: `docker compose exec ops backup`, иначе heartbeat молчит.

Проверка 8.7:

- `docker compose stop api` — оповещение о сайте в течение 5 минут, `docker compose start api` — о восстановлении; то же с `postgres` (`/v1/health` отвечает 503);
- `docker compose stop ops` — через интервал и допуск heartbeat'а приходит оповещение о пропущенном ping'е, затем `docker compose start ops`;
- `docker inspect -f '{{.HostConfig.LogConfig.Config}}' unicore-api-1` показывает `max-size:10m`.

## 9. Выпуски приложения (задачи 8.8, 8.12)

Приложение обновляется двумя путями (устройство — раздел 7.5 [архитектуры](../docs/backend-architecture.md)):

- **по воздуху** — изменения JS-кода и картинок, без нового APK;
- **новым APK** — изменения нативной части; приложение показывает окно «Доступна версия …» со списком изменений.

Оба выпуска делаются с компьютера владельца, из корня репозитория. Файлы попадают в `/opt/unicore/deploy/releases` по SSH под `deploy` — тем же ключом, которым вы входите на сервер.

**Один раз:**

- Ключ подписи обновлений лежит в `%USERPROFILE%\.unicore\update-keys\private-key.pem`. Сохраните копию в менеджере паролей: без него обновления по воздуху не выпустить, а новый ключ — это новый APK для всех. В репозиторий и на сервер ключ не кладётся; в репозитории только сертификат `apps/mobile/certs/certificate.pem`.
- Другой путь к ключу задаёт `UNICORE_UPDATES_KEY`; другой сервер — `UNICORE_RELEASES_SSH` (по умолчанию `deploy@api.unicore-app.ru`) и `UNICORE_RELEASES_DIR`.
- Первое подключение по SSH спросит отпечаток сервера: выполните `ssh deploy@api.unicore-app.ru` вручную до первого выпуска.

**Новый APK** — после изменений нативной части: библиотека с нативным кодом или её версия, SDK Expo, `app.json`, иконки, `apps/mobile/fingerprint.config.js`.

```bash
npm ci                                            # зависимости как в package-lock: от них зависит runtime version
cd apps/mobile && npm run build:apk && cd ../..   # сборка EAS, versionCode растёт сам
# changes.txt — что изменилось, по пункту на строку; добавьте запись и в apps/mobile/src/data/changelog.ts
npm run release:apk -- --changes changes.txt      # последняя готовая сборка preview; --required — обязательное обновление
```

`release:apk` скачивает APK с EAS (ссылки EAS живут две недели) и сверяет runtime version сборки с компьютером. Затем загружает APK и `android.json` и проверяет `/v1/app/version` и ссылку на файл. С `--required` сборка становится минимальной: у старых — экран «Обновите приложение» без «Позже». `--build-id <id>` берёт другую сборку, `--dry-run` всё проверяет, но не загружает.

**Обновление по воздуху** — всё остальное:

```bash
# закоммитьте изменения и добавьте запись в apps/mobile/src/data/changelog.ts — её покажет «Что нового»
npm run release:ota -- --message "Исправлен чат"
```

`release:ota` отказывается выпускать незакоммиченный код. Ещё он откажет, если runtime version на компьютере не совпадает с текущим APK: значит, изменилась нативная часть, и нужен новый APK. Код собирается с `EXPO_PUBLIC_*` профиля `preview` из `eas.json`, а не из `.env`. Скрипт подписывает манифест, загружает файлы и проверяет через Caddy то, что получит телефон: манифест, подпись и каждый файл. Телефоны скачают обновление при следующем запуске. `--dry-run` собирает и подписывает без сервера.

**Откат** — выпустите прежний код заново: `git checkout <коммит>`, `npm run release:ota -- --message "Откат …"`, затем `git checkout -`. Телефон берёт только обновление новее своего, поэтому удалить файл на сервере недостаточно.

**Каталог на сервере** не входит в бэкап: обновления пересобираются из git, APK есть у владельца. Старые файлы можно удалять:

- `apk/` — кроме текущего (`android.json`);
- `updates/android/<runtime>/` — runtime version старых APK;
- `assets/` — файлы, на которые не ссылается ни один `current.json`.

**Проверка 8.12** — на телефоне в мобильной сети без VPN:

- runtime version сборки на странице EAS совпадает с `npx expo-updates runtimeversion:resolve --platform android` из `apps/mobile`;
- обновление с новым текстом и новой картинкой приходит после перезапуска, «Что нового» показывается один раз, в профиле — id обновления;
- вторая сборка вызывает окно со списком изменений, а «Скачать» ставит APK поверх с сохранением входа;
- с `--required` появляется экран «Обновите приложение»;
- в авиарежиме приложение запускается без окон и зависаний.

## Согласие и политика обработки (задача 8.9)

Приложение показывает при регистрации согласие на обработку персональных данных и политику обработки — страницы `/v1/legal/consent` и `/v1/legal/privacy`. Данные оператора в них берутся из `deploy/.env`, в репозитории их нет:

```bash
nano .env              # OPERATOR_NAME — ФИО, OPERATOR_ADDRESS — адрес, OPERATOR_EMAIL — почта для обращений
docker compose up -d   # api перечитает переменные
```

Проверка: `https://<домен>/v1/legal/consent` и `/v1/legal/privacy` показывают ваши данные без заглушек в квадратных скобках, а в `docker compose logs api` после открытия страницы нет предупреждения `OPERATOR_NAME, OPERATOR_ADDRESS or OPERATOR_EMAIL is not set`. Сами тексты — в `apps/api/src/legal/legal-documents.ts`: правка согласия требует новой `personalDataConsentVersion` в `packages/shared/src/api/legal.ts`.

## Перезагрузка VPS

`sudo reboot`, затем `docker compose ps`: все контейнеры снова `Up`. Docker запускается при загрузке, у сервисов `restart: unless-stopped`.

## Пароль Postgres

`POSTGRES_PASSWORD` применяется только при создании тома. Чтобы сменить пароль:

```bash
docker compose exec postgres psql -U unicore -c "ALTER ROLE unicore PASSWORD '<новый hex>'"
nano .env                                       # тот же пароль в POSTGRES_PASSWORD
docker compose up -d
```
