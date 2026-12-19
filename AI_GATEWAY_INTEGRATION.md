# Подключение приложений к AI Gateway (ai-gateway.vivonline.ru)

Руководство по интеграции внутренних сервисов и корпоративных приложений с **AI Gateway** на базе `ghcr.io/berriai/litellm-database:v1.108.31-lts`.

## 1. Общие правила

1. Базовый URL (OpenAI-совместимый): `https://ai-gateway.vivonline.ru/v1`
2. Авторизация: заголовок `Authorization: Bearer <виртуальный_ключ_проекта>`
3. **Запрещено** использовать `LITELLM_MASTER_KEY`, `DEEPSEEK_API_KEY` или `OPENAI_API_KEY` в клиентских приложениях.
4. Приложения указывают **только модельный алиас** своего проекта (например, `secretary-model`), а не реальное имя модели провайдера.
5. Смена реальной модели или провайдера выполняется на стороне шлюза в `litellm_config.yaml` без изменения кода клиентов.

## 2. Текущие проектные алиасы

| Проект | Key Alias | Model Alias | Основная модель | Бюджет | RPM / TPM |
| --- | --- | --- | --- | --- | --- |
| AI Secretary | `ai-secretary` | `secretary-model` | `deepseek/deepseek-chat` | $50 / 30d | 60 / 100,000 |
| Документы | `corp-documents` | `documents-model` | `deepseek/deepseek-chat` | $100 / 30d | 90 / 200,000 |
| Аналитика | `corp-analytics` | `analytics-model` | `deepseek/deepseek-reasoner` | $150 / 30d | 40 / 150,000 |

Активные внешние провайдеры: **DeepSeek** (`https://api.deepseek.com`) и **OpenAI** (`https://api.openai.com/v1`, прямые алиасы `gpt-4o`, `gpt-4o-mini`, `gpt-6-luna`, `text-embedding-3-small`).

## 3. Как подключить новое приложение

### Шаг 1. Добавить модельный алиас в `litellm_config.yaml`

```yaml
  - model_name: hr-model
    litellm_params:
      model: deepseek/deepseek-chat
      api_base: https://api.deepseek.com
      api_key: os.environ/DEEPSEEK_API_KEY
      timeout: 90
      max_retries: 2
    model_info:
      description: "HR Assistant — внутренний ассистент отдела кадров"
```

Примените изменения только к контейнеру `litellm`:

```bash
cd /opt/ai-gateway
docker compose -p vivonline-ai-gateway -f docker-compose.yml restart litellm
```

### Шаг 2. Выпустить отдельный виртуальный ключ проекта

```bash
cd /opt/ai-gateway
./scripts/manage-keys.sh create hr-assistant hr-model 30 30d 40 80000
```

Сохраните полученный ключ `sk-...` в защищённых переменных окружения приложения (`AI_GATEWAY_API_KEY`).
Команда `./scripts/manage-keys.sh list` **не отображает** полные ключи.

### Шаг 3. Настроить клиентское приложение

#### Переменные окружения приложения

```env
AI_GATEWAY_BASE_URL=https://ai-gateway.vivonline.ru/v1
AI_GATEWAY_API_KEY=sk-PROJECT_VIRTUAL_KEY
AI_GATEWAY_MODEL=hr-model
```

#### Python (официальный OpenAI SDK)

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url=os.environ["AI_GATEWAY_BASE_URL"],
    api_key=os.environ["AI_GATEWAY_API_KEY"],
)

response = client.chat.completions.create(
    model=os.environ["AI_GATEWAY_MODEL"],
    messages=[{"role": "user", "content": "Сформируй краткую сводку"}],
)
print(response.choices[0].message.content)
```

#### Node.js / TypeScript (официальный OpenAI SDK)

```ts
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: process.env.AI_GATEWAY_BASE_URL,
  apiKey: process.env.AI_GATEWAY_API_KEY,
});

const response = await client.chat.completions.create({
  model: process.env.AI_GATEWAY_MODEL || "hr-model",
  messages: [{ role: "user", content: "Сформируй краткую сводку" }],
});
console.log(response.choices[0].message.content);
```

#### cURL (потоковый режим SSE)

```bash
curl -N https://ai-gateway.vivonline.ru/v1/chat/completions \
  -H "Authorization: Bearer ${AI_GATEWAY_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "secretary-model",
    "stream": true,
    "messages": [{"role": "user", "content": "Привет"}]
  }'
```

## 4. Особенности `deepseek-reasoner`

- LiteLLM стандартизирует цепочку рассуждений в поле `choices[0].message.reasoning_content`.
- В `litellm_config.yaml` включён параметр `drop_params: true`, чтобы неподдерживаемые параметры не вызывали ошибку `400`.

## 5. Ротация и отзыв ключа проекта

```bash
# 1. Выпустить новый ключ (уникальный alias с UTC-меткой времени и случайным суффиксом)
./scripts/manage-keys.sh rotate ai-secretary secretary-model 50 30d 60 100000

# 2. Обновить AI_GATEWAY_API_KEY в клиентском приложении и убедиться в работе

# 3. Проверить список ключей и получить token_hash или точный key_alias старого ключа
./scripts/manage-keys.sh list

# 4. Отозвать старый ключ
./scripts/manage-keys.sh revoke <token_hash_или_key_alias>
```

## 6. Конфиденциальность данных при интеграции

- Шлюз настроен так, чтобы не сохранять тексты запросов и ответов в `LiteLLM_SpendLogs` (`store_prompts_in_spend_logs: false`), не отправлять их в stdout/внешние коллбеки (`turn_off_message_logging: true`, `set_verbose: false`) и не писать ошибки в `LiteLLM_ErrorLogs` (`disable_error_logs: true`).
- В PostgreSQL сохраняются метаданные биллинга (модель, токены, стоимость, задержка, хэш ключа, проект).
- Сами запросы передаются во внешние API провайдеров (**DeepSeek** `https://api.deepseek.com` или **OpenAI** `https://api.openai.com/v1` в зависимости от маршрута модели) и обрабатываются по их политикам конфиденциальности.
