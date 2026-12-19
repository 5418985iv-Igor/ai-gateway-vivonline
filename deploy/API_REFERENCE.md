# API Reference — AI Gateway (ai-gateway.vivonline.ru)

Краткий справочник публичных и административных маршрутов LiteLLM Proxy (`ghcr.io/berriai/litellm-database:v1.108.31-lts`) за Nginx reverse proxy.

## 1. Доступность маршрутов в Nginx

| Маршрут | Доступ через HTTPS | Авторизация | Назначение |
| --- | --- | --- | --- |
| `GET /health/liveliness` | Публичный | Не требуется | Лёгкая проверка активности процесса LiteLLM (без БД и LLM) |
| `/v1/*` | Публичный (или allowlist IP РФ) | `Authorization: Bearer <virtual_key>` | OpenAI-совместимый API для клиентских приложений |
| `/litellm-asset-prefix/*` | Публичный | Не требуется | Статические ресурсы интерфейса LiteLLM UI |
| `/ui/` (и редирект `/ui` → `/ui/`) | HTTPS | Basic Auth (Nginx, `Authorization` очищается перед прокси) + вход в LiteLLM UI | Веб-интерфейс администратора |
| `/management/v1/*`, `/api/plugins/*`, `/api/capabilities`, `/litellm/*`, `/v2/*`, `/public/*`, `/model_group/*`, `/model_hub/*`, `/model_info`, `/model_cost_map`, `/models`, `/provider/*`, `/providers/*`, `/get_image`, `/get/*`, `/reload/*`, `/access_group/*`, `/ui_theme_config`, `/key/*`, `/team/*`, `/user/*`, `/model/*`, `/global/*`, `/spend/*`, `/customer/*`, `/health`, `/health/readiness`, `/metrics`, `/organization/*`, `/credentials/*`, `/budget/*`, `/audit/*`, `/config/*`, `/sso/*`, `/routes/*`, `/cache/*`, `/settings/*`, `/tag/*`, `/guardrails/*`, `/utils/*`, `/prompt/*`, `/fine_tuning/*`, `/eval/*`, `/logs/*`, `/openapi.json`, `/docs`, `/redoc` | Только доверенные IP/VPN (`176.215.1.114`) | `Authorization: Bearer <token>` (Basic Auth отсекается через `map`) | Административные API и служебные эндпоинты UI (включая загрузку провайдеров в **Add Model**) |
| Все остальные пути | Закрыто (`404`) | — | Принцип fail-closed |

## 2. Проверка работоспособности

### `GET /health/liveliness` (публичный)

```bash
curl -fsS https://ai-gateway.vivonline.ru/health/liveliness
```

### `GET /health/readiness` (локально или с админ-IP + Basic Auth)

```bash
curl -fsS http://127.0.0.1:4000/health/readiness
```

## 3. Основные клиентские эндпоинты (`/v1/`)

### `POST /v1/chat/completions`

```bash
curl -fsS https://ai-gateway.vivonline.ru/v1/chat/completions \
  -H "Authorization: Bearer ${AI_GATEWAY_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "secretary-model",
    "messages": [
      {"role": "system", "content": "Ты корпоративный ассистент."},
      {"role": "user", "content": "Составь план встречи из 3 пунктов."}
    ],
    "stream": false
  }'
```

Поддерживается потоковый режим (`"stream": true`, SSE) — в Nginx отключена буферизация (`proxy_buffering off`).

### `GET /v1/models`

Возвращает список моделей, доступных конкретному виртуальному ключу:

```bash
curl -fsS https://ai-gateway.vivonline.ru/v1/models \
  -H "Authorization: Bearer ${AI_GATEWAY_API_KEY}"
```

### Коды ошибок

| HTTP | Причина |
| --- | --- |
| `401` | Неверный, отсутствующий или отозванный виртуальный ключ |
| `403` | Ключу не разрешена запрошенная модель или IP не в allowlist |
| `429` | Превышен лимит Nginx (`limit_req`/`limit_conn`) или RPM/TPM/бюджет ключа |
| `502 / 504` | Недоступность или таймаут провайдера (DeepSeek / OpenAI) |

## 4. Административные эндпоинты (рекомендуется вызывать локально на сервере через `127.0.0.1:4000`)

Используйте скрипт `./scripts/manage-keys.sh`, который безопасно формирует JSON через Python, передаёт `Authorization` через stdin и маскирует ключи при просмотре.

| Метод и путь | Действие | Команда скрипта |
| --- | --- | --- |
| `POST /key/generate` | Выпуск виртуального ключа | `./scripts/manage-keys.sh create ...` / `rotate ...` |
| `GET /key/list?return_full_object=true&page=1&size=100` | Постраничный список ключей (в скрипте вывод очищен от секретов) | `./scripts/manage-keys.sh list` |
| `POST /key/delete` | Отзыв по `{"keys": ["<token_hash>"]}` или `{"key_aliases": ["<alias>"]}` | `./scripts/manage-keys.sh revoke <id>` |

## 5. Фактическое поведение логирования и хранения данных

| Слой | Что сохраняется | Что НЕ сохраняется |
| --- | --- | --- |
| **PostgreSQL: `LiteLLM_SpendLogs`** | Время запроса, модель/алиас, токены prompt/completion, стоимость USD, задержка, статус, хэш ключа, метаданные пользователя/проекта | Тексты промптов и ответов (`store_prompts_in_spend_logs: false`) |
| **PostgreSQL: `LiteLLM_VerificationToken`** | Хэш виртуального ключа (SHA-256), `key_alias`, список разрешённых моделей, бюджет, RPM/TPM, срок действия, метаданные | Открытые ключи провайдеров (шифруются `LITELLM_SALT_KEY`) и открытые виртуальные ключи |
| **PostgreSQL: `LiteLLM_ErrorLogs`** | Запись отключена (`disable_error_logs: true`) | Трейсбеки ошибок в БД |
| **Docker stdout/stderr (`json-file`)** | Ошибки уровня `ERROR` с ротацией (`max-size` / `max-file`) | Содержимое запросов/ответов (`set_verbose: false`, `turn_off_message_logging: true`, не использовать `DEBUG`) |
| **Nginx `ai-gateway.access.log`** | IP клиента, время, метод, `$uri` (без query string), протокол, статус, байты, время ответа, `request_id` | Заголовки `Authorization`, `Cookie`, `X-API-Key`, query string, тела запросов и ответов |
| **Nginx `ai-gateway.error.log`** | Ошибки уровня `warn` (не включать `debug`) | Штатно не пишет тела запросов и `Authorization`; при некорректных HTTP-запросах возможно появление пути/строки ошибки |
