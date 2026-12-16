# Развёртывание корпоративного AI Gateway (`ai-gateway.vivonline.ru`)

Стек на базе **LiteLLM Proxy + PostgreSQL + Docker Compose + Nginx HTTPS** для сервера `212.16.78.14`. Спроектирован с полной изоляцией от остальных Docker-контейнеров на VDS.

## 1. Архитектура и изоляция

- `vivonline-ai-gateway` — отдельное имя Docker Compose стека.
- `vivonline_ai_gateway_internal` (`internal: true`) — изолированная сеть для PostgreSQL без доступа к интернету и без проброшенных портов.
- `vivonline_ai_gateway_egress` — сеть исходящих HTTPS-запросов LiteLLM к провайдерам (DeepSeek, OpenAI и др.).
- `127.0.0.1:4000` — LiteLLM Proxy слушает только локальный loopback-интерфейс и публикуется исключительно через Nginx HTTPS.

## 2. Подготовка сервера (неразрушающий аудит)

Загрузите папку `deploy/` в `/opt/ai-gateway` и запустите проверку:

```bash
chmod +x scripts/*.sh
./scripts/check-server.sh
```

Убедитесь, что:
- порт `4000` свободен (если занят — укажите другой в `LITELLM_HOST_PORT` в `.env` и в `upstream` Nginx);
- DNS-запись `A ai-gateway.vivonline.ru -> 212.16.78.14` активна;
- существующий Nginx работает без ошибок (`nginx -t`).

## 3. Настройка переменных окружения

```bash
cp .env.example .env
chmod 600 .env
```

Сгенерируйте криптостойкие секреты:

```bash
openssl rand -hex 24            # для POSTGRES_PASSWORD и UI_PASSWORD
echo "sk-$(openssl rand -hex 24)" # для LITELLM_MASTER_KEY
echo "sk-$(openssl rand -hex 24)" # для LITELLM_SALT_KEY (не менять после первого запуска!)
```

Добавьте `DEEPSEEK_API_KEY` в `.env`. Никогда не коммитьте `.env` в Git.

## 4. Запуск Docker-стека

```bash
./scripts/deploy.sh
```

Проверка работы:

```bash
curl -fsS http://127.0.0.1:4000/health/liveliness
docker compose ps
```

## 5. Публикация через существующий Nginx и HTTPS

1. Создайте Basic Auth для административных маршрутов (`/ui`, `/key/`, `/team/`):

```bash
sudo htpasswd -c /etc/nginx/.htpasswd_ai_gateway admin
```

2. Выпустите TLS-сертификат Let's Encrypt:

```bash
sudo mkdir -p /var/www/certbot
sudo certbot certonly --webroot -w /var/www/certbot -d ai-gateway.vivonline.ru
```

3. Скопируйте конфиг и проверьте **без перезагрузки других сервисов**:

```bash
sudo cp nginx/ai-gateway.vivonline.ru.conf /etc/nginx/sites-available/ai-gateway.vivonline.ru.conf
sudo ln -s /etc/nginx/sites-available/ai-gateway.vivonline.ru.conf /etc/nginx/sites-enabled/
# Замените allow 127.0.0.1; в блоке админки на ваш IP / VPN
sudo nginx -t && sudo systemctl reload nginx
```

## 6. Выпуск виртуального ключа для нового проекта

```bash
# Создание ключа для AI Secretary (бюджет $50 / 30 дней, 60 RPM, 100 000 TPM)
./scripts/manage-keys.sh create ai-secretary secretary-model 50 30d 60 100000
```

Клиентские приложения используют **только виртуальный ключ** и алиас модели:

```bash
curl https://ai-gateway.vivonline.ru/v1/chat/completions \
  -H "Authorization: Bearer sk-PROJECT_VIRTUAL_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "secretary-model",
    "messages": [{"role": "user", "content": "Сформируй повестку встречи"}]
  }'
```

## 7. Смена модели без изменения кода клиентов

1. Отредактируйте блок `secretary-model` в `litellm_config.yaml` (например, замените `deepseek/deepseek-chat` на `deepseek/deepseek-reasoner`).
2. Перезапустите только контейнер LiteLLM:

```bash
docker compose restart litellm
```

Код клиентских приложений менять не нужно — они продолжают обращаться к `secretary-model`.

## 8. Отключение провайдера

- **Быстро:** очистите ключ провайдера (например, `DEEPSEEK_API_KEY=`) в `.env` и выполните `docker compose up -d litellm`.
- **Чисто:** удалите или закомментируйте модели провайдера в `litellm_config.yaml` и уберите его из `fallbacks`, затем выполните `docker compose restart litellm`.

## 9. Ротация ключей

1. Выпустите новый виртуальный ключ: `./scripts/manage-keys.sh rotate ai-secretary secretary-model 50 30d 60 100000`.
2. Обновите переменную окружения в клиентском приложении.
3. Убедитесь, что запросы идут по новому ключу (`./scripts/manage-keys.sh list`).
4. Отзовите старый ключ: `./scripts/manage-keys.sh revoke <старый_ключ_или_хэш>`.

## 10. Резервное копирование PostgreSQL

```bash
mkdir -p backups
docker exec ai-gateway-postgres pg_dump -U litellm litellm | gzip > "backups/litellm-$(date +%Y%m%d).sql.gz"
```
