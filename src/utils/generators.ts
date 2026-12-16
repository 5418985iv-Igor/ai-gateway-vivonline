import { GatewayState, GeneratedFile, ProjectAlias } from '../types/gateway';

function sanitizeId(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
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
    # Внимание: порты НЕ публикуются наружу (ни на 0.0.0.0, ни на 127.0.0.1).
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \${POSTGRES_USER:-litellm} -d \${POSTGRES_DB:-litellm}"]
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
      LITELLM_MASTER_KEY: \${LITELLM_MASTER_KEY:?Задайте LITELLM_MASTER_KEY в .env}
      LITELLM_SALT_KEY: \${LITELLM_SALT_KEY:?Задайте LITELLM_SALT_KEY в .env}
      STORE_MODEL_IN_DB: "True"
      UI_USERNAME: \${UI_USERNAME:-admin}
      UI_PASSWORD: \${UI_PASSWORD:?Задайте UI_PASSWORD в .env}
      # API-ключи провайдеров (передаются из .env)
${providerEnvLines}
      LITELLM_LOG: \${LITELLM_LOG:-${server.logLevel}}
      SEPARATE_HEALTH_APP: "1"
      SEPARATE_HEALTH_PORT: "4001"
      TZ: ${server.timezone}
    volumes:
      - ./litellm_config.yaml:/app/config.yaml:ro
    networks:
      - ai_gateway_internal
      - ai_gateway_egress
    healthcheck:
      test:
        - "CMD"
        - "python3"
        - "-c"
        - "import urllib.request, sys; r = urllib.request.urlopen('http://127.0.0.1:4001/health/liveliness', timeout=4); sys.exit(0 if r.status == 200 else 1)"
      interval: 20s
      timeout: 5s
      retries: 3
      start_period: 40s
    deploy:
      resources:
        limits:
          cpus: "2.0"
          memory: 2G
    logging:
      driver: "json-file"
      options:
        max-size: "20m"
        max-file: "5"
    security_opt:
      - no-new-privileges:true

networks:
  ai_gateway_internal:
    name: ${netPrefix}_internal
    driver: bridge
    internal: true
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
      description: "${project.projectName.replace(/"/g, '\\"')} — ${project.description.replace(/"/g, '\\"')}"`);

    if (project.fallbackAlias && activeDirectAliases.has(project.fallbackAlias)) {
      fallbackLines.push(`    - ${project.modelAlias}: ["${project.fallbackAlias}"]`);
    }
  }

  const directLines: string[] = [];
  for (const provider of providers) {
    if (provider.hidden) {
      directLines.push(`  # Провайдер «${provider.name}» временно отключён (территориальные ограничения) — конфиг сохранён ниже`);
      for (const model of provider.models) {
        directLines.push(`  # - model_name: ${model.alias}`);
        directLines.push(`  #   litellm_params:`);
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

      directLines.push(`  - model_name: ${model.alias}
    litellm_params:
      model: ${resolvedModel}${apiBaseLine}
      api_key: os.environ/${provider.envVar}`);
    }
  }

  const fallbacksBlock =
    fallbackLines.length > 0
      ? `  fallbacks:\n${fallbackLines.join('\n')}`
      : '  fallbacks: []';

  return `# Конфигурация LiteLLM Proxy для ${server.domain}
# ВАЖНО: не храните реальные ключи в этом файле — только ссылки os.environ/...

model_list:
  # =========================================================================
  # Проектные алиасы моделей (приложения обращаются только по этим именам)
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
  # Приватность: не сохранять тексты промптов и ответов в таблицах учёта БД
  store_prompts_in_spend_logs: ${server.storePromptsInDb ? 'true' : 'false'}
  ui_access_mode: admin_only
  disable_error_logs: false
  redact_user_api_key_info: true
  database_connection_pool_limit: 10
  database_connection_timeout: 60

litellm_settings:
  drop_params: true
  # Приватность: исключаем конфиденциальные тела запросов/ответов из stdout-логов
  set_verbose: false
  turn_off_message_logging: ${server.turnOffMessageLogging ? 'true' : 'false'}
  json_logs: true
  request_timeout: 120
  redact_user_api_key_info: true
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
# Файл .env ЗАПРЕЩЕНО коммитить в Git! Выполните: chmod 600 .env

# === Сеть и сервис (изолировано от остальных контейнеров на ${server.serverIp}) ===
LITELLM_HOST_PORT=${server.hostPort}
LITELLM_WORKERS=${server.workers}
LITELLM_LOG=${server.logLevel}

# === PostgreSQL (доступен только внутри Docker-сети) ===
POSTGRES_DB=litellm
POSTGRES_USER=litellm
# Генерация: openssl rand -hex 24
POSTGRES_PASSWORD=CHANGE_ME_STRONG_DB_PASSWORD

# === LiteLLM безопасность ===
# Мастер-ключ: ТОЛЬКО для администрирования и выпуска виртуальных ключей!
# Генерация: echo "sk-$(openssl rand -hex 24)"
LITELLM_MASTER_KEY=sk-CHANGE_ME_MASTER_KEY

# Соль для шифрования ключей в PostgreSQL. НЕ МЕНЯТЬ после первого запуска!
# Генерация: echo "sk-$(openssl rand -hex 24)"
LITELLM_SALT_KEY=sk-CHANGE_ME_SALT_KEY

UI_USERNAME=admin
UI_PASSWORD=CHANGE_ME_STRONG_UI_PASSWORD

# === Ключи AI-провайдеров ===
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
# Уникальные имена зон не конфликтуют с другими сайтами на сервере ${server.serverIp}.

limit_req_zone $binary_remote_addr zone=ai_gw_api_limit:10m rate=${server.nginxRateLimitRps}r/s;
limit_req_zone $binary_remote_addr zone=ai_gw_admin_limit:5m rate=5r/s;
limit_conn_zone $binary_remote_addr zone=ai_gw_conn_limit:10m;

# Безопасный формат логов: БЕЗ заголовка Authorization и БЕЗ тел запросов/ответов
log_format ai_gw_safe '$remote_addr - [$time_local] "$request_method $uri $server_protocol" '
                      'status=$status bytes=$body_bytes_sent rt=$request_time '
                      'urt=$upstream_response_time req_id=$request_id';

upstream vivonline_litellm_backend {
    server 127.0.0.1:${server.hostPort};
    keepalive 32;
}

server {
    listen 80;
    listen [::]:80;
    server_name ${server.domain};

    server_tokens off;

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
        allow all;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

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

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "DENY" always;
    add_header Referrer-Policy "no-referrer" always;

    access_log /var/log/nginx/ai-gateway.access.log ai_gw_safe;
    error_log  /var/log/nginx/ai-gateway.error.log warn;

    client_max_body_size ${server.maxBodySizeMb}m;

    location = /health/liveliness {
        proxy_pass http://vivonline_litellm_backend/health/liveliness;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        access_log off;
    }

    # Единый OpenAI-совместимый API
    location /v1/ {
${clientAllowBlock}        limit_req zone=ai_gw_api_limit burst=${server.nginxBurst} nodelay;
        limit_conn ai_gw_conn_limit 30;
        limit_req_status 429;

        proxy_pass http://vivonline_litellm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Request-ID $request_id;
        proxy_set_header Connection "";

        # Поддержка потоковой передачи (SSE / stream: true)
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding on;

        proxy_connect_timeout 15s;
        proxy_send_timeout 120s;
        proxy_read_timeout 300s;
    }

    # Защищённая административная панель и служебные эндпоинты
    location ~ ^/(ui|key|team|user|model|global|spend|customer|health|metrics|openapi\\.json|docs|redoc) {
${adminAllowBlock}
        deny all;
${basicAuthBlock}
        limit_req zone=ai_gw_admin_limit burst=10 nodelay;

        proxy_pass http://vivonline_litellm_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_read_timeout 120s;
    }

    location / {
        return 404;
    }
}
`;
}

export function generateCheckServerScript(state: GatewayState): string {
  const { server } = state;
  return `#!/usr/bin/env bash
# Неразрушающий аудит сервера ${server.serverIp} перед запуском AI Gateway.
set -euo pipefail

echo "=== 1. Система и ресурсы ==="
cat /etc/os-release | grep -E '^(NAME|VERSION|ID)=' || true
uname -sr
free -h
df -h /

echo ""
echo "=== 2. Docker и запущенные контейнеры (НЕ затрагиваются) ==="
docker --version
docker compose version
docker ps --format "table {{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}"

echo ""
echo "=== 3. Порты (проверка 80, 443, ${server.hostPort}, 5432) ==="
ss -tlnp | grep -E ':(80|443|${server.hostPort}|5432)\\s' || echo "Указанные порты свободны."

echo ""
echo "=== 4. Docker сети ==="
docker network ls

echo ""
echo "=== 5. Nginx ==="
if command -v nginx >/dev/null 2>&1; then
  nginx -v
  ls -la /etc/nginx/sites-enabled/ 2>/dev/null || ls -la /etc/nginx/conf.d/ 2>/dev/null || true
  nginx -t 2>&1 || true
else
  echo "Системный Nginx не найден (проверьте наличие Nginx/Traefik/Caddy в Docker)."
fi

echo ""
echo "=== 6. DNS для ${server.domain} ==="
getent hosts ${server.domain} || echo "DNS-запись пока не разрешается."
`;
}

export function generateDeployScript(state: GatewayState): string {
  const { server } = state;
  return `#!/usr/bin/env bash
# Безопасный запуск/обновление только стека ${server.composeProject}.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
cd "$APP_DIR"

if [[ ! -f ".env" ]]; then
  echo "ОШИБКА: файл .env не найден. Выполните: cp .env.example .env && chmod 600 .env"
  exit 1
fi

if grep -q "CHANGE_ME_" .env; then
  echo "ОШИБКА: в .env остались шаблонные значения CHANGE_ME_*. Замените их на надёжные секреты."
  exit 1
fi

ENV_PERMS="$(stat -c '%a' .env 2>/dev/null || stat -f '%Lp' .env)"
if [[ "$ENV_PERMS" != "600" && "$ENV_PERMS" != "400" ]]; then
  chmod 600 .env
fi

HOST_PORT="$(grep -E '^LITELLM_HOST_PORT=' .env | cut -d= -f2- || echo '${server.hostPort}')"
HOST_PORT="\${HOST_PORT:-${server.hostPort}}"

docker compose config --quiet
docker compose pull --quiet
docker compose up -d --remove-orphans

echo "Ожидание ответа http://127.0.0.1:\${HOST_PORT}/health/liveliness ..."
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:\${HOST_PORT}/health/liveliness" >/dev/null 2>&1; then
    echo "OK: AI Gateway запущен."
    docker compose ps
    exit 0
  fi
  sleep 2
done

echo "ОШИБКА: сервис не ответил. Проверьте: docker compose logs --tail=50 litellm"
exit 1
`;
}

export function generateManageKeysScript(state: GatewayState): string {
  const { server } = state;
  return `#!/usr/bin/env bash
# Управление виртуальными API-ключами проектов (создание, список, ротация, отзыв).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="$APP_DIR/.env"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ОШИБКА: не найден $ENV_FILE"
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

GATEWAY_URL="http://127.0.0.1:\${LITELLM_HOST_PORT:-${server.hostPort}}"

usage() {
  cat <<EOF
Использование:
  $0 create <alias> <models_csv> <max_budget_usd> <duration> <rpm_limit> <tpm_limit>
  $0 list
  $0 rotate <alias> <models_csv> <max_budget_usd> <duration> <rpm_limit> <tpm_limit>
  $0 revoke <key_token_or_hash>
EOF
}

CMD="\${1:-}"
case "$CMD" in
  create)
    ALIAS="\${2:?Укажите alias проекта}"
    MODELS_CSV="\${3:?Укажите модели через запятую}"
    BUDGET="\${4:-50}"
    DURATION="\${5:-30d}"
    RPM="\${6:-60}"
    TPM="\${7:-100000}"
    MODELS_JSON="$(python3 -c "import json,sys; print(json.dumps([m.strip() for m in sys.argv[1].split(',') if m.strip()]))" "$MODELS_CSV")"

    curl -fsS -X POST "\${GATEWAY_URL}/key/generate" \\
      -H "Authorization: Bearer \${LITELLM_MASTER_KEY}" \\
      -H "Content-Type: application/json" \\
      -d "{
        \\"key_alias\\": \\"\${ALIAS}\\",
        \\"models\\": \${MODELS_JSON},
        \\"max_budget\\": \${BUDGET},
        \\"budget_duration\\": \\"\${DURATION}\\",
        \\"rpm_limit\\": \${RPM},
        \\"tpm_limit\\": \${TPM},
        \\"metadata\\": {\\"project\\": \\"\${ALIAS}\\"}
      }" | python3 -m json.tool
    ;;
  list)
    curl -fsS "\${GATEWAY_URL}/key/list?return_full_object=true" \\
      -H "Authorization: Bearer \${LITELLM_MASTER_KEY}" | python3 -m json.tool
    ;;
  rotate)
    ALIAS="\${2:?Укажите alias проекта}"
    MODELS_CSV="\${3:?Укажите модели через запятую}"
    BUDGET="\${4:-50}"
    DURATION="\${5:-30d}"
    RPM="\${6:-60}"
    TPM="\${7:-100000}"
    NEW_ALIAS="\${ALIAS}-$(date +%Y%m%d%H%M)"
    MODELS_JSON="$(python3 -c "import json,sys; print(json.dumps([m.strip() for m in sys.argv[1].split(',') if m.strip()]))" "$MODELS_CSV")"

    echo "Создаётся новый ключ alias=\${NEW_ALIAS}. После переключения приложения выполните revoke для старого ключа."
    curl -fsS -X POST "\${GATEWAY_URL}/key/generate" \\
      -H "Authorization: Bearer \${LITELLM_MASTER_KEY}" \\
      -H "Content-Type: application/json" \\
      -d "{
        \\"key_alias\\": \\"\${NEW_ALIAS}\\",
        \\"models\\": \${MODELS_JSON},
        \\"max_budget\\": \${BUDGET},
        \\"budget_duration\\": \\"\${DURATION}\\",
        \\"rpm_limit\\": \${RPM},
        \\"tpm_limit\\": \${TPM},
        \\"metadata\\": {\\"project\\": \\"\${ALIAS}\\", \\"rotated_at\\": \\"$(date -Iseconds)\\"}
      }" | python3 -m json.tool
    ;;
  revoke)
    KEY_ID="\${2:?Укажите ключ или его хэш}"
    curl -fsS -X POST "\${GATEWAY_URL}/key/delete" \\
      -H "Authorization: Bearer \${LITELLM_MASTER_KEY}" \\
      -H "Content-Type: application/json" \\
      -d "{\\"keys\\": [\\"\${KEY_ID}\\"]}" | python3 -m json.tool
    ;;
  *)
    usage
    exit 1
    ;;
esac
`;
}

export function generateReadme(state: GatewayState): string {
  const { server, projects } = state;
  const firstProject = projects[0];
  const createExample = firstProject
    ? `./scripts/manage-keys.sh create ${firstProject.keyAlias} ${firstProject.modelAlias} ${firstProject.maxBudgetUsd} ${firstProject.budgetDuration} ${firstProject.rpmLimit} ${firstProject.tpmLimit}`
    : `./scripts/manage-keys.sh create ai-secretary secretary-model 50 30d 60 100000`;

  return `# AI Gateway — ${server.domain}

Инфраструктура корпоративного AI Gateway на базе LiteLLM Proxy, PostgreSQL, Docker Compose и Nginx HTTPS для VDS \`${server.serverIp}\`.

## Быстрый запуск на VDS

1. Загрузите файлы в \`${server.deployPath}\` и выполните аудит:
   \`\`\`bash
   chmod +x scripts/*.sh
   ./scripts/check-server.sh
   \`\`\`
2. Создайте \`.env\`:
   \`\`\`bash
   cp .env.example .env && chmod 600 .env
   openssl rand -hex 24
   echo "sk-$(openssl rand -hex 24)"
   \`\`\`
3. Запустите изолированный стек:
   \`\`\`bash
   ./scripts/deploy.sh
   \`\`\`
4. Настройте HTTPS и существующий Nginx:
   \`\`\`bash
   sudo mkdir -p /var/www/certbot
   sudo htpasswd -c /etc/nginx/.htpasswd_ai_gateway admin
   sudo certbot certonly --webroot -w /var/www/certbot -d ${server.domain}
   sudo cp nginx/${server.domain}.conf /etc/nginx/sites-available/${server.domain}.conf
   sudo ln -s /etc/nginx/sites-available/${server.domain}.conf /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   \`\`\`
5. Выпустите первый виртуальный ключ:
   \`\`\`bash
   ${createExample}
   \`\`\`

## Резервное копирование БД

\`\`\`bash
mkdir -p backups
docker exec ai-gateway-postgres pg_dump -U litellm litellm | gzip > "backups/litellm-$(date +%Y%m%d).sql.gz"
\`\`\`
`;
}

export function generateAllFiles(state: GatewayState): GeneratedFile[] {
  const { server } = state;
  return [
    {
      path: 'docker-compose.yml',
      language: 'yaml',
      summary: 'Изолированный стек PostgreSQL + LiteLLM с внутренней сетью и healthcheck.',
      content: generateDockerCompose(state),
    },
    {
      path: 'litellm_config.yaml',
      language: 'yaml',
      summary: 'Алиасы моделей проектов, активные провайдеры, fallback-цепочки и приватные логи.',
      content: generateLitellmConfig(state),
    },
    {
      path: '.env.example',
      language: 'env',
      summary: 'Шаблон переменных окружения без реальных секретов.',
      content: generateEnvExample(state),
    },
    {
      path: '.gitignore',
      language: 'text',
      summary: 'Защита от случайного попадания .env, сертификатов и дампов БД в Git.',
      content: generateGitignore(),
    },
    {
      path: `nginx/${server.domain}.conf`,
      language: 'nginx',
      summary: 'Конфигурация HTTPS reverse proxy для существующего Nginx со стримингом и защитой /ui.',
      content: generateNginxConfig(state),
    },
    {
      path: 'scripts/check-server.sh',
      language: 'bash',
      summary: 'Неразрушающая проверка ОС, портов, Docker-контейнеров, сетей и Nginx.',
      content: generateCheckServerScript(state),
    },
    {
      path: 'scripts/deploy.sh',
      language: 'bash',
      summary: 'Валидация .env, запуск только стека AI Gateway и проверка /health/liveliness.',
      content: generateDeployScript(state),
    },
    {
      path: 'scripts/manage-keys.sh',
      language: 'bash',
      summary: 'Создание, просмотр, ротация и отзыв виртуальных API-ключей проектов.',
      content: generateManageKeysScript(state),
    },
    {
      path: 'README.md',
      language: 'markdown',
      summary: 'Пошаговая инструкция по развёртыванию и сопровождению.',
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
