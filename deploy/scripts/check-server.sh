#!/usr/bin/env bash
# Неразрушающая предварительная проверка сервера 212.16.78.14 перед развёртыванием AI Gateway.
# Скрипт работает СТРОГО В РЕЖИМЕ ЧТЕНИЯ: ничего не устанавливает, не меняет и не перезапускает.
# Использование: ./scripts/check-server.sh [host_port]
set -uo pipefail

DOMAIN="ai-gateway.vivonline.ru"
EXPECTED_IP="212.16.78.14"
PROJECT_NAME="vivonline-ai-gateway"
GATEWAY_PORT="${1:-4000}"
EXPECTED_CONTAINERS=("ai-gateway-postgres" "ai-gateway-litellm")
EXPECTED_NETWORKS=("vivonline_ai_gateway_internal" "vivonline_ai_gateway_egress")
EXPECTED_VOLUMES=("vivonline_ai_gateway_pgdata")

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
    docker ps --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"
  else
    err "Нет доступа к Docker daemon (проверьте запуск службы и права пользователя)."
    DOCKER_OK=0
  fi
fi

echo ""
echo "=== 3. Проверка портов (80, 443, ${GATEWAY_PORT}, 5432) ==="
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
    MATCH="$(printf '%s\n' "$LISTENING" | grep -E "[:.]${PORT}([[:space:]]|$)" || true)"
    if [[ -z "$MATCH" ]]; then
      if [[ "$PORT" == "80" || "$PORT" == "443" ]]; then
        warn "Порт ${PORT} не прослушивается (для HTTPS-шлюза ожидается работающий Nginx)."
      else
        ok "Порт ${PORT} свободен."
      fi
    else
      echo "Порт ${PORT} занят:"
      printf '%s\n' "$MATCH"
      if [[ "$PORT" == "$GATEWAY_PORT" ]]; then
        OWN_PORT=""
        if (( DOCKER_OK == 1 )); then
          OWN_PORT="$(docker ps --filter "name=^/ai-gateway-litellm$" --filter "label=com.docker.compose.project=${PROJECT_NAME}" --format '{{.Ports}}' 2>/dev/null || true)"
        fi
        if [[ -n "$OWN_PORT" ]] && printf '%s\n' "$OWN_PORT" | grep -q ":${GATEWAY_PORT}->"; then
          info "Порт ${GATEWAY_PORT} занят собственным контейнером ai-gateway-litellm проекта ${PROJECT_NAME}."
        else
          err "Порт ${GATEWAY_PORT} занят другим процессом или контейнером. Выберите свободный LITELLM_HOST_PORT."
        fi
      elif [[ "$PORT" == "5432" ]]; then
        info "Порт 5432 занят на хосте, но ai-gateway-postgres НЕ публикует 5432 наружу (конфликта не будет)."
      else
        info "Порт ${PORT} занят (ожидаемо, если там работает существующий Nginx)."
      fi
    fi
  done
fi

echo ""
echo "=== 4. Проверка конфликтов имён контейнеров ==="
if (( DOCKER_OK == 1 )); then
  for CNAME in "${EXPECTED_CONTAINERS[@]}"; do
    EXISTING="$(docker ps -a --filter "name=^/${CNAME}$" --format '{{.Names}}' 2>/dev/null || true)"
    if [[ -z "$EXISTING" ]]; then
      ok "Имя контейнера ${CNAME} свободно."
    else
      OWNER="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$CNAME" 2>/dev/null || echo "")"
      if [[ "$OWNER" == "$PROJECT_NAME" ]]; then
        info "Контейнер ${CNAME} уже принадлежит проекту ${PROJECT_NAME}."
      else
        err "Конфликт имени контейнера ${CNAME}: принадлежит '${OWNER:-неизвестно}', а не '${PROJECT_NAME}'."
      fi
    fi
  done
else
  warn "Проверка контейнеров пропущена (Docker недоступен)."
fi

echo ""
echo "=== 5. Существующие Docker-сети и тома ==="
if (( DOCKER_OK == 1 )); then
  docker network ls --format "table {{.Name}}\t{{.Driver}}\t{{.Scope}}"
  for NET in "${EXPECTED_NETWORKS[@]}"; do
    if docker network inspect "$NET" >/dev/null 2>&1; then
      NET_OWNER="$(docker network inspect -f '{{ index .Labels "com.docker.compose.project" }}' "$NET" 2>/dev/null || echo "")"
      if [[ "$NET_OWNER" == "$PROJECT_NAME" ]]; then
        info "Сеть ${NET} уже принадлежит проекту ${PROJECT_NAME}."
      else
        err "Конфликт имени Docker-сети ${NET}: принадлежит '${NET_OWNER:-неизвестно}'."
      fi
    else
      ok "Имя Docker-сети ${NET} свободно."
    fi
  done

  for VOL in "${EXPECTED_VOLUMES[@]}"; do
    if docker volume inspect "$VOL" >/dev/null 2>&1; then
      VOL_OWNER="$(docker volume inspect -f '{{ index .Labels "com.docker.compose.project" }}' "$VOL" 2>/dev/null || echo "")"
      if [[ "$VOL_OWNER" == "$PROJECT_NAME" ]]; then
        info "Том ${VOL} уже принадлежит проекту ${PROJECT_NAME}."
      else
        err "Конфликт имени Docker-тома ${VOL}: принадлежит '${VOL_OWNER:-неизвестно}'."
      fi
    else
      ok "Имя Docker-тома ${VOL} свободно."
    fi
  done
else
  warn "Проверка Docker-сетей и томов пропущена (Docker недоступен)."
fi

echo ""
echo "=== 6. DNS для ${DOMAIN} ==="
RESOLVED_IPS=""
if command -v getent >/dev/null 2>&1; then
  RESOLVED_IPS="$(getent ahosts "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u || true)"
elif command -v dig >/dev/null 2>&1; then
  RESOLVED_IPS="$(dig +short A "$DOMAIN" 2>/dev/null | sort -u || true)"
fi

if [[ -z "$RESOLVED_IPS" ]]; then
  warn "DNS-запись для ${DOMAIN} пока не разрешается с этого сервера."
else
  echo "Найденные адреса для ${DOMAIN}:"
  printf '%s\n' "$RESOLVED_IPS"
  if printf '%s\n' "$RESOLVED_IPS" | grep -qx "$EXPECTED_IP"; then
    ok "DNS указывает на ожидаемый IP ${EXPECTED_IP}."
  else
    warn "DNS для ${DOMAIN} не содержит ожидаемый IP ${EXPECTED_IP}."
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

  if [[ -e "/etc/nginx/sites-available/${DOMAIN}.conf" || -e "/etc/nginx/sites-enabled/${DOMAIN}.conf" ]]; then
    warn "Конфигурация Nginx для ${DOMAIN} уже существует — проверьте перед перезаписью."
  fi

  NGINX_TEST_OUT=""
  if NGINX_TEST_OUT="$(nginx -t 2>&1)"; then
    ok "Проверка конфигурации Nginx (nginx -t) прошла успешно."
    printf '%s\n' "$NGINX_TEST_OUT"
  else
    NGINX_RC=$?
    err "Проверка конфигурации Nginx (nginx -t) завершилась с ошибкой (код ${NGINX_RC})!"
    printf '%s\n' "$NGINX_TEST_OUT"
  fi
else
  warn "Системный Nginx не найден (проверьте, не используется ли Nginx/Traefik/Caddy в Docker)."
fi

echo ""
echo "=== Итог предварительной проверки ==="
echo "Ошибок: ${ERRORS}, Предупреждений: ${WARNINGS}"
if (( ERRORS > 0 )); then
  echo "Статус: НЕ ГОТОВО К РАЗВЁРТЫВАНИЮ. Устраните ошибки выше."
  exit 1
fi
echo "Статус: блокирующих ошибок не обнаружено (проверьте предупреждения)."
