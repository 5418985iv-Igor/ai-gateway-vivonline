#!/usr/bin/env bash
# Управление виртуальными API-ключами проектов (создание, список, ротация, отзыв).
# Использует LITELLM_MASTER_KEY только локально на сервере через 127.0.0.1.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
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

GATEWAY_URL="http://127.0.0.1:${LITELLM_HOST_PORT:-4000}"

usage() {
  cat <<EOF
Использование:
  $0 create <alias> <models_csv> <max_budget_usd> <duration> <rpm_limit> <tpm_limit>
     Пример: $0 create ai-secretary secretary-model 50 30d 60 100000

  $0 list
     Показать список выпущенных ключей и потребление

  $0 rotate <key_alias> <models_csv> <max_budget_usd> <duration> <rpm_limit> <tpm_limit>
     Выпустить новый ключ с тем же проектом (старый нужно отозвать командой revoke после переключения приложения)

  $0 revoke <key_token_or_hash>
     Немедленно заблокировать и удалить виртуальный ключ
EOF
}

CMD="${1:-}"
case "$CMD" in
  create)
    ALIAS="${2:?Укажите alias проекта}"
    MODELS_CSV="${3:?Укажите список моделей через запятую}"
    BUDGET="${4:-50}"
    DURATION="${5:-30d}"
    RPM="${6:-60}"
    TPM="${7:-100000}"
    MODELS_JSON="$(python3 -c "import json,sys; print(json.dumps([m.strip() for m in sys.argv[1].split(',') if m.strip()]))" "$MODELS_CSV")"

    curl -fsS -X POST "${GATEWAY_URL}/key/generate" \
      -H "Authorization: Bearer ${LITELLM_MASTER_KEY}" \
      -H "Content-Type: application/json" \
      -d "{
        \"key_alias\": \"${ALIAS}\",
        \"models\": ${MODELS_JSON},
        \"max_budget\": ${BUDGET},
        \"budget_duration\": \"${DURATION}\",
        \"rpm_limit\": ${RPM},
        \"tpm_limit\": ${TPM},
        \"metadata\": {\"project\": \"${ALIAS}\"}
      }" | python3 -m json.tool
    ;;

  list)
    curl -fsS "${GATEWAY_URL}/key/list?return_full_object=true" \
      -H "Authorization: Bearer ${LITELLM_MASTER_KEY}" | python3 -m json.tool
    ;;

  rotate)
    ALIAS="${2:?Укажите alias проекта}"
    MODELS_CSV="${3:?Укажите модели}"
    BUDGET="${4:-50}"
    DURATION="${5:-30d}"
    RPM="${6:-60}"
    TPM="${7:-100000}"
    NEW_ALIAS="${ALIAS}-$(date +%Y%m%d%H%M)"
    MODELS_JSON="$(python3 -c "import json,sys; print(json.dumps([m.strip() for m in sys.argv[1].split(',') if m.strip()]))" "$MODELS_CSV")"

    echo "Создаётся новый ключ с alias=${NEW_ALIAS}. После обновления .env клиента отзовите старый ключ!"
    curl -fsS -X POST "${GATEWAY_URL}/key/generate" \
      -H "Authorization: Bearer ${LITELLM_MASTER_KEY}" \
      -H "Content-Type: application/json" \
      -d "{
        \"key_alias\": \"${NEW_ALIAS}\",
        \"models\": ${MODELS_JSON},
        \"max_budget\": ${BUDGET},
        \"budget_duration\": \"${DURATION}\",
        \"rpm_limit\": ${RPM},
        \"tpm_limit\": ${TPM},
        \"metadata\": {\"project\": \"${ALIAS}\", \"rotated_at\": \"$(date -Iseconds)\"}
      }" | python3 -m json.tool
    ;;

  revoke)
    KEY_ID="${2:?Укажите ключ или его хэш для отзыва}"
    curl -fsS -X POST "${GATEWAY_URL}/key/delete" \
      -H "Authorization: Bearer ${LITELLM_MASTER_KEY}" \
      -H "Content-Type: application/json" \
      -d "{\"keys\": [\"${KEY_ID}\"]}" | python3 -m json.tool
    ;;

  *)
    usage
    exit 1
    ;;
esac
