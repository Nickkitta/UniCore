# Боевой сервер UniCore

Сервер API на одном VPS в docker compose. Задачи и проверки — этап 8 в [docs/backend-migration.md](../docs/backend-migration.md), устройство — раздел «Боевое окружение» в [docs/backend-architecture.md](../docs/backend-architecture.md).

| Файл                      | Что это                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `docker-compose.prod.yml` | `caddy` (TLS, порты 80 и 443), `api`, `postgres`, `ops` (бэкап, проверки диска и здоровья) |
| `Caddyfile`               | домен из `UNICORE_DOMAIN`, наружу только `/v1/*`                                           |
| `.env.example`            | шаблон `deploy/.env` — настройки и секреты, которые лежат только на сервере                |
| `ops/`                    | образ служебного контейнера: скрипты `backup`, `restore`, `disk-check`, `health-check`     |

Наружу открыт только Caddy. `api` и `postgres` доступны лишь внутри сети compose, поэтому `X-Forwarded-For` приходит к `api` только от Caddy (`TRUST_PROXY=uniquelocal`). Не добавляйте им `ports`: Docker открывает опубликованные порты в обход `ufw`.

Все команды `docker compose …` ниже выполняются в `/opt/unicore/deploy`: `COMPOSE_FILE` из `deploy/.env` указывает на `docker-compose.prod.yml`, поэтому `-f` не нужен. После правки `deploy/.env` выполните `docker compose up -d`: `restart` новые значения не подхватывает.

## 1. VPS (задача 8.1)

Ubuntu 24.04 LTS, 2 vCPU, 2–4 ГБ памяти, публичный IPv4.

```bash
# под root: пользователь с sudo и вход только по ключу
adduser deploy && usermod -aG sudo deploy
mkdir -p /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/ && chown -R deploy:deploy /home/deploy/.ssh
sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/; s/^#\?PermitRootLogin .*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
systemctl restart ssh

# межсетевой экран: SSH, HTTP, HTTPS и HTTP/3
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw enable

# swap 2 ГБ: сборка образа и Postgres на 2 ГБ памяти
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# обновления безопасности ставятся сами
apt update && apt install -y unattended-upgrades git
```

Docker Engine с compose plugin — по [инструкции Docker для Ubuntu](https://docs.docker.com/engine/install/ubuntu/), затем `usermod -aG docker deploy`. Если `docker.com` или Docker Hub недоступны с сервера, есть два обхода:

- пакеты Ubuntu `apt install docker.io docker-compose-v2`;
- зеркало реестра в `/etc/docker/daemon.json`: `{ "registry-mirrors": ["https://mirror.gcr.io"] }` или зеркало своего хостинга, затем `systemctl restart docker`.

Проверка 8.1: с телефона в мобильной сети без VPN открывается `http://<IP>` — до запуска Caddy ответа не будет, поэтому проверяйте после шага 3 или временно через `python3 -m http.server 80`.

## 2. Домен и DNS (задача 8.3)

Запись **A** поддомена API (например, `api.<домен>`) на IP сервера. Запись **AAAA не добавляйте**: по IPv6 Docker передаёт соединение через свой прокси, и Caddy видит вместо клиента адрес Docker — лимиты входа считались бы для всех вместе.

## 3. Запуск (задачи 8.3, 8.4)

```bash
sudo mkdir -p /opt/unicore && sudo chown deploy:deploy /opt/unicore
git clone https://github.com/Nickkitta/UniCore.git /opt/unicore   # закрытый репозиторий — по deploy-ключу
cd /opt/unicore/deploy
cp .env.example .env && chmod 600 .env
openssl rand -hex 24   # POSTGRES_PASSWORD
openssl rand -hex 32   # JWT_SECRET, ещё раз — FILES_SECRET, ещё раз — RESTIC_PASSWORD
nano .env              # UNICORE_DOMAIN и секреты; почта и бэкапы — шаги 6 и 7

docker compose up -d --build --wait
docker compose ps      # caddy, api, postgres и ops — Up, у api и postgres — healthy
```

Сервер сам применяет миграции при старте. Caddy получает сертификат Let's Encrypt при первом запросе к домену; DNS к этому времени должен указывать на сервер.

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
docker compose up -d --build --wait             # миграции применятся при старте api
docker image prune -f                           # старые образы занимают диск
```

## 6. Почта (задача 8.5)

В `deploy/.env`: `MAIL_TRANSPORT=smtp`, `SMTP_URL`, `MAIL_FROM` с адресом на своём домене, `AUTH_REQUIRE_EMAIL_VERIFICATION=true`, затем `docker compose up -d`. Записи SPF, DKIM и DMARC добавьте в DNS домена так, как требует SMTP-провайдер; выбор провайдера — заметка к задаче 8.5 в плане.

Проверка: зарегистрируйте адреса Gmail, Яндекса и Mail.ru — письмо во «Входящих», ссылка из него подтверждает почту. Пока SMTP не настроен (`console`), ссылки видны в `docker compose logs api`.

## 7. Бэкапы (задача 8.6)

Каждую ночь в 03:30 по Волгограду `ops` сохраняет дамп базы (`pg_dump -Fc`) и каталог фото в репозиторий restic. Он лежит в S3 у **другого** провайдера, не у того, где VPS, и зашифрован `RESTIC_PASSWORD`. Снимки старше 14 дней удаляются, после каждого бэкапа выполняется `restic check`.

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

Проверка 8.6: на восстановленном экземпляре вход, лента и фото работают; дата проверки — в заметке к этапу.

## 8. Мониторинг (задача 8.7)

`ops` сообщает о себе в [Healthchecks.io](https://healthchecks.io), а тот пишет в Telegram.

1. Зарегистрируйтесь, в проекте **Integrations → Telegram** подключите бота и включите его для всех проверок.
2. Создайте три проверки:

   | Проверка         | Расписание                                      | Grace | Переменная      |
   | ---------------- | ----------------------------------------------- | ----- | --------------- |
   | `unicore-health` | Simple, period 1 minute                         | 3 мин | `HC_HEALTH_URL` |
   | `unicore-backup` | Cron `30 3 * * *`, time zone `Europe/Volgograd` | 1 час | `HC_BACKUP_URL` |
   | `unicore-disk`   | Simple, period 10 minutes                       | 5 мин | `HC_DISK_URL`   |

3. Ping URL каждой проверки впишите в `deploy/.env`, затем `docker compose up -d`.

Как это работает:

- `health-check` каждую минуту запрашивает `https://<домен>/v1/health` через DNS, TLS и Caddy. Ошибка или 503 — база недоступна — сразу отправляет сбой.
- `disk-check` отправляет сбой, если диск заполнен на 80% или больше.
- `backup` сообщает о начале, успехе или сбое.
- Если перестал работать сам VPS или контейнер `ops`, ping'и прекращаются, и Healthchecks.io оповещает по истечении grace.

Проверка 8.7:

- `docker compose stop api` — оповещение в Telegram в течение пары минут, `docker compose start api` — сообщение о восстановлении; то же с `postgres`;
- `docker inspect -f '{{.HostConfig.LogConfig.Config}}' unicore-api-1` показывает `max-size:10m`.

Вывод заданий — в `docker compose logs ops`. Успешная проверка здоровья ничего не пишет.

## 9. APK (задача 8.8)

В `apps/mobile/eas.json` у профиля `preview`: `EXPO_PUBLIC_DATA_MODE=api` и `EXPO_PUBLIC_API_BASE_URL=https://<домен>`. Затем сборка из `apps/mobile`: `npx eas-cli@latest build --profile preview --platform android`.

## Перезагрузка VPS

`sudo reboot`, затем `docker compose ps`: все контейнеры снова `Up`. Docker запускается при загрузке, у сервисов `restart: unless-stopped`.

## Пароль Postgres

`POSTGRES_PASSWORD` применяется только при создании тома. Чтобы сменить пароль:

```bash
docker compose exec postgres psql -U unicore -c "ALTER ROLE unicore PASSWORD '<новый hex>'"
nano .env                                       # тот же пароль в POSTGRES_PASSWORD
docker compose up -d
```
