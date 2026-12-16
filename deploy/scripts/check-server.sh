#!/usr/bin/env bash
# Неразрушающая проверка сервера 212.16.78.14 перед развёртыванием AI Gateway.
# Скрипт ничего не изменяет и не перезапускает существующие контейнеры.
set -euo pipefail

echo "=== 1. Система и ресурсы ==="
cat /etc/os-release | grep -E '^(NAME|VERSION|ID)=' || true
uname -sr
free -h
df -h /

echo ""
echo "=== 2. Docker и Docker Compose ==="
docker --version
docker compose version
echo "Текущие работающие контейнеры (НЕ затрагиваются):"
docker ps --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"

echo ""
echo "=== 3. Занятые порты (проверка 80, 443, 4000, 5432) ==="
ss -tlnp | grep -E ':(80|443|4000|5432)\s' || echo "Указанные порты не прослушиваются."

echo ""
echo "=== 4. Существующие сети Docker ==="
docker network ls

echo ""
echo "=== 5. Nginx ==="
if command -v nginx >/dev/null 2>&1; then
  nginx -v
  ls -la /etc/nginx/sites-enabled/ 2>/dev/null || ls -la /etc/nginx/conf.d/ 2>/dev/null || true
  nginx -t 2>&1 || true
else
  echo "Системный Nginx не найден (проверьте, не запущен ли Nginx/Traefik/Caddy в Docker)."
fi

echo ""
echo "=== 6. DNS для ai-gateway.vivonline.ru ==="
getent hosts ai-gateway.vivonline.ru || echo "DNS-запись пока не разрешается с этого сервера."
