#!/usr/bin/env bash
# Безопасный запуск/обновление только стека vivonline-ai-gateway.
# Существующие Docker-контейнеры на сервере не затрагиваются.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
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

# Проверка прав на .env
ENV_PERMS="$(stat -c '%a' .env 2>/dev/null || stat -f '%Lp' .env)"
if [[ "$ENV_PERMS" != "600" && "$ENV_PERMS" != "400" ]]; then
  echo "ВНИМАНИЕ: права на .env ($ENV_PERMS). Рекомендуется: chmod 600 .env"
  chmod 600 .env
fi

HOST_PORT="$(grep -E '^LITELLM_HOST_PORT=' .env | cut -d= -f2- || echo '4000')"
HOST_PORT="${HOST_PORT:-4000}"

echo "Проверка конфигурации Docker Compose..."
docker compose config --quiet

echo "Запуск PostgreSQL и LiteLLM Proxy..."
docker compose pull --quiet
docker compose up -d --remove-orphans

echo "Ожидание готовности сервиса на 127.0.0.1:${HOST_PORT}..."
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${HOST_PORT}/health/liveliness" >/dev/null 2>&1; then
    echo "OK: AI Gateway запущен и отвечает на /health/liveliness."
    docker compose ps
    exit 0
  fi
  sleep 2
done

echo "ОШИБКА: сервис не ответил за 60 секунд. Проверьте логи: docker compose logs --tail=50 litellm"
exit 1
