import { GatewayState, GeneratedFile, ProjectAlias } from '../types/gateway';

function sanitizeId(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
}

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

function getActiveModels(state: GatewayState) {
  return state.providers
    .filter((p) => p.enabled)
    .flatMap((provider) =>
      provider.models
        .filter((m) => m.enabled)
        .map((model) => ({ provider, model })),
    );
}

export function generateDockerCompose(state: GatewayState): string {
  const { server, providers } = state;
  const stackName = sanitizeId(server.composeProject) || 'vivonline-ai-gateway';
  const netPrefix = stackName.replace(/-/g, '_');

  const providerEnvLines = providers
    .map((p) => {
      if (p.hidden) {
        return `      # ${p.envVar}: \${${p.envVar}:-}  # временно отключён (территориальные ограничения)`;
      }
      return `      ${p.envVar}: \${${p.envVar}:-}${p.enabled ? '' : '  # провайдер отключён'}`;
    })
    .join('\n');

  return `# Имя стека изолирует контейнеры, тома и сети от остальных проектов на VDS (${server.serverIp})
name: ${stackName}

services:
  postgres:
    image: ${server.postgresVersion}
    container_name: ai-gateway-postgres
    restart: unless-stopped
    environment:
      POSTGRES_DB: \${POSTGRES_DB:-litellm}
      POSTGRES_USER: \${POSTGRES_USER:-litellm}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?Задайте POSTGRES_PASSWORD в .env}
      PGDATA: /var/lib/postgresql/data/pgdata
    volumes:
      - ai_gateway_pgdata:/var/lib/postgresql/data
    networks:
      - ai_gateway_internal
    # Порты НЕ публикуются наружу (ни на 0.0.0.0, ни на 127.0.0.1).
    # Доступ к PostgreSQL возможен только из контейнера litellm внутри сети internal: true.
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \\"$$POSTGRES_USER\\" -d \\"$$POSTGRES_DB\\""]
      interval: 10s
      timeout: 5s
      retries: 5
      start_period: 15s
    deploy:
      resources:
        limits:
          cpus: "1.0"
          memory: 1G
    logging:
      driver: "json-file"
      options:
        max-size: "10m"
        max-file: "5"
    security_opt:
      - no-new-privileges:true

  litellm:
    # Закреплённая LTS-версия LiteLLM (не используйте плавающий тег main-stable).
    # Перед обновлением сделайте бэкап PostgreSQL и проверьте release notes (см. README.md).
    image: ${server.litellmImageTag}
    container_name: ai-gateway-litellm
    restart: unless-stopped
    depends_on:
      postgres:
        condition: service_healthy
    command:
      - "--config"
      - "/app/config.yaml"
      - "--port"
      - "4000"
      - "--num_workers"
      - "\${LITELLM_WORKERS:-${server.workers}}"
    # Публикуется СТРОГО на loopback. Внешний доступ — только через Nginx HTTPS (${server.domain}).
    ports:
      - "127.0.0.1:\${LITELLM_HOST_PORT:-${server.hostPort}}:4000"
    environment:
      DATABASE_URL: postgresql://\${POSTGRES_USER:-litellm}:\${POSTGRES_PASSWORD}@postgres:5432/\${POSTGRES_DB:-litellm}
      PROXY_BASE_URL: \${PROXY_BASE_URL}
      LITELLM_MASTER_KEY: \${LITELLM_MASTER_KEY:?Задайте LITELLM_MASTER_KEY в .env}
      LITELLM_SALT_KEY: \${LITELLM_SALT_KEY:?Задайте LITELLM_SALT_KEY в .env}
      STORE_MODEL_IN_DB: "True"
      UI_USERNAME: \${UI_USERNAME:-admin}
      UI_PASSWORD: \${UI_PASSWORD:?Задайте UI_PASSWORD в .env}
      # API-ключи провайдеров (передаются только из .env)
${providerEnvLines}
      # НЕ используйте DEBUG в продакшене: DEBUG может писать тела запросов/ответов в stdout!
      LITELLM_LOG: \${LITELLM_LOG:-${server.logLevel}}
      TZ: ${server.timezone}
    volumes:
      # Убедитесь, что файл доступен для чтения (chmod 644 litellm_config.yaml)
      - ./litellm_config.yaml:/app/config.yaml:ro
    networks:
      - ai_gateway_internal
      - ai_gateway_egress
    # Проверяем основной процесс на порту 4000 (SEPARATE_HEALTH_APP/PORT отключены намеренно:
    # отдельный процесс на 4001 может возвращать 200 OK при зависании основного приложения на 4000).
    healthcheck:
      test:
        - "CMD"
        - "python3"
        - "-c"
        - "import urllib.request, sys; r = urllib.request.urlopen('http://127.0.0.1:4000/health/liveliness', timeout=4); sys.exit(0 if r.status == 200 else 1)"
      interval: 20s
      timeout: 5s
      retries: 3
      start_period: 40s
    deploy:
      resources:
        limits:
          cpus: "1.0"
          memory: 2G
    logging:
      driver: "json-file"
      options:
        max-size: "20m"
        max-file: "5"
    security_opt:
      - no-new-privileges:true

networks:
  # Полностью изолированная внутренняя сеть без выхода во внешний мир
  ai_gateway_internal:
    name: ${netPrefix}_internal
    driver: bridge
    internal: true
  # Сеть для исходящих HTTPS-запросов LiteLLM к провайдерам (DeepSeek, OpenAI и др.)
  ai_gateway_egress:
    name: ${netPrefix}_egress
    driver: bridge

volumes:
  ai_gateway_pgdata:
    name: ${netPrefix}_pgdata
`;
}

export function generateLitellmConfig(state: GatewayState): string {
  const { server, providers, projects } = state;
  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const activeDirectAliases = new Set(getActiveModels(state).map((x) => x.model.alias));

  const projectLines: string[] = [];
  const fallbackLines: string[] = [];

  for (const project of projects) {
    if (!project.active) continue;
    const provider = providerMap.get(project.primaryProviderId);
    if (!provider || !provider.enabled) {
      projectLines.push(
        `  # ПРОПУЩЕНО: ${project.modelAlias} (${project.projectName}) — провайдер «${provider?.name ?? project.primaryProviderId}» отключён`,
      );
      continue;
    }

    const needsApiBase =
      provider.type === 'deepseek' || provider.type === 'openai-compatible';
    const apiBaseLine = needsApiBase ? `\n      api_base: ${provider.apiBase}` : '';
    const modelLine =
      provider.type === 'openai-compatible' && !project.primaryModel.startsWith('openai/')
        ? `openai/${project.primaryModel}`
        : project.primaryModel;

    projectLines.push(`  - model_name: ${project.modelAlias}
    litellm_params:
      model: ${modelLine}${apiBaseLine}
      api_key: os.environ/${provider.envVar}
      timeout: ${project.timeoutSec}
      max_retries: 2
    model_info:
      description: ${yamlQuote(`${project.projectName} — ${project.description}`)}`);

    if (project.fallbackAlias && activeDirectAliases.has(project.fallbackAlias)) {
      fallbackLines.push(`    - ${project.modelAlias}: ["${project.fallbackAlias}"]`);
    }
  }

  const directLines: string[] = [];
  for (const provider of providers) {
    if (provider.hidden) {
      directLines.push(
        `  # Провайдер «${provider.name}» временно отключён (соблюдение территориальных ограничений).`,
      );
      directLines.push('  # Конфигурация сохранена для возможного включения в будущем:');
      for (const model of provider.models) {
        directLines.push(`  # - model_name: ${model.alias}`);
        directLines.push('  #   litellm_params:');
        directLines.push(`  #     model: ${model.modelId}`);
        directLines.push(`  #     api_key: os.environ/${provider.envVar}`);
      }
      continue;
    }
    if (!provider.enabled) {
      directLines.push(`  # Провайдер «${provider.name}» отключён — маршруты не публикуются`);
      continue;
    }
    for (const model of provider.models) {
      if (!model.enabled) continue;
      const needsApiBase =
        provider.type === 'deepseek' || provider.type === 'openai-compatible';
      const apiBaseLine = needsApiBase ? `\n      api_base: ${provider.apiBase}` : '';
      const resolvedModel =
        provider.type === 'openai-compatible' && !model.modelId.startsWith('openai/')
          ? `openai/${model.modelId}`
          : model.modelId;
      const defaultTimeout = model.modelId.includes('reasoner') ? 120 : 90;

      directLines.push(`  - model_name: ${model.alias}
    litellm_params:
      model: ${resolvedModel}${apiBaseLine}
      api_key: os.environ/${provider.envVar}
      timeout: ${defaultTimeout}
      max_retries: 2`);
    }
  }

  const fallbacksBlock =
    fallbackLines.length > 0
      ? `  # Автоматическое переключение на резервную модель при сбое\n  fallbacks:\n${fallbackLines.join('\n')}`
      : '  fallbacks: []';

  return `# Конфигурация LiteLLM Proxy для ${server.domain}
# Совместимость: проверено для ${server.litellmImageTag}
# ВАЖНО: не храните реальные API-ключи в этом файле — только ссылки os.environ/...

model_list:
  # =========================================================================
  # Проектные алиасы моделей (приложения обращаются только по этим именам)
  # Реальную модель или провайдера можно сменить здесь без правок кода клиентов.
  # =========================================================================
${projectLines.length > 0 ? projectLines.join('\n\n') : '  # Нет активных проектных алиасов'}

  # =========================================================================
  # Прямые алиасы активных провайдеров (резервные маршруты и диагностика)
  # =========================================================================
${directLines.length > 0 ? directLines.join('\n\n') : '  # Все провайдеры отключены'}

router_settings:
  routing_strategy: simple-shuffle
  num_retries: 2
  timeout: 120
  allowed_fails: 3
  cooldown_time: 60
${fallbacksBlock}

general_settings:
  master_key: os.environ/LITELLM_MASTER_KEY
  database_url: os.environ/DATABASE_URL
  store_model_in_db: true
  # Приватность: НЕ сохранять тексты промптов и ответов в LiteLLM_SpendLogs
  store_prompts_in_spend_logs: ${server.storePromptsInDb ? 'true' : 'false'}
  # Приватность и защита от разрастания БД: не писать трейсбеки ошибок в LiteLLM_ErrorLogs
  disable_error_logs: true
  ui_access_mode: admin_only
  # Скрывать метаданные ключей во внешних коллбеках наблюдаемости (при их подключении)
  redact_user_api_key_info: true
  # Лимит пула задаётся НА КАЖДЫЙ worker (2 workers * 10 = 20 соединений, ниже лимита Postgres 100)
  database_connection_pool_limit: 10
  database_connection_timeout: 60

litellm_settings:
  # drop_params отбрасывает неподдерживаемые параметры (например temperature для deepseek-reasoner)
  drop_params: true
  # Приватность: не писать содержимое запросов и ответов в stdout и внешние коллбеки
  set_verbose: false
  turn_off_message_logging: ${server.turnOffMessageLogging ? 'true' : 'false'}
  json_logs: true
  request_timeout: 120
  cache: false
  success_callback: []
  failure_callback: []
`;
}

export function generateEnvExample(state: GatewayState): string {
  const { server, providers } = state;
  const providerLines = providers
    .map((p) => {
      if (p.hidden) {
        return `# ${p.envVar}=  # временно отключён (территориальные ограничения)`;
      }
      return `${p.envVar}=${p.enabled ? '' : '  # провайдер отключён'}`;
    })
    .join('\n');

  return `# Скопируйте в .env и заполните реальными значениями.
# Файл .env ЗАПРЕЩЕНО коммитить в Git! Установите права: chmod 600 .env
# Целевая версия LiteLLM: ${server.litellmImageTag}

# === Сеть и сервис (изолировано от остальных контейнеров на ${server.serverIp}) ===
PROXY_BASE_URL=https://${server.domain}
LITELLM_HOST_PORT=${server.hostPort}
LITELLM_WORKERS=${server.workers}
# Допустимые значения: ERROR или WARNING (не включайте DEBUG в продакшене!)
LITELLM_LOG=${server.logLevel}

# === PostgreSQL (внутренний контейнер, без доступа извне) ===
POSTGRES_DB=litellm
POSTGRES_USER=litellm
# Используйте только hex-символы (безопасно для подстановки в DATABASE_URL).
# Генерация: openssl rand -hex 24
POSTGRES_PASSWORD=CHANGE_ME_STRONG_DB_PASSWORD

# === LiteLLM безопасность ===
# Мастер-ключ: ТОЛЬКО для администрирования и выпуска виртуальных ключей!
# ЗАПРЕЩЕНО передавать в клиентские приложения!
# Генерация: echo "sk-$(openssl rand -hex 24)"
LITELLM_MASTER_KEY=sk-CHANGE_ME_MASTER_KEY

# Соль для шифрования ключей провайдеров в PostgreSQL.
# НЕ МЕНЯЙТЕ после первого запуска, иначе сохранённые ключи в БД станут нечитаемыми!
# Генерация: echo "sk-$(openssl rand -hex 24)"
LITELLM_SALT_KEY=sk-CHANGE_ME_SALT_KEY

# Учётная запись встроенного веб-интерфейса (защищается дополнительно IP allowlist + Basic Auth в Nginx)
UI_USERNAME=admin
# Генерация: openssl rand -hex 24
UI_PASSWORD=CHANGE_ME_STRONG_UI_PASSWORD

# === API-ключи внешних AI-провайдеров ===
# Чтобы временно отключить провайдера, оставьте значение пустым и уберите модели в litellm_config.yaml.
${providerLines}
`;
}

export function generateGitignore(): string {
  return `.env
.env.*
!.env.example
*.pem
*.key
*.crt
.htpasswd*
backups/
*.sql
*.sql.gz
*.dump
*.log
`;
}

export function generateNginxConfig(state: GatewayState): string {
  const { server } = state;
  const adminIps = server.adminAllowedIps
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const adminAllowBlock =
    adminIps.length > 0
      ? adminIps.map((ip) => `        allow ${ip};`).join('\n')
      : '        allow 127.0.0.1;';

  const clientIps = server.clientAllowedIps
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const clientAllowBlock =
    clientIps.length > 0
      ? `${clientIps.map((ip) => `        allow ${ip};`).join('\n')}\n        deny all;\n\n`
      : `        # При наличии статических IP у серверов РФ раскомментируйте:\n        # allow 1.2.3.4;\n        # deny all;\n\n`;

  const basicAuthBlock = server.enableBasicAuth
    ? `\n        auth_basic "AI Gateway Admin";\n        auth_basic_user_file /etc/nginx/.htpasswd_ai_gateway;\n`
    : '';

  return `# Nginx конфигурация для ${server.domain}
# Размещение: /etc/nginx/sites-available/${server.domain}.conf
# Активация:  ln -s /etc/nginx/sites-available/${server.domain}.conf /etc/nginx/sites-enabled/
#             nginx -t && systemctl reload nginx
#
# ВАЖНО:
# - НЕ перезаписывайте /etc/nginx/nginx.conf и конфигурации других сайтов!
# - Уникальные имена зон/upstream/map (ai_gw_*) не конфликтуют с другими сайтами на ${server.serverIp}.
# - В стандартной схеме Debian/Ubuntu файлы в sites-enabled/ подключаются внутри http{}.

# Зоны ограничения частоты запросов и соединений
limit_req_zone $binary_remote_addr zone=ai_gw_api_limit:10m rate=${server.nginxRateLimitRps}r/s;
limit_req_zone $binary_remote_addr zone=ai_gw_admin_limit:5m rate=5r/s;
limit_conn_zone $binary_remote_addr zone=ai_gw_conn_limit:10m;

# Безопасное переключение Connection только для WebSocket-запросов (не ломает keepalive)
map $http_upgrade $ai_gw_connection_upgrade {
    default upgrade;
    ''      '';
}

# Защита от конфликта/утечки Nginx Basic Auth:
# в LiteLLM передаётся только Authorization: Bearer ...; заголовок Basic Auth очищается.
map $http_authorization $ai_gw_upstream_auth {
    default "";
    ~*^Bearer\\s+ $http_authorization;
}

# Безопасный формат логов:
# - $uri НЕ включает query string ($args / $request_uri), чтобы секреты в URL не попали в журнал
# - НЕ записываются заголовки Authorization, Cookie, X-API-Key и тела запросов/ответов
log_format ai_gw_safe '$remote_addr - [$time_local] "$request_method $uri $server_protocol" '
                      'status=$status bytes=$body_bytes_sent rt=$request_time '
                      'urt=$upstream_response_time req_id=$request_id';

upstream vivonline_litellm_backend {
    server 127.0.0.1:${server.hostPort};
    keepalive 32;
}

# HTTP: редирект на HTTPS + проверка Let's Encrypt
server {
    listen 80;
    listen [::]:80;
    server_name ${server.domain};

    server_tokens off;

    access_log /var/log/nginx/ai-gateway.access.log ai_gw_safe;
    error_log  /var/log/nginx/ai-gateway.error.log warn;

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
        allow all;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

# HTTPS: основной шлюз API
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name ${server.domain};

    server_tokens off;

    ssl_certificate     /etc/letsencrypt/live/${server.domain}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${server.domain}/privkey.pem;

    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5:!RC4;
    ssl_prefer_server_ciphers on;
    ssl_session_cache shared:ai_gw_ssl:10m;
    ssl_session_timeout 10m;

    # Заголовки безопасности (наследуются всеми location ниже)
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "DENY" always;
    add_header Referrer-Policy "no-referrer" always;

    # Не переключайте error_log на уровень debug в продакшене!
    access_log /var/log/nginx/ai-gateway.access.log ai_gw_safe;
    error_log  /var/log/nginx/ai-gateway.error.log warn;

    client_max_body_size ${server.maxBodySizeMb}m;

    # 1. Публичный healthcheck без авторизации (не вызывает LLM и не обращается к БД)
    location = /health/liveliness {
        proxy_pass http://vivonline_litellm_backend/health/liveliness;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Authorization "";
        proxy_set_header Connection "";
        access_log off;
    }

    # 2. Единый OpenAI-совместимый API для корпоративных проектов
    location /v1/ {
${clientAllowBlock}        limit_req zone=ai_gw_api_limit burst=${server.nginxBurst} nodelay;
        limit_conn ai_gw_conn_limit 30;
        limit_req_status 429;
        limit_conn_status 429;

        proxy_pass http://vivonline_litellm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Port $server_port;
        proxy_set_header X-Request-ID $request_id;
        proxy_set_header Authorization $ai_gw_upstream_auth;
        proxy_set_header Connection "";

        # Критично для потокового вывода (SSE / stream: true)
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding on;

        proxy_connect_timeout 15s;
        proxy_send_timeout 120s;
        proxy_read_timeout 300s;
    }

    # Статические ресурсы LiteLLM UI
    location ^~ /litellm-asset-prefix/ {
        proxy_pass http://vivonline_litellm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_read_timeout 120s;
    }

    # Редирект /ui -> /ui/
    location = /ui {
        return 301 /ui/;
    }

    # 3. Интерфейс LiteLLM: Basic Auth Nginx (учётные данные Basic Auth не передаются в LiteLLM)
    location ^~ /ui/ {${basicAuthBlock}
        limit_req zone=ai_gw_admin_limit burst=10 nodelay;
        limit_req_status 429;

        proxy_pass http://vivonline_litellm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Port $server_port;
        proxy_set_header X-Request-ID $request_id;
        proxy_set_header Authorization "";
        proxy_read_timeout 120s;
    }

    # 4. Административные API и служебные эндпоинты UI (включая /public/*, /providers, /get/* для формы Add Model и /get_image для логотипа).
    # Доступ только с доверенного IP; через $ai_gw_upstream_auth передаётся только Authorization: Bearer.
    location ~ ^/(management/v1|api/plugins|api/capabilities|litellm|v2|public|model_group|model_hub|model_info|model_cost_map|models|provider|providers|get_image|get|reload|access_group|ui_theme_config|key|team|user|model|global|spend|customer|health|metrics|organization|credentials|budget|audit|config|sso|routes|cache|settings|tag|guardrails|utils|prompt|fine_tuning|eval|logs|openapi\\.json|docs|redoc)(?:$|/) {
${adminAllowBlock}
        deny all;

        limit_req zone=ai_gw_admin_limit burst=10 nodelay;
        limit_req_status 429;

        proxy_pass http://vivonline_litellm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Port $server_port;
        proxy_set_header X-Request-ID $request_id;
        proxy_set_header Authorization $ai_gw_upstream_auth;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $ai_gw_connection_upgrade;

        proxy_read_timeout 120s;
    }

    # 5. Закрыть всё остальное (принцип fail-closed)
    location / {
        return 404;
    }
}
`;
}

export function generateCheckServerScript(state: GatewayState): string {
  const { server } = state;
  const stackName = sanitizeId(server.composeProject) || 'vivonline-ai-gateway';
  const netPrefix = stackName.replace(/-/g, '_');

  return `#!/usr/bin/env bash
# Неразрушающая предварительная проверка сервера ${server.serverIp} перед развёртыванием AI Gateway.
# Скрипт работает СТРОГО В РЕЖИМЕ ЧТЕНИЯ: ничего не устанавливает, не меняет и не перезапускает.
# Использование: ./scripts/check-server.sh [host_port]
set -uo pipefail

DOMAIN="${server.domain}"
EXPECTED_IP="${server.serverIp}"
PROJECT_NAME="${stackName}"
GATEWAY_PORT="\${1:-${server.hostPort}}"
EXPECTED_CONTAINERS=("ai-gateway-postgres" "ai-gateway-litellm")
EXPECTED_NETWORKS=("${netPrefix}_internal" "${netPrefix}_egress")
EXPECTED_VOLUMES=("${netPrefix}_pgdata")

ERRORS=0
WARNINGS=0

err()  { echo "[ОШИБКА] $*"; ERRORS=$((ERRORS + 1)); }
warn() { echo "[ВНИМАНИЕ] $*"; WARNINGS=$((WARNINGS + 1)); }
ok()   { echo "[OK] $*"; }
info() { echo "[ИНФО] $*"; }

if ! [[ "$GATEWAY_PORT" =~ ^[0-9]+$ ]] || (( GATEWAY_PORT < 1024 || GATEWAY_PORT > 65535 )); then
  err "Некорректный порт AI Gateway: '$GATEWAY_PORT' (ожидается 1024..65535)."
  exit 1
fi

echo "=== 1. Система и ресурсы ==="
if [[ -f /etc/os-release ]]; then
  grep -E '^(NAME|VERSION|ID)=' /etc/os-release || true
fi
uname -sr
if command -v free >/dev/null 2>&1; then
  free -h
else
  warn "Утилита free не найдена."
fi
if command -v df >/dev/null 2>&1; then
  df -h /
fi

echo ""
echo "=== 2. Docker и Docker Compose ==="
DOCKER_OK=0
if command -v docker >/dev/null 2>&1; then
  if docker --version; then
    DOCKER_OK=1
  else
    err "Команда docker вернула ошибку."
  fi
else
  err "Docker не установлен."
fi

if (( DOCKER_OK == 1 )); then
  if docker compose version; then
    ok "Docker Compose v2 доступен."
  else
    err "Плагин docker compose (v2) недоступен."
  fi

  if docker info >/dev/null 2>&1; then
    echo "Текущие работающие контейнеры (только чтение):"
    docker ps --format "table {{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}"
  else
    err "Нет доступа к Docker daemon (проверьте запуск службы и права пользователя)."
    DOCKER_OK=0
  fi
fi

echo ""
echo "=== 3. Проверка портов (80, 443, \${GATEWAY_PORT}, 5432) ==="
PORT_TOOL=""
if command -v ss >/dev/null 2>&1; then
  PORT_TOOL="ss"
elif command -v netstat >/dev/null 2>&1; then
  PORT_TOOL="netstat"
fi

if [[ -z "$PORT_TOOL" ]]; then
  warn "Утилиты ss и netstat не найдены — проверка портов пропущена."
else
  LISTENING=""
  if [[ "$PORT_TOOL" == "ss" ]]; then
    LISTENING="$(ss -tlnp 2>/dev/null || ss -tln 2>/dev/null || true)"
  else
    LISTENING="$(netstat -tlnp 2>/dev/null || netstat -tln 2>/dev/null || true)"
  fi

  for PORT in 80 443 "$GATEWAY_PORT" 5432; do
    MATCH="$(printf '%s\\n' "$LISTENING" | grep -E "[:.]\${PORT}([[:space:]]|\$)" || true)"
    if [[ -z "$MATCH" ]]; then
      if [[ "$PORT" == "80" || "$PORT" == "443" ]]; then
        warn "Порт \${PORT} не прослушивается (для HTTPS-шлюза ожидается работающий Nginx)."
      else
        ok "Порт \${PORT} свободен."
      fi
    else
      echo "Порт \${PORT} занят:"
      printf '%s\\n' "$MATCH"
      if [[ "$PORT" == "$GATEWAY_PORT" ]]; then
        OWN_PORT=""
        if (( DOCKER_OK == 1 )); then
          OWN_PORT="$(docker ps --filter "name=^/ai-gateway-litellm\$" --filter "label=com.docker.compose.project=\${PROJECT_NAME}" --format '{{.Ports}}' 2>/dev/null || true)"
        fi
        if [[ -n "$OWN_PORT" ]] && printf '%s\\n' "$OWN_PORT" | grep -q ":\${GATEWAY_PORT}->"; then
          info "Порт \${GATEWAY_PORT} занят собственным контейнером ai-gateway-litellm проекта \${PROJECT_NAME}."
        else
          err "Порт \${GATEWAY_PORT} занят другим процессом или контейнером. Выберите свободный LITELLM_HOST_PORT."
        fi
      elif [[ "$PORT" == "5432" ]]; then
        info "Порт 5432 занят на хосте, но ai-gateway-postgres НЕ публикует 5432 наружу (конфликта не будет)."
      else
        info "Порт \${PORT} занят (ожидаемо, если там работает существующий Nginx)."
      fi
    fi
  done
fi

echo ""
echo "=== 4. Проверка конфликтов имён контейнеров ==="
if (( DOCKER_OK == 1 )); then
  for CNAME in "\${EXPECTED_CONTAINERS[@]}"; do
    EXISTING="$(docker ps -a --filter "name=^/\${CNAME}\$" --format '{{.Names}}' 2>/dev/null || true)"
    if [[ -z "$EXISTING" ]]; then
      ok "Имя контейнера \${CNAME} свободно."
    else
      OWNER="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$CNAME" 2>/dev/null || echo "")"
      if [[ "$OWNER" == "$PROJECT_NAME" ]]; then
        info "Контейнер \${CNAME} уже принадлежит проекту \${PROJECT_NAME}."
      else
        err "Конфликт имени контейнера \${CNAME}: принадлежит '\${OWNER:-неизвестно}', а не '\${PROJECT_NAME}'."
      fi
    fi
  done
else
  warn "Проверка контейнеров пропущена (Docker недоступен)."
fi

echo ""
echo "=== 5. Существующие Docker-сети и тома ==="
if (( DOCKER_OK == 1 )); then
  docker network ls --format "table {{.Name}}\\t{{.Driver}}\\t{{.Scope}}"
  for NET in "\${EXPECTED_NETWORKS[@]}"; do
    if docker network inspect "$NET" >/dev/null 2>&1; then
      NET_OWNER="$(docker network inspect -f '{{ index .Labels "com.docker.compose.project" }}' "$NET" 2>/dev/null || echo "")"
      if [[ "$NET_OWNER" == "$PROJECT_NAME" ]]; then
        info "Сеть \${NET} уже принадлежит проекту \${PROJECT_NAME}."
      else
        err "Конфликт имени Docker-сети \${NET}: принадлежит '\${NET_OWNER:-неизвестно}'."
      fi
    else
      ok "Имя Docker-сети \${NET} свободно."
    fi
  done

  for VOL in "\${EXPECTED_VOLUMES[@]}"; do
    if docker volume inspect "$VOL" >/dev/null 2>&1; then
      VOL_OWNER="$(docker volume inspect -f '{{ index .Labels "com.docker.compose.project" }}' "$VOL" 2>/dev/null || echo "")"
      if [[ "$VOL_OWNER" == "$PROJECT_NAME" ]]; then
        info "Том \${VOL} уже принадлежит проекту \${PROJECT_NAME}."
      else
        err "Конфликт имени Docker-тома \${VOL}: принадлежит '\${VOL_OWNER:-неизвестно}'."
      fi
    else
      ok "Имя Docker-тома \${VOL} свободно."
    fi
  done
else
  warn "Проверка Docker-сетей и томов пропущена (Docker недоступен)."
fi

echo ""
echo "=== 6. DNS для \${DOMAIN} ==="
RESOLVED_IPS=""
if command -v getent >/dev/null 2>&1; then
  RESOLVED_IPS="$(getent ahosts "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u || true)"
elif command -v dig >/dev/null 2>&1; then
  RESOLVED_IPS="$(dig +short A "$DOMAIN" 2>/dev/null | sort -u || true)"
fi

if [[ -z "$RESOLVED_IPS" ]]; then
  warn "DNS-запись для \${DOMAIN} пока не разрешается с этого сервера."
else
  echo "Найденные адреса для \${DOMAIN}:"
  printf '%s\\n' "$RESOLVED_IPS"
  if printf '%s\\n' "$RESOLVED_IPS" | grep -qx "$EXPECTED_IP"; then
    ok "DNS указывает на ожидаемый IP \${EXPECTED_IP}."
  else
    warn "DNS для \${DOMAIN} не содержит ожидаемый IP \${EXPECTED_IP}."
  fi
fi

echo ""
echo "=== 7. Проверка Nginx (только чтение) ==="
if command -v nginx >/dev/null 2>&1; then
  nginx -v 2>&1 || true
  if [[ -d /etc/nginx/sites-enabled ]]; then
    echo "Включённые сайты (/etc/nginx/sites-enabled/):"
    ls -la /etc/nginx/sites-enabled/
  elif [[ -d /etc/nginx/conf.d ]]; then
    echo "Файлы (/etc/nginx/conf.d/):"
    ls -la /etc/nginx/conf.d/
  fi

  if [[ -e "/etc/nginx/sites-available/\${DOMAIN}.conf" || -e "/etc/nginx/sites-enabled/\${DOMAIN}.conf" ]]; then
    warn "Конфигурация Nginx для \${DOMAIN} уже существует — проверьте перед перезаписью."
  fi

  NGINX_TEST_OUT=""
  if NGINX_TEST_OUT="$(nginx -t 2>&1)"; then
    ok "Проверка конфигурации Nginx (nginx -t) прошла успешно."
    printf '%s\\n' "$NGINX_TEST_OUT"
  else
    NGINX_RC=$?
    err "Проверка конфигурации Nginx (nginx -t) завершилась с ошибкой (код \${NGINX_RC})!"
    printf '%s\\n' "$NGINX_TEST_OUT"
  fi
else
  warn "Системный Nginx не найден (проверьте, не используется ли Nginx/Traefik/Caddy в Docker)."
fi

echo ""
echo "=== Итог предварительной проверки ==="
echo "Ошибок: \${ERRORS}, Предупреждений: \${WARNINGS}"
if (( ERRORS > 0 )); then
  echo "Статус: НЕ ГОТОВО К РАЗВЁРТЫВАНИЮ. Устраните ошибки выше."
  exit 1
fi
echo "Статус: блокирующих ошибок не обнаружено (проверьте предупреждения)."
`;
}

export function generateDeployScript(state: GatewayState): string {
  const { server } = state;
  const stackName = sanitizeId(server.composeProject) || 'vivonline-ai-gateway';
  const netPrefix = stackName.replace(/-/g, '_');

  return `#!/usr/bin/env bash
# Безопасный запуск/обновление ТОЛЬКО стека ${stackName}.
# НЕ удаляет orphan-контейнеры и НЕ затрагивает сети/контейнеры/сайты других проектов.
set -euo pipefail

PROJECT_NAME="${stackName}"
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="\${APP_DIR}/docker-compose.yml"
CONFIG_FILE="\${APP_DIR}/litellm_config.yaml"
ENV_FILE="\${APP_DIR}/.env"
COMPOSE_CMD=(docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE")

cd "$APP_DIR"

if [[ ! -f "$COMPOSE_FILE" ]]; then
  echo "ОШИБКА: не найден $COMPOSE_FILE"
  exit 1
fi

if [[ ! -f "$CONFIG_FILE" ]]; then
  echo "ОШИБКА: не найден $CONFIG_FILE"
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ОШИБКА: файл .env не найден. Выполните: cp .env.example .env && chmod 600 .env"
  exit 1
fi

if grep -q "CHANGE_ME_" "$ENV_FILE"; then
  echo "ОШИБКА: в .env остались шаблонные значения CHANGE_ME_*. Замените их на надёжные секреты."
  exit 1
fi

# Права на .env (только владелец)
ENV_PERMS="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || stat -f '%Lp' "$ENV_FILE")"
if [[ "$ENV_PERMS" != "600" && "$ENV_PERMS" != "400" ]]; then
  echo "ВНИМАНИЕ: ограничиваю права на .env (\${ENV_PERMS} -> 600)."
  chmod 600 "$ENV_FILE"
fi

# Конфиг LiteLLM должен быть доступен для чтения non-root пользователю внутри контейнера
CONFIG_PERMS="$(stat -c '%a' "$CONFIG_FILE" 2>/dev/null || stat -f '%Lp' "$CONFIG_FILE")"
if [[ "$CONFIG_PERMS" == *0 ]]; then
  echo "ВНИМАНИЕ: выставляю права 644 на litellm_config.yaml для чтения внутри контейнера."
  chmod 644 "$CONFIG_FILE"
fi

# Безопасное чтение значений из .env без выполнения shell-кода
read_env_var() {
  local key="$1"
  local fallback="\${2:-}"
  python3 - "$ENV_FILE" "$key" "$fallback" <<'PY'
import sys
path, target, fallback = sys.argv[1], sys.argv[2], sys.argv[3]
val = fallback
with open(path, 'r', encoding='utf-8') as f:
    for line in f:
        s = line.strip()
        if not s or s.startswith('#') or '=' not in s:
            continue
        k, v = s.split('=', 1)
        if k.strip() == target:
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in ('"', "'"):
                v = v[1:-1]
            val = v
            break
print(val)
PY
}

HOST_PORT="$(read_env_var LITELLM_HOST_PORT "${server.hostPort}")"
if ! [[ "$HOST_PORT" =~ ^[0-9]+$ ]] || (( HOST_PORT < 1024 || HOST_PORT > 65535 )); then
  echo "ОШИБКА: некорректное значение LITELLM_HOST_PORT='\${HOST_PORT}' (ожидается 1024..65535)."
  exit 1
fi

LOG_LEVEL="$(read_env_var LITELLM_LOG "${server.logLevel}")"
if [[ "\${LOG_LEVEL^^}" == "DEBUG" ]]; then
  echo "ОШИБКА: LITELLM_LOG=DEBUG запрещён в продакшене (риск записи тел запросов/ответов в логи)."
  exit 1
fi

echo "1/5. Проверка Docker и Docker Compose..."
docker --version >/dev/null
docker compose version >/dev/null
if ! docker info >/dev/null 2>&1; then
  echo "ОШИБКА: нет доступа к Docker daemon."
  exit 1
fi

echo "2/5. Проверка отсутствия конфликтов контейнеров, сетей и томов..."
for CNAME in "ai-gateway-postgres" "ai-gateway-litellm"; do
  if docker ps -a --filter "name=^/\${CNAME}\$" --format '{{.Names}}' | grep -qx "$CNAME"; then
    OWNER="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$CNAME" 2>/dev/null || echo "")"
    if [[ "$OWNER" != "$PROJECT_NAME" ]]; then
      echo "ОШИБКА: контейнер \${CNAME} уже существует и принадлежит проекту '\${OWNER:-неизвестно}'."
      exit 1
    fi
  fi
done

for NET in "${netPrefix}_internal" "${netPrefix}_egress"; do
  if docker network inspect "$NET" >/dev/null 2>&1; then
    OWNER="$(docker network inspect -f '{{ index .Labels "com.docker.compose.project" }}' "$NET" 2>/dev/null || echo "")"
    if [[ "$OWNER" != "$PROJECT_NAME" ]]; then
      echo "ОШИБКА: Docker-сеть \${NET} уже существует и принадлежит проекту '\${OWNER:-неизвестно}'."
      exit 1
    fi
  fi
done

for VOL in "${netPrefix}_pgdata"; do
  if docker volume inspect "$VOL" >/dev/null 2>&1; then
    OWNER="$(docker volume inspect -f '{{ index .Labels "com.docker.compose.project" }}' "$VOL" 2>/dev/null || echo "")"
    if [[ "$OWNER" != "$PROJECT_NAME" ]]; then
      echo "ОШИБКА: Docker-том \${VOL} уже существует и принадлежит проекту '\${OWNER:-неизвестно}'."
      exit 1
    fi
  fi
done

echo "3/5. Проверка занятости порта \${HOST_PORT}..."
PORT_BUSY=0
if command -v ss >/dev/null 2>&1; then
  if ss -tln 2>/dev/null | grep -Eq "[:.]\${HOST_PORT}[[:space:]]"; then
    PORT_BUSY=1
  fi
elif command -v netstat >/dev/null 2>&1; then
  if netstat -tln 2>/dev/null | grep -Eq "[:.]\${HOST_PORT}[[:space:]]"; then
    PORT_BUSY=1
  fi
fi

if (( PORT_BUSY == 1 )); then
  OWN_PORT="$(docker ps --filter "name=^/ai-gateway-litellm\$" --filter "label=com.docker.compose.project=\${PROJECT_NAME}" --format '{{.Ports}}' 2>/dev/null || true)"
  if [[ -n "$OWN_PORT" ]] && printf '%s\\n' "$OWN_PORT" | grep -q ":\${HOST_PORT}->"; then
    echo "ИНФО: порт \${HOST_PORT} уже используется собственным контейнером ai-gateway-litellm (выполняется обновление)."
  else
    echo "ОШИБКА: порт \${HOST_PORT} занят другим процессом или контейнером. Укажите другой LITELLM_HOST_PORT в .env."
    exit 1
  fi
fi

echo "4/5. Валидация конфигурации Docker Compose..."
"\${COMPOSE_CMD[@]}" config --quiet

echo "5/5. Запуск стека \${PROJECT_NAME} (без --remove-orphans)..."
"\${COMPOSE_CMD[@]}" pull
"\${COMPOSE_CMD[@]}" up -d

echo "Ожидание готовности сервиса на http://127.0.0.1:\${HOST_PORT}/health/liveliness ..."
for _ in $(seq 1 30); do
  if curl -fsS --max-time 4 "http://127.0.0.1:\${HOST_PORT}/health/liveliness" >/dev/null 2>&1; then
    echo "OK: AI Gateway запущен и отвечает на /health/liveliness."
    "\${COMPOSE_CMD[@]}" ps
    exit 0
  fi
  sleep 2
done

echo "ОШИБКА: сервис не ответил за 60 секунд. Проверьте логи:"
echo "  docker compose -p \${PROJECT_NAME} -f \${COMPOSE_FILE} logs --tail=50 litellm"
exit 1
`;
}

export function generateManageKeysScript(state: GatewayState): string {
  const { server } = state;
  return `#!/usr/bin/env bash
# Управление виртуальными API-ключами проектов (создание, список, ротация, отзыв).
# - Использует Python для безопасной сборки JSON (без ручной подстановки shell-переменных).
# - Передаёт Authorization-заголовок через stdin (curl --config -), не раскрывая мастер-ключ в ps.
# - НЕ выводит полные API-ключи при просмотре списка.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="\${APP_DIR}/.env"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ОШИБКА: не найден $ENV_FILE" >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "ОШИБКА: требуется python3 для безопасного формирования JSON." >&2
  exit 1
fi

# Безопасное чтение параметров из .env (без source / выполнения shell-кода)
read_env_var() {
  local key="$1"
  local fallback="\${2:-}"
  python3 - "$ENV_FILE" "$key" "$fallback" <<'PY'
import sys
path, target, fallback = sys.argv[1], sys.argv[2], sys.argv[3]
val = fallback
with open(path, 'r', encoding='utf-8') as f:
    for line in f:
        s = line.strip()
        if not s or s.startswith('#') or '=' not in s:
            continue
        k, v = s.split('=', 1)
        if k.strip() == target:
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in ('"', "'"):
                v = v[1:-1]
            val = v
            break
print(val)
PY
}

LITELLM_HOST_PORT="$(read_env_var LITELLM_HOST_PORT "${server.hostPort}")"
LITELLM_MASTER_KEY="$(read_env_var LITELLM_MASTER_KEY "")"

if [[ -z "$LITELLM_MASTER_KEY" || "$LITELLM_MASTER_KEY" == *CHANGE_ME_* ]]; then
  echo "ОШИБКА: LITELLM_MASTER_KEY не задан или содержит шаблон CHANGE_ME_." >&2
  exit 1
fi

if ! [[ "$LITELLM_HOST_PORT" =~ ^[0-9]+$ ]] || (( LITELLM_HOST_PORT < 1024 || LITELLM_HOST_PORT > 65535 )); then
  echo "ОШИБКА: некорректный LITELLM_HOST_PORT='\${LITELLM_HOST_PORT}'." >&2
  exit 1
fi

GATEWAY_URL="http://127.0.0.1:\${LITELLM_HOST_PORT}"

usage() {
  cat <<EOF
Использование:
  $0 create <alias> <models_csv> [max_budget_usd] [duration] [rpm_limit] [tpm_limit]
     Пример: $0 create ai-secretary secretary-model 50 30d 60 100000

  $0 list
     Показать список выпущенных ключей и расход (БЕЗ полных API-ключей)

  $0 rotate <project_alias> <models_csv> [max_budget_usd] [duration] [rpm_limit] [tpm_limit]
     Выпустить новый ключ с уникальным именем (UTC timestamp + случайный суффикс).
     После обновления клиента отзовите старый ключ командой revoke.

  $0 revoke <token_hash_or_key_alias>
     Отозвать виртуальный ключ по его token_hash (из команды list) или по key_alias
EOF
}

api_get() {
  local path="$1"
  local esc_key="\${LITELLM_MASTER_KEY//\\\\/\\\\\\\\}"
  esc_key="\${esc_key//\\"/\\\\\\"}"
  printf 'header = "Authorization: Bearer %s"\\n' "$esc_key" \\
    | curl -fsS --max-time 20 --config - "\${GATEWAY_URL}\${path}"
}

api_post_json() {
  local path="$1"
  local payload="$2"
  local esc_key="\${LITELLM_MASTER_KEY//\\\\/\\\\\\\\}"
  esc_key="\${esc_key//\\"/\\\\\\"}"
  printf 'header = "Authorization: Bearer %s"\\nheader = "Content-Type: application/json"\\n' "$esc_key" \\
    | curl -fsS --max-time 20 --config - -X POST --data-binary "$payload" "\${GATEWAY_URL}\${path}"
}

build_generate_payload() {
  local alias_name="$1"
  local models_csv="$2"
  local budget="$3"
  local duration="$4"
  local rpm="$5"
  local tpm="$6"
  local project_name="$7"
  local rotated_flag="$8"

  python3 - "$alias_name" "$models_csv" "$budget" "$duration" "$rpm" "$tpm" "$project_name" "$rotated_flag" <<'PY'
import datetime, json, re, sys

alias_name, models_csv, budget_s, duration, rpm_s, tpm_s, project_name, rotated_flag = sys.argv[1:9]

if not re.fullmatch(r'[A-Za-z0-9._-]+', alias_name):
    sys.exit("ОШИБКА: некорректный alias (разрешены латиница, цифры, ., _, -).")
if not re.fullmatch(r'[A-Za-z0-9._-]+', project_name):
    sys.exit("ОШИБКА: некорректное имя проекта.")

models = [m.strip() for m in models_csv.split(',') if m.strip()]
if not models:
    sys.exit("ОШИБКА: укажите хотя бы одну модель.")
for m in models:
    if not re.fullmatch(r'[A-Za-z0-9._:/-]+', m):
        sys.exit(f"ОШИБКА: некорректное имя модели: {m}")

try:
    budget = float(budget_s)
    if budget <= 0:
        raise ValueError
except ValueError:
    sys.exit("ОШИБКА: max_budget_usd должен быть положительным числом.")

if not re.fullmatch(r'[0-9]+(s|m|h|d|mo)', duration):
    sys.exit("ОШИБКА: duration должен быть в формате вроде 1d, 7d, 30d, 1mo.")

try:
    rpm = int(rpm_s)
    tpm = int(tpm_s)
    if rpm <= 0 or tpm <= 0:
        raise ValueError
except ValueError:
    sys.exit("ОШИБКА: rpm_limit и tpm_limit должны быть положительными целыми числами.")

metadata = {"project": project_name}
if rotated_flag == "1":
    metadata["rotated_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()

payload = {
    "key_alias": alias_name,
    "models": models,
    "max_budget": budget,
    "budget_duration": duration,
    "rpm_limit": rpm,
    "tpm_limit": tpm,
    "metadata": metadata,
}
print(json.dumps(payload, ensure_ascii=False))
PY
}

print_created_key() {
  local response="$1"
  echo "ВНИМАНИЕ: сохраните выпущенный ключ в защищённом хранилище — при вызове 'list' полный ключ не отображается." >&2
  python3 - "$response" <<'PY'
import json, sys
data = json.loads(sys.argv[1])
safe = {
    "key_alias": data.get("key_alias"),
    "key": data.get("key"),
    "token_hash": data.get("token"),
    "models": data.get("models"),
    "max_budget": data.get("max_budget"),
    "budget_duration": data.get("budget_duration"),
    "rpm_limit": data.get("rpm_limit"),
    "tpm_limit": data.get("tpm_limit"),
    "expires": data.get("expires"),
    "metadata": data.get("metadata"),
}
print(json.dumps(safe, indent=2, ensure_ascii=False))
PY
}

CMD="\${1:-}"
case "$CMD" in
  create)
    ALIAS="\${2:?Укажите alias проекта}"
    MODELS_CSV="\${3:?Укажите список моделей через запятую}"
    BUDGET="\${4:-50}"
    DURATION="\${5:-30d}"
    RPM="\${6:-60}"
    TPM="\${7:-100000}"

    PAYLOAD="$(build_generate_payload "$ALIAS" "$MODELS_CSV" "$BUDGET" "$DURATION" "$RPM" "$TPM" "$ALIAS" "0")"
    RESPONSE="$(api_post_json "/key/generate" "$PAYLOAD")"
    print_created_key "$RESPONSE"
    ;;

  list)
    PAGE=1
    ALL_ITEMS="[]"
    while true; do
      RESP="$(api_get "/key/list?return_full_object=true&page=\${PAGE}&size=100")"
      PARSED="$(python3 - "$ALL_ITEMS" "$RESP" <<'PY'
import json, sys

def mask_key_name(val):
    if not val or not isinstance(val, str):
        return None
    if len(val) <= 10:
        return "sk-****"
    return f"{val[:6]}...{val[-4:]}"

items = json.loads(sys.argv[1])
data = json.loads(sys.argv[2])
raw_keys = data.get("keys") or []
for entry in raw_keys:
    if isinstance(entry, str):
        items.append({"token_hash": entry, "key_name_masked": "sk-****"})
        continue
    meta = entry.get("metadata") or {}
    items.append({
        "key_alias": entry.get("key_alias"),
        "project": meta.get("project"),
        "key_name_masked": mask_key_name(entry.get("key_name")),
        "token_hash": entry.get("token"),
        "models": entry.get("models"),
        "spend": entry.get("spend"),
        "max_budget": entry.get("max_budget"),
        "budget_duration": entry.get("budget_duration"),
        "rpm_limit": entry.get("rpm_limit"),
        "tpm_limit": entry.get("tpm_limit"),
        "blocked": entry.get("blocked"),
        "expires": entry.get("expires"),
        "rotated_at": meta.get("rotated_at"),
    })

total_pages = int(data.get("total_pages") or 1)
current_page = int(data.get("current_page") or 1)
has_more = "1" if current_page < total_pages else "0"
print(has_more)
print(json.dumps(items, ensure_ascii=False))
PY
)"
      HAS_MORE="$(printf '%s\\n' "$PARSED" | head -n1)"
      ALL_ITEMS="$(printf '%s\\n' "$PARSED" | tail -n +2)"
      if [[ "$HAS_MORE" != "1" ]]; then
        break
      fi
      PAGE=$((PAGE + 1))
    done

    python3 - "$ALL_ITEMS" <<'PY'
import json, sys
print(json.dumps({"keys": json.loads(sys.argv[1])}, indent=2, ensure_ascii=False))
PY
    ;;

  rotate)
    ALIAS="\${2:?Укажите alias проекта}"
    MODELS_CSV="\${3:?Укажите список моделей через запятую}"
    BUDGET="\${4:-50}"
    DURATION="\${5:-30d}"
    RPM="\${6:-60}"
    TPM="\${7:-100000}"

    SUFFIX="$(python3 -c 'import datetime, secrets; print(datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + secrets.token_hex(2))')"
    NEW_ALIAS="\${ALIAS}-\${SUFFIX}"

    PAYLOAD="$(build_generate_payload "$NEW_ALIAS" "$MODELS_CSV" "$BUDGET" "$DURATION" "$RPM" "$TPM" "$ALIAS" "1")"
    echo "Создаётся новый ключ с уникальным alias=\${NEW_ALIAS}. После обновления .env клиента отзовите старый ключ командой revoke." >&2
    RESPONSE="$(api_post_json "/key/generate" "$PAYLOAD")"
    print_created_key "$RESPONSE"
    ;;

  revoke)
    TARGET="\${2:?Укажите token_hash (из list) или key_alias для отзыва}"
    PAYLOAD="$(python3 - "$TARGET" <<'PY'
import json, re, sys
target = sys.argv[1].strip()
if not target:
    sys.exit("ОШИБКА: пустой идентификатор ключа.")
if re.fullmatch(r'[0-9a-fA-F]{64}', target):
    print(json.dumps({"keys": [target]}))
elif target.startswith("sk-"):
    print("ВНИМАНИЕ: передан bearer-ключ sk-... Рекомендуется использовать token_hash или key_alias, чтобы ключ не оставался в истории команд.", file=sys.stderr)
    print(json.dumps({"keys": [target]}))
elif re.fullmatch(r'[A-Za-z0-9._-]+', target):
    print(json.dumps({"key_aliases": [target]}))
else:
    sys.exit("ОШИБКА: некорректный token_hash или key_alias.")
PY
)"
    RESPONSE="$(api_post_json "/key/delete" "$PAYLOAD")"
    python3 - "$RESPONSE" <<'PY'
import json, sys
print(json.dumps(json.loads(sys.argv[1]), indent=2, ensure_ascii=False))
PY
    ;;

  *)
    usage
    exit 1
    ;;
esac
`;
}

export function generateIntegrationDoc(state: GatewayState): string {
  const { server, projects } = state;
  const activeProjects = projects.filter((p) => p.active);
  const projectRows = activeProjects
    .map(
      (p) =>
        `| ${p.projectName} | \`${p.keyAlias}\` | \`${p.modelAlias}\` | \`${p.primaryModel}\` | $${p.maxBudgetUsd} / ${p.budgetDuration} | ${p.rpmLimit} / ${p.tpmLimit.toLocaleString('en-US')} |`,
    )
    .join('\n');

  const sample = activeProjects[0];
  const sampleAlias = sample?.modelAlias ?? 'secretary-model';
  const sampleKeyAlias = sample?.keyAlias ?? 'ai-secretary';

  return `# Подключение приложений к AI Gateway (${server.domain})

Руководство по интеграции внутренних сервисов и корпоративных приложений с **AI Gateway** на базе \`${server.litellmImageTag}\`.

## 1. Общие правила

1. Базовый URL (OpenAI-совместимый): \`https://${server.domain}/v1\`
2. Авторизация: заголовок \`Authorization: Bearer <виртуальный_ключ_проекта>\`
3. **Запрещено** использовать \`LITELLM_MASTER_KEY\`, \`DEEPSEEK_API_KEY\` или \`OPENAI_API_KEY\` в клиентских приложениях.
4. Приложения указывают **только модельный алиас** своего проекта (например, \`${sampleAlias}\`), а не реальное имя модели провайдера.
5. Смена реальной модели или провайдера выполняется на стороне шлюза в \`litellm_config.yaml\` без изменения кода клиентов.

## 2. Текущие проектные алиасы

| Проект | Key Alias | Model Alias | Основная модель | Бюджет | RPM / TPM |
| --- | --- | --- | --- | --- | --- |
${projectRows || '| — | — | — | — | — | — |'}

Активные внешние провайдеры: **DeepSeek** (\`https://api.deepseek.com\`) и **OpenAI** (\`https://api.openai.com/v1\`, прямые алиасы \`gpt-4o\`, \`gpt-4o-mini\`, \`gpt-6-luna\`, \`text-embedding-3-small\`).

## 3. Как подключить новое приложение

### Шаг 1. Добавить модельный алиас в \`litellm_config.yaml\`

\`\`\`yaml
  - model_name: hr-model
    litellm_params:
      model: deepseek/deepseek-chat
      api_base: https://api.deepseek.com
      api_key: os.environ/DEEPSEEK_API_KEY
      timeout: 90
      max_retries: 2
    model_info:
      description: "HR Assistant — внутренний ассистент отдела кадров"
\`\`\`

Примените изменения только к контейнеру \`litellm\`:

\`\`\`bash
cd ${server.deployPath}
docker compose -p ${server.composeProject} -f docker-compose.yml restart litellm
\`\`\`

### Шаг 2. Выпустить отдельный виртуальный ключ проекта

\`\`\`bash
cd ${server.deployPath}
./scripts/manage-keys.sh create hr-assistant hr-model 30 30d 40 80000
\`\`\`

Сохраните полученный ключ \`sk-...\` в защищённых переменных окружения приложения (\`AI_GATEWAY_API_KEY\`).
Команда \`./scripts/manage-keys.sh list\` **не отображает** полные ключи.

### Шаг 3. Настроить клиентское приложение

#### Переменные окружения приложения

\`\`\`env
AI_GATEWAY_BASE_URL=https://${server.domain}/v1
AI_GATEWAY_API_KEY=sk-PROJECT_VIRTUAL_KEY
AI_GATEWAY_MODEL=hr-model
\`\`\`

#### Python (официальный OpenAI SDK)

\`\`\`python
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
\`\`\`

#### Node.js / TypeScript (официальный OpenAI SDK)

\`\`\`ts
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
\`\`\`

#### cURL (потоковый режим SSE)

\`\`\`bash
curl -N https://${server.domain}/v1/chat/completions \\
  -H "Authorization: Bearer \${AI_GATEWAY_API_KEY}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${sampleAlias}",
    "stream": true,
    "messages": [{"role": "user", "content": "Привет"}]
  }'
\`\`\`

## 4. Особенности \`deepseek-reasoner\`

- LiteLLM стандартизирует цепочку рассуждений в поле \`choices[0].message.reasoning_content\`.
- В \`litellm_config.yaml\` включён параметр \`drop_params: true\`, чтобы неподдерживаемые параметры не вызывали ошибку \`400\`.

## 5. Ротация и отзыв ключа проекта

\`\`\`bash
# 1. Выпустить новый ключ (уникальный alias с UTC-меткой времени и случайным суффиксом)
./scripts/manage-keys.sh rotate ${sampleKeyAlias} ${sampleAlias} 50 30d 60 100000

# 2. Обновить AI_GATEWAY_API_KEY в клиентском приложении и убедиться в работе

# 3. Проверить список ключей и получить token_hash или точный key_alias старого ключа
./scripts/manage-keys.sh list

# 4. Отозвать старый ключ
./scripts/manage-keys.sh revoke <token_hash_или_key_alias>
\`\`\`

## 6. Конфиденциальность данных при интеграции

- Шлюз настроен так, чтобы не сохранять тексты запросов и ответов в \`LiteLLM_SpendLogs\` (\`store_prompts_in_spend_logs: false\`), не отправлять их в stdout/внешние коллбеки (\`turn_off_message_logging: true\`, \`set_verbose: false\`) и не писать ошибки в \`LiteLLM_ErrorLogs\` (\`disable_error_logs: true\`).
- В PostgreSQL сохраняются метаданные биллинга (модель, токены, стоимость, задержка, хэш ключа, проект).
- Сами запросы передаются во внешние API провайдеров (**DeepSeek** \`https://api.deepseek.com\` или **OpenAI** \`https://api.openai.com/v1\` в зависимости от маршрута модели) и обрабатываются по их политикам конфиденциальности.
`;
}

export function generateApiReferenceDoc(state: GatewayState): string {
  const { server } = state;
  return `# API Reference — AI Gateway (${server.domain})

Краткий справочник публичных и административных маршрутов LiteLLM Proxy (\`${server.litellmImageTag}\`) за Nginx reverse proxy.

## 1. Доступность маршрутов в Nginx

| Маршрут | Доступ через HTTPS | Авторизация | Назначение |
| --- | --- | --- | --- |
| \`GET /health/liveliness\` | Публичный | Не требуется | Лёгкая проверка активности процесса LiteLLM (без БД и LLM) |
| \`/v1/*\` | Публичный (или allowlist IP РФ) | \`Authorization: Bearer <virtual_key>\` | OpenAI-совместимый API для клиентских приложений |
| \`/litellm-asset-prefix/*\` | Публичный | Не требуется | Статические ресурсы интерфейса LiteLLM UI |
| \`/ui/\` (и редирект \`/ui\` → \`/ui/\`) | HTTPS | Basic Auth (Nginx, \`Authorization\` очищается перед прокси) + вход в LiteLLM UI | Веб-интерфейс администратора |
| \`/management/v1/*\`, \`/api/plugins/*\`, \`/api/capabilities\`, \`/litellm/*\`, \`/v2/*\`, \`/public/*\`, \`/model_group/*\`, \`/model_hub/*\`, \`/model_info\`, \`/model_cost_map\`, \`/models\`, \`/provider/*\`, \`/providers/*\`, \`/get_image\`, \`/get/*\`, \`/reload/*\`, \`/access_group/*\`, \`/ui_theme_config\`, \`/key/*\`, \`/team/*\`, \`/user/*\`, \`/model/*\`, \`/global/*\`, \`/spend/*\`, \`/customer/*\`, \`/health\`, \`/health/readiness\`, \`/metrics\`, \`/organization/*\`, \`/credentials/*\`, \`/budget/*\`, \`/audit/*\`, \`/config/*\`, \`/sso/*\`, \`/routes/*\`, \`/cache/*\`, \`/settings/*\`, \`/tag/*\`, \`/guardrails/*\`, \`/utils/*\`, \`/prompt/*\`, \`/fine_tuning/*\`, \`/eval/*\`, \`/logs/*\`, \`/openapi.json\`, \`/docs\`, \`/redoc\` | Только доверенные IP/VPN (\`${server.adminAllowedIps}\`) | \`Authorization: Bearer <token>\` (Basic Auth отсекается через \`map\`) | Административные API и служебные эндпоинты UI (включая загрузку провайдеров в **Add Model**) |
| Все остальные пути | Закрыто (\`404\`) | — | Принцип fail-closed |

## 2. Проверка работоспособности

### \`GET /health/liveliness\` (публичный)

\`\`\`bash
curl -fsS https://${server.domain}/health/liveliness
\`\`\`

### \`GET /health/readiness\` (локально или с админ-IP + Basic Auth)

\`\`\`bash
curl -fsS http://127.0.0.1:${server.hostPort}/health/readiness
\`\`\`

## 3. Основные клиентские эндпоинты (\`/v1/\`)

### \`POST /v1/chat/completions\`

\`\`\`bash
curl -fsS https://${server.domain}/v1/chat/completions \\
  -H "Authorization: Bearer \${AI_GATEWAY_API_KEY}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "secretary-model",
    "messages": [
      {"role": "system", "content": "Ты корпоративный ассистент."},
      {"role": "user", "content": "Составь план встречи из 3 пунктов."}
    ],
    "stream": false
  }'
\`\`\`

Поддерживается потоковый режим (\`"stream": true\`, SSE) — в Nginx отключена буферизация (\`proxy_buffering off\`).

### \`GET /v1/models\`

Возвращает список моделей, доступных конкретному виртуальному ключу:

\`\`\`bash
curl -fsS https://${server.domain}/v1/models \\
  -H "Authorization: Bearer \${AI_GATEWAY_API_KEY}"
\`\`\`

### Коды ошибок

| HTTP | Причина |
| --- | --- |
| \`401\` | Неверный, отсутствующий или отозванный виртуальный ключ |
| \`403\` | Ключу не разрешена запрошенная модель или IP не в allowlist |
| \`429\` | Превышен лимит Nginx (\`limit_req\`/\`limit_conn\`) или RPM/TPM/бюджет ключа |
| \`502 / 504\` | Недоступность или таймаут провайдера (DeepSeek / OpenAI) |

## 4. Административные эндпоинты (рекомендуется вызывать локально на сервере через \`127.0.0.1:${server.hostPort}\`)

Используйте скрипт \`./scripts/manage-keys.sh\`, который безопасно формирует JSON через Python, передаёт \`Authorization\` через stdin и маскирует ключи при просмотре.

| Метод и путь | Действие | Команда скрипта |
| --- | --- | --- |
| \`POST /key/generate\` | Выпуск виртуального ключа | \`./scripts/manage-keys.sh create ...\` / \`rotate ...\` |
| \`GET /key/list?return_full_object=true&page=1&size=100\` | Постраничный список ключей (в скрипте вывод очищен от секретов) | \`./scripts/manage-keys.sh list\` |
| \`POST /key/delete\` | Отзыв по \`{"keys": ["<token_hash>"]}\` или \`{"key_aliases": ["<alias>"]}\` | \`./scripts/manage-keys.sh revoke <id>\` |

## 5. Фактическое поведение логирования и хранения данных

| Слой | Что сохраняется | Что НЕ сохраняется |
| --- | --- | --- |
| **PostgreSQL: \`LiteLLM_SpendLogs\`** | Время запроса, модель/алиас, токены prompt/completion, стоимость USD, задержка, статус, хэш ключа, метаданные пользователя/проекта | Тексты промптов и ответов (\`store_prompts_in_spend_logs: false\`) |
| **PostgreSQL: \`LiteLLM_VerificationToken\`** | Хэш виртуального ключа (SHA-256), \`key_alias\`, список разрешённых моделей, бюджет, RPM/TPM, срок действия, метаданные | Открытые ключи провайдеров (шифруются \`LITELLM_SALT_KEY\`) и открытые виртуальные ключи |
| **PostgreSQL: \`LiteLLM_ErrorLogs\`** | Запись отключена (\`disable_error_logs: true\`) | Трейсбеки ошибок в БД |
| **Docker stdout/stderr (\`json-file\`)** | Ошибки уровня \`ERROR\` с ротацией (\`max-size\` / \`max-file\`) | Содержимое запросов/ответов (\`set_verbose: false\`, \`turn_off_message_logging: true\`, не использовать \`DEBUG\`) |
| **Nginx \`ai-gateway.access.log\`** | IP клиента, время, метод, \`$uri\` (без query string), протокол, статус, байты, время ответа, \`request_id\` | Заголовки \`Authorization\`, \`Cookie\`, \`X-API-Key\`, query string, тела запросов и ответов |
| **Nginx \`ai-gateway.error.log\`** | Ошибки уровня \`warn\` (не включать \`debug\`) | Штатно не пишет тела запросов и \`Authorization\`; при некорректных HTTP-запросах возможно появление пути/строки ошибки |
`;
}

export function generateReadme(state: GatewayState): string {
  const { server, projects } = state;
  const stackName = sanitizeId(server.composeProject) || 'vivonline-ai-gateway';
  const firstProject = projects[0];
  const sampleKeyAlias = firstProject?.keyAlias || 'ai-secretary';
  const sampleModelAlias = firstProject?.modelAlias || 'secretary-model';
  const sampleBudget = firstProject?.maxBudgetUsd ?? 50;
  const sampleDuration = firstProject?.budgetDuration ?? '30d';
  const sampleRpm = firstProject?.rpmLimit ?? 60;
  const sampleTpm = firstProject?.tpmLimit ?? 100000;

  return `# Развёртывание корпоративного AI Gateway (\`${server.domain}\`)

Стек на базе **LiteLLM Proxy (\`${server.litellmImageTag}\`) + PostgreSQL + Docker Compose + Nginx HTTPS** для сервера \`${server.serverIp}\`. Спроектирован с полной изоляцией от остальных контейнеров и сайтов на VDS.

## 1. Состав архива \`deploy/\`

- \`docker-compose.yml\` — стек \`${stackName}\` (PostgreSQL в \`internal: true\`, LiteLLM на \`127.0.0.1:${server.hostPort}\`).
- \`litellm_config.yaml\` — алиасы моделей, маршруты DeepSeek и OpenAI, fallback и настройки приватности.
- \`.env.example\` — безопасный шаблон переменных окружения без реальных секретов.
- \`.gitignore\` — защита от случайного коммита \`.env\`, сертификатов и дампов БД.
- \`nginx/${server.domain}.conf\` — HTTPS reverse proxy, rate limit, защита админки и безопасный формат логов.
- \`scripts/check-server.sh\` — предварительная проверка сервера (строго только чтение).
- \`scripts/deploy.sh\` — безопасный запуск/обновление только стека \`${stackName}\` (без \`--remove-orphans\`).
- \`scripts/manage-keys.sh\` — создание, безопасный просмотр, ротация и отзыв виртуальных ключей (JSON через Python).
- \`AI_GATEWAY_INTEGRATION.md\` — инструкция по подключению новых приложений и модельных алиасов.
- \`API_REFERENCE.md\` — справочник эндпоинтов и фактического поведения логирования.
- \`README.md\` — это руководство.

## 2. Архитектура и изоляция

- \`${stackName}\` — отдельное имя Docker Compose стека; все команды ограничены \`-p ${stackName} -f docker-compose.yml\`.
- \`${stackName.replace(/-/g, '_')}_internal\` (\`internal: true\`) — изолированная сеть для PostgreSQL без интернета и без проброшенных портов.
- \`${stackName.replace(/-/g, '_')}_egress\` — сеть исходящих HTTPS-запросов LiteLLM к провайдерам (DeepSeek, OpenAI и др.).
- \`127.0.0.1:${server.hostPort}\` — LiteLLM Proxy слушает только loopback (лимит \`cpus: "1.0"\`, \`memory: 2G\`, передаётся \`PROXY_BASE_URL\`); внешний доступ — только через Nginx HTTPS.
- В Nginx заголовок \`Authorization\` фильтруется через \`map $http_authorization $ai_gw_upstream_auth\`: в LiteLLM передаётся только \`Bearer\`, а учётные данные Basic Auth Nginx не пробрасываются upstream.
- \`healthcheck\` проверяет основной процесс \`http://127.0.0.1:4000/health/liveliness\` (переменные \`SEPARATE_HEALTH_APP\` и \`SEPARATE_HEALTH_PORT\` не используются, чтобы исключить ложный \`200 OK\` при зависании основного процесса).

## 3. Предварительная проверка сервера (только чтение)

Загрузите папку \`deploy/\` в \`${server.deployPath}\` и выполните проверку:

\`\`\`bash
cd ${server.deployPath}
chmod +x scripts/*.sh
chmod 644 litellm_config.yaml
./scripts/check-server.sh ${server.hostPort}
\`\`\`

Скрипт ничего не изменяет и проверяет: ОС и ресурсы, Docker/Compose, порты 80/443/${server.hostPort}/5432, конфликты имён контейнеров/сетей/томов, DNS для \`${server.domain}\` и \`nginx -t\` (при ошибке Nginx скрипт завершается с кодом \`1\` и явно выводит ошибку).

## 4. Настройка переменных окружения

\`\`\`bash
cp .env.example .env
chmod 600 .env
\`\`\`

Сгенерируйте криптостойкие секреты (hex-формат безопасен для \`DATABASE_URL\`):

\`\`\`bash
openssl rand -hex 24              # POSTGRES_PASSWORD и UI_PASSWORD
echo "sk-$(openssl rand -hex 24)" # LITELLM_MASTER_KEY
echo "sk-$(openssl rand -hex 24)" # LITELLM_SALT_KEY (не менять после первого запуска!)
\`\`\`

Заполните \`PROXY_BASE_URL\` (например, \`https://${server.domain}\`), \`DEEPSEEK_API_KEY\` и/или \`OPENAI_API_KEY\` в \`.env\`. **Не устанавливайте** \`LITELLM_LOG=DEBUG\` в продакшене. Никогда не коммитьте \`.env\` в Git.

## 5. Запуск Docker-стека

\`\`\`bash
./scripts/deploy.sh
\`\`\`

Перед запуском скрипт проверяет \`.env\`, отсутствие \`CHANGE_ME_\`, запрет \`DEBUG\`, конфликты контейнеров/сетей/томов, занятость порта \`${server.hostPort}\` и корректность \`docker compose config\`.

## 6. Публикация через существующий Nginx и HTTPS

> **Важно:** не перезаписывайте \`/etc/nginx/nginx.conf\` и файлы других сайтов.

1. Создайте Basic Auth для административных маршрутов:
   \`\`\`bash
   sudo htpasswd -c /etc/nginx/.htpasswd_ai_gateway admin
   \`\`\`
2. Выпустите TLS-сертификат Let's Encrypt:
   \`\`\`bash
   sudo mkdir -p /var/www/certbot
   sudo certbot certonly --webroot -w /var/www/certbot -d ${server.domain}
   \`\`\`
3. Скопируйте конфиг и **замените \`allow 127.0.0.1;\` на реальные IP/VPN администраторов**:
   \`\`\`bash
   sudo cp nginx/${server.domain}.conf /etc/nginx/sites-available/${server.domain}.conf
   sudo nano /etc/nginx/sites-available/${server.domain}.conf
   sudo ln -s /etc/nginx/sites-available/${server.domain}.conf /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   \`\`\`
4. Проверьте, что \`https://${server.domain}/health/liveliness\` доступен без авторизации, а \`https://${server.domain}/ui\` закрыт для сторонних IP.

## 7. Создание, просмотр, ротация и отзыв ключей

\`\`\`bash
# Создание ключа проекта
./scripts/manage-keys.sh create ${sampleKeyAlias} ${sampleModelAlias} ${sampleBudget} ${sampleDuration} ${sampleRpm} ${sampleTpm}

# Безопасный список ключей (НЕ выводит полные API-ключи)
./scripts/manage-keys.sh list

# Ротация ключа без простоя (уникальный alias с UTC timestamp + случайным суффиксом)
./scripts/manage-keys.sh rotate ${sampleKeyAlias} ${sampleModelAlias} ${sampleBudget} ${sampleDuration} ${sampleRpm} ${sampleTpm}

# Отзыв старого ключа по token_hash (из list) или по key_alias
./scripts/manage-keys.sh revoke <token_hash_или_key_alias>
\`\`\`

Подробные примеры подключения нового приложения приведены в \`AI_GATEWAY_INTEGRATION.md\`.

## 8. Смена модели без изменения кода клиентов

1. Измените реальную модель у алиаса (например, \`${sampleModelAlias}\`) в \`litellm_config.yaml\`.
2. Перезапустите только контейнер LiteLLM:
   \`\`\`bash
   docker compose -p ${stackName} -f docker-compose.yml restart litellm
   \`\`\`

## 9. Резервное копирование и восстановление PostgreSQL

### Создание резервной копии

\`\`\`bash
mkdir -p backups && chmod 700 backups
docker exec ai-gateway-postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' \\
  | gzip > "backups/litellm-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
\`\`\`

### Проверка и восстановление

\`\`\`bash
# Проверить целостность архива
gzip -t backups/litellm-<TIMESTAMP>.sql.gz

# Восстановление (выполняйте при остановленном контейнере litellm)
docker compose -p ${stackName} -f docker-compose.yml stop litellm
gunzip -c backups/litellm-<TIMESTAMP>.sql.gz \\
  | docker exec -i ai-gateway-postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
docker compose -p ${stackName} -f docker-compose.yml start litellm
\`\`\`

## 10. Безопасное обновление LiteLLM

Текущая закреплённая версия: \`${server.litellmImageTag}\`.

1. Сделайте резервную копию PostgreSQL (см. раздел 9) и сохраните текущий тег образа для отката.
2. Изучите release notes выбранной новой версии (особенно разделы *Breaking Changes* и *Database Migrations*).
3. Перед загрузкой убедитесь, что новый тег существует в registry:
   \`\`\`bash
   docker manifest inspect ghcr.io/berriai/litellm-database:<NEW_TAG>
   \`\`\`
4. Обновите \`image:\` в \`docker-compose.yml\` на конкретный новый тег (не используйте \`main-stable\` или \`latest\`).
5. Примените обновление только к \`litellm\`:
   \`\`\`bash
   docker compose -p ${stackName} -f docker-compose.yml config --quiet
   docker compose -p ${stackName} -f docker-compose.yml pull litellm
   docker compose -p ${stackName} -f docker-compose.yml up -d litellm
   curl -fsS http://127.0.0.1:${server.hostPort}/health/liveliness
   \`\`\`
6. **Откат:** верните предыдущий тег в \`docker-compose.yml\`, выполните \`up -d litellm\`; при несовместимой миграции БД — восстановите дамп из шага 1.

## 11. Приватность и журналирование (фактическое поведение)

- Промпты и ответы **не** записываются в \`LiteLLM_SpendLogs\` (\`store_prompts_in_spend_logs: false\`), **не** логируются в stdout/коллбеки (\`turn_off_message_logging: true\`, \`set_verbose: false\`), ошибки **не** сохраняются в \`LiteLLM_ErrorLogs\` (\`disable_error_logs: true\`).
- В PostgreSQL **сохраняются** метаданные биллинга (модель, токены, стоимость, задержка, хэш ключа, проект), настройки виртуальных ключей и зашифрованные \`LITELLM_SALT_KEY\` записи моделей.
- В Nginx используются \`log_format ai_gw_safe\` (без \`Authorization\`, \`Cookie\`, query string и тел запросов) и \`error_log warn\`.
- Подробная таблица приведена в \`API_REFERENCE.md\`.
`;
}

export function generateAllFiles(state: GatewayState): GeneratedFile[] {
  const { server } = state;
  return [
    {
      path: 'docker-compose.yml',
      language: 'yaml',
      summary: 'Изолированный стек PostgreSQL + закреплённый LiteLLM LTS с healthcheck на порту 4000.',
      content: generateDockerCompose(state),
    },
    {
      path: 'litellm_config.yaml',
      language: 'yaml',
      summary: 'Алиасы проектов, маршруты DeepSeek и OpenAI, fallback и приватные логи.',
      content: generateLitellmConfig(state),
    },
    {
      path: '.env.example',
      language: 'env',
      summary: 'Безопасный шаблон переменных окружения без реальных секретов.',
      content: generateEnvExample(state),
    },
    {
      path: '.gitignore',
      language: 'text',
      summary: 'Защита от попадания .env, сертификатов, htpasswd и дампов БД в Git.',
      content: generateGitignore(),
    },
    {
      path: `nginx/${server.domain}.conf`,
      language: 'nginx',
      summary: 'HTTPS reverse proxy со стримингом, IP+Basic Auth для админки и логами без секретов.',
      content: generateNginxConfig(state),
    },
    {
      path: 'scripts/check-server.sh',
      language: 'bash',
      summary: 'Read-only проверка ОС, портов, контейнеров, сетей, томов, DNS и nginx -t.',
      content: generateCheckServerScript(state),
    },
    {
      path: 'scripts/deploy.sh',
      language: 'bash',
      summary: 'Изолированный запуск без --remove-orphans с проверкой конфликтов портов и имён.',
      content: generateDeployScript(state),
    },
    {
      path: 'scripts/manage-keys.sh',
      language: 'bash',
      summary: 'Безопасное управление ключами (JSON через Python, маскировка в list, уникальная ротация).',
      content: generateManageKeysScript(state),
    },
    {
      path: 'AI_GATEWAY_INTEGRATION.md',
      language: 'markdown',
      summary: 'Инструкция по подключению новых приложений, алиасов и ротации ключей.',
      content: generateIntegrationDoc(state),
    },
    {
      path: 'API_REFERENCE.md',
      language: 'markdown',
      summary: 'Справочник эндпоинтов, кодов ошибок и фактического поведения логирования.',
      content: generateApiReferenceDoc(state),
    },
    {
      path: 'README.md',
      language: 'markdown',
      summary: 'Полное руководство по развёртыванию, бэкапу/восстановлению БД и обновлению LiteLLM.',
      content: generateReadme(state),
    },
  ];
}

export function generateProjectSnippets(state: GatewayState, project: ProjectAlias) {
  const baseUrl = `https://${state.server.domain}/v1`;
  const keyCmd = `./scripts/manage-keys.sh create ${project.keyAlias} ${project.modelAlias} ${project.maxBudgetUsd} ${project.budgetDuration} ${project.rpmLimit} ${project.tpmLimit}`;

  const curl = `curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer sk-PROJECT_VIRTUAL_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${project.modelAlias}",
    "messages": [
      {"role": "system", "content": "Ты корпоративный ассистент проекта ${project.projectName}."},
      {"role": "user", "content": "Кратко опиши статус задачи."}
    ],
    "stream": false
  }'`;

  const python = `import os
from openai import OpenAI

client = OpenAI(
    base_url="${baseUrl}",
    api_key=os.environ["AI_GATEWAY_API_KEY"],  # виртуальный ключ проекта ${project.keyAlias}
)

response = client.chat.completions.create(
    model="${project.modelAlias}",
    messages=[{"role": "user", "content": "Сформируй краткую сводку"}],
)
print(response.choices[0].message.content)`;

  const node = `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.AI_GATEWAY_API_KEY, // виртуальный ключ проекта ${project.keyAlias}
});

const response = await client.chat.completions.create({
  model: "${project.modelAlias}",
  messages: [{ role: "user", content: "Сформируй краткую сводку" }],
});
console.log(response.choices[0].message.content);`;

  return { keyCmd, curl, python, node };
}
