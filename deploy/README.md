# Развёртывание корпоративного AI Gateway (`ai-gateway.vivonline.ru`)

Стек на базе **LiteLLM Proxy (`ghcr.io/berriai/litellm-database:v1.108.31-lts`) + PostgreSQL + Docker Compose + Nginx HTTPS** для сервера `212.16.78.14`. Спроектирован с полной изоляцией от остальных контейнеров и сайтов на VDS.

## 1. Состав архива `deploy/`

- `docker-compose.yml` — стек `vivonline-ai-gateway` (PostgreSQL в `internal: true`, LiteLLM на `127.0.0.1:4000`).
- `litellm_config.yaml` — алиасы моделей, маршруты DeepSeek и OpenAI, fallback и настройки приватности.
- `.env.example` — безопасный шаблон переменных окружения без реальных секретов.
- `.gitignore` — защита от случайного коммита `.env`, сертификатов и дампов БД.
- `nginx/ai-gateway.vivonline.ru.conf` — HTTPS reverse proxy, rate limit, защита админки и безопасный формат логов.
- `scripts/check-server.sh` — предварительная проверка сервера (строго только чтение).
- `scripts/deploy.sh` — безопасный запуск/обновление только стека `vivonline-ai-gateway` (без `--remove-orphans`).
- `scripts/manage-keys.sh` — создание, безопасный просмотр, ротация и отзыв виртуальных ключей (JSON через Python).
- `AI_GATEWAY_INTEGRATION.md` — инструкция по подключению новых приложений и модельных алиасов.
- `API_REFERENCE.md` — справочник эндпоинтов и фактического поведения логирования.
- `README.md` — это руководство.

## 2. Архитектура и изоляция

- `vivonline-ai-gateway` — отдельное имя Docker Compose стека; все команды ограничены `-p vivonline-ai-gateway -f docker-compose.yml`.
- `vivonline_ai_gateway_internal` (`internal: true`) — изолированная сеть для PostgreSQL без интернета и без проброшенных портов.
- `vivonline_ai_gateway_egress` — сеть исходящих HTTPS-запросов LiteLLM к провайдерам (DeepSeek, OpenAI и др.).
- `127.0.0.1:4000` — LiteLLM Proxy слушает только loopback (лимит `cpus: "1.0"`, `memory: 2G`, передаётся `PROXY_BASE_URL`); внешний доступ — только через Nginx HTTPS.
- В Nginx заголовок `Authorization` фильтруется через `map $http_authorization $ai_gw_upstream_auth`: в LiteLLM передаётся только `Bearer`, а учётные данные Basic Auth Nginx не пробрасываются upstream.
- `healthcheck` проверяет основной процесс `http://127.0.0.1:4000/health/liveliness` (переменные `SEPARATE_HEALTH_APP` и `SEPARATE_HEALTH_PORT` не используются, чтобы исключить ложный `200 OK` при зависании основного процесса).

## 3. Предварительная проверка сервера (только чтение)

Загрузите папку `deploy/` в `/opt/ai-gateway` и выполните проверку:

```bash
cd /opt/ai-gateway
chmod +x scripts/*.sh
chmod 644 litellm_config.yaml
./scripts/check-server.sh 4000
```

Скрипт ничего не изменяет и проверяет: ОС и ресурсы, Docker/Compose, порты 80/443/4000/5432, конфликты имён контейнеров/сетей/томов, DNS для `ai-gateway.vivonline.ru` и `nginx -t` (при ошибке Nginx скрипт завершается с кодом `1` и явно выводит ошибку).

## 4. Настройка переменных окружения

```bash
cp .env.example .env
chmod 600 .env
```

Сгенерируйте криптостойкие секреты (hex-формат безопасен для `DATABASE_URL`):

```bash
openssl rand -hex 24              # POSTGRES_PASSWORD и UI_PASSWORD
echo "sk-$(openssl rand -hex 24)" # LITELLM_MASTER_KEY
echo "sk-$(openssl rand -hex 24)" # LITELLM_SALT_KEY (не менять после первого запуска!)
```

Заполните `PROXY_BASE_URL` (например, `https://ai-gateway.vivonline.ru`), `DEEPSEEK_API_KEY` и/или `OPENAI_API_KEY` в `.env`. **Не устанавливайте** `LITELLM_LOG=DEBUG` в продакшене. Никогда не коммитьте `.env` в Git.

## 5. Запуск Docker-стека

```bash
./scripts/deploy.sh
```

Перед запуском скрипт проверяет `.env`, отсутствие `CHANGE_ME_`, запрет `DEBUG`, конфликты контейнеров/сетей/томов, занятость порта `4000` и корректность `docker compose config`.

## 6. Публикация через существующий Nginx и HTTPS

> **Важно:** не перезаписывайте `/etc/nginx/nginx.conf` и файлы других сайтов.

1. Создайте Basic Auth для административных маршрутов:
   ```bash
   sudo htpasswd -c /etc/nginx/.htpasswd_ai_gateway admin
   ```
2. Выпустите TLS-сертификат Let's Encrypt:
   ```bash
   sudo mkdir -p /var/www/certbot
   sudo certbot certonly --webroot -w /var/www/certbot -d ai-gateway.vivonline.ru
   ```
3. Скопируйте конфиг и **замените `allow 127.0.0.1;` на реальные IP/VPN администраторов**:
   ```bash
   sudo cp nginx/ai-gateway.vivonline.ru.conf /etc/nginx/sites-available/ai-gateway.vivonline.ru.conf
   sudo nano /etc/nginx/sites-available/ai-gateway.vivonline.ru.conf
   sudo ln -s /etc/nginx/sites-available/ai-gateway.vivonline.ru.conf /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   ```
4. Проверьте, что `https://ai-gateway.vivonline.ru/health/liveliness` доступен без авторизации, а `https://ai-gateway.vivonline.ru/ui` закрыт для сторонних IP.

## 7. Создание, просмотр, ротация и отзыв ключей

```bash
# Создание ключа проекта
./scripts/manage-keys.sh create ai-secretary secretary-model 50 30d 60 100000

# Безопасный список ключей (НЕ выводит полные API-ключи)
./scripts/manage-keys.sh list

# Ротация ключа без простоя (уникальный alias с UTC timestamp + случайным суффиксом)
./scripts/manage-keys.sh rotate ai-secretary secretary-model 50 30d 60 100000

# Отзыв старого ключа по token_hash (из list) или по key_alias
./scripts/manage-keys.sh revoke <token_hash_или_key_alias>
```

Подробные примеры подключения нового приложения приведены в `AI_GATEWAY_INTEGRATION.md`.

## 8. Смена модели без изменения кода клиентов

1. Измените реальную модель у алиаса (например, `secretary-model`) в `litellm_config.yaml`.
2. Перезапустите только контейнер LiteLLM:
   ```bash
   docker compose -p vivonline-ai-gateway -f docker-compose.yml restart litellm
   ```

## 9. Резервное копирование и восстановление PostgreSQL

### Создание резервной копии

```bash
mkdir -p backups && chmod 700 backups
docker exec ai-gateway-postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' \
  | gzip > "backups/litellm-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
```

### Проверка и восстановление

```bash
# Проверить целостность архива
gzip -t backups/litellm-<TIMESTAMP>.sql.gz

# Восстановление (выполняйте при остановленном контейнере litellm)
docker compose -p vivonline-ai-gateway -f docker-compose.yml stop litellm
gunzip -c backups/litellm-<TIMESTAMP>.sql.gz \
  | docker exec -i ai-gateway-postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
docker compose -p vivonline-ai-gateway -f docker-compose.yml start litellm
```

## 10. Безопасное обновление LiteLLM

Текущая закреплённая версия: `ghcr.io/berriai/litellm-database:v1.108.31-lts`.

1. Сделайте резервную копию PostgreSQL (см. раздел 9) и сохраните текущий тег образа для отката.
2. Изучите release notes выбранной новой версии (особенно разделы *Breaking Changes* и *Database Migrations*).
3. Перед загрузкой убедитесь, что новый тег существует в registry:
   ```bash
   docker manifest inspect ghcr.io/berriai/litellm-database:<NEW_TAG>
   ```
4. Обновите `image:` в `docker-compose.yml` на конкретный новый тег (не используйте `main-stable` или `latest`).
5. Примените обновление только к `litellm`:
   ```bash
   docker compose -p vivonline-ai-gateway -f docker-compose.yml config --quiet
   docker compose -p vivonline-ai-gateway -f docker-compose.yml pull litellm
   docker compose -p vivonline-ai-gateway -f docker-compose.yml up -d litellm
   curl -fsS http://127.0.0.1:4000/health/liveliness
   ```
6. **Откат:** верните предыдущий тег в `docker-compose.yml`, выполните `up -d litellm`; при несовместимой миграции БД — восстановите дамп из шага 1.

## 11. Приватность и журналирование (фактическое поведение)

- Промпты и ответы **не** записываются в `LiteLLM_SpendLogs` (`store_prompts_in_spend_logs: false`), **не** логируются в stdout/коллбеки (`turn_off_message_logging: true`, `set_verbose: false`), ошибки **не** сохраняются в `LiteLLM_ErrorLogs` (`disable_error_logs: true`).
- В PostgreSQL **сохраняются** метаданные биллинга (модель, токены, стоимость, задержка, хэш ключа, проект), настройки виртуальных ключей и зашифрованные `LITELLM_SALT_KEY` записи моделей.
- В Nginx используются `log_format ai_gw_safe` (без `Authorization`, `Cookie`, query string и тел запросов) и `error_log warn`.
- Подробная таблица приведена в `API_REFERENCE.md`.
