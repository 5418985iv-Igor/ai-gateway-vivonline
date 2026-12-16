#!/usr/bin/env bash
# Безопасный запуск/обновление ТОЛЬКО стека vivonline-ai-gateway.
# НЕ удаляет orphan-контейнеры и НЕ затрагивает сети/контейнеры/сайты других проектов.
set -euo pipefail

PROJECT_NAME="vivonline-ai-gateway"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="${APP_DIR}/docker-compose.yml"
CONFIG_FILE="${APP_DIR}/litellm_config.yaml"
ENV_FILE="${APP_DIR}/.env"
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
  echo "ВНИМАНИЕ: ограничиваю права на .env (${ENV_PERMS} -> 600)."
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
  local fallback="${2:-}"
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

HOST_PORT="$(read_env_var LITELLM_HOST_PORT "4000")"
if ! [[ "$HOST_PORT" =~ ^[0-9]+$ ]] || (( HOST_PORT < 1024 || HOST_PORT > 65535 )); then
  echo "ОШИБКА: некорректное значение LITELLM_HOST_PORT='${HOST_PORT}' (ожидается 1024..65535)."
  exit 1
fi

LOG_LEVEL="$(read_env_var LITELLM_LOG "ERROR")"
if [[ "${LOG_LEVEL^^}" == "DEBUG" ]]; then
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
  if docker ps -a --filter "name=^/${CNAME}$" --format '{{.Names}}' | grep -qx "$CNAME"; then
    OWNER="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$CNAME" 2>/dev/null || echo "")"
    if [[ "$OWNER" != "$PROJECT_NAME" ]]; then
      echo "ОШИБКА: контейнер ${CNAME} уже существует и принадлежит проекту '${OWNER:-неизвестно}'."
      exit 1
    fi
  fi
done

for NET in "vivonline_ai_gateway_internal" "vivonline_ai_gateway_egress"; do
  if docker network inspect "$NET" >/dev/null 2>&1; then
    OWNER="$(docker network inspect -f '{{ index .Labels "com.docker.compose.project" }}' "$NET" 2>/dev/null || echo "")"
    if [[ "$OWNER" != "$PROJECT_NAME" ]]; then
      echo "ОШИБКА: Docker-сеть ${NET} уже существует и принадлежит проекту '${OWNER:-неизвестно}'."
      exit 1
    fi
  fi
done

for VOL in "vivonline_ai_gateway_pgdata"; do
  if docker volume inspect "$VOL" >/dev/null 2>&1; then
    OWNER="$(docker volume inspect -f '{{ index .Labels "com.docker.compose.project" }}' "$VOL" 2>/dev/null || echo "")"
    if [[ "$OWNER" != "$PROJECT_NAME" ]]; then
      echo "ОШИБКА: Docker-том ${VOL} уже существует и принадлежит проекту '${OWNER:-неизвестно}'."
      exit 1
    fi
  fi
done

echo "3/5. Проверка занятости порта ${HOST_PORT}..."
PORT_BUSY=0
if command -v ss >/dev/null 2>&1; then
  if ss -tln 2>/dev/null | grep -Eq "[:.]${HOST_PORT}[[:space:]]"; then
    PORT_BUSY=1
  fi
elif command -v netstat >/dev/null 2>&1; then
  if netstat -tln 2>/dev/null | grep -Eq "[:.]${HOST_PORT}[[:space:]]"; then
    PORT_BUSY=1
  fi
fi

if (( PORT_BUSY == 1 )); then
  OWN_PORT="$(docker ps --filter "name=^/ai-gateway-litellm$" --filter "label=com.docker.compose.project=${PROJECT_NAME}" --format '{{.Ports}}' 2>/dev/null || true)"
  if [[ -n "$OWN_PORT" ]] && printf '%s\n' "$OWN_PORT" | grep -q ":${HOST_PORT}->"; then
    echo "ИНФО: порт ${HOST_PORT} уже используется собственным контейнером ai-gateway-litellm (выполняется обновление)."
  else
    echo "ОШИБКА: порт ${HOST_PORT} занят другим процессом или контейнером. Укажите другой LITELLM_HOST_PORT в .env."
    exit 1
  fi
fi

echo "4/5. Валидация конфигурации Docker Compose..."
"${COMPOSE_CMD[@]}" config --quiet

echo "5/5. Запуск стека ${PROJECT_NAME} (без --remove-orphans)..."
"${COMPOSE_CMD[@]}" pull
"${COMPOSE_CMD[@]}" up -d

echo "Ожидание готовности сервиса на http://127.0.0.1:${HOST_PORT}/health/liveliness ..."
for _ in $(seq 1 30); do
  if curl -fsS --max-time 4 "http://127.0.0.1:${HOST_PORT}/health/liveliness" >/dev/null 2>&1; then
    echo "OK: AI Gateway запущен и отвечает на /health/liveliness."
    "${COMPOSE_CMD[@]}" ps
    exit 0
  fi
  sleep 2
done

echo "ОШИБКА: сервис не ответил за 60 секунд. Проверьте логи:"
echo "  docker compose -p ${PROJECT_NAME} -f ${COMPOSE_FILE} logs --tail=50 litellm"
exit 1
