#!/usr/bin/env bash
# Управление виртуальными API-ключами проектов (создание, список, ротация, отзыв).
# - Использует Python для безопасной сборки JSON (без ручной подстановки shell-переменных).
# - Передаёт Authorization-заголовок через stdin (curl --config -), не раскрывая мастер-ключ в ps.
# - НЕ выводит полные API-ключи при просмотре списка.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="${APP_DIR}/.env"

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

LITELLM_HOST_PORT="$(read_env_var LITELLM_HOST_PORT "4000")"
LITELLM_MASTER_KEY="$(read_env_var LITELLM_MASTER_KEY "")"

if [[ -z "$LITELLM_MASTER_KEY" || "$LITELLM_MASTER_KEY" == *CHANGE_ME_* ]]; then
  echo "ОШИБКА: LITELLM_MASTER_KEY не задан или содержит шаблон CHANGE_ME_." >&2
  exit 1
fi

if ! [[ "$LITELLM_HOST_PORT" =~ ^[0-9]+$ ]] || (( LITELLM_HOST_PORT < 1024 || LITELLM_HOST_PORT > 65535 )); then
  echo "ОШИБКА: некорректный LITELLM_HOST_PORT='${LITELLM_HOST_PORT}'." >&2
  exit 1
fi

GATEWAY_URL="http://127.0.0.1:${LITELLM_HOST_PORT}"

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
  local esc_key="${LITELLM_MASTER_KEY//\\/\\\\}"
  esc_key="${esc_key//\"/\\\"}"
  printf 'header = "Authorization: Bearer %s"\n' "$esc_key" \
    | curl -fsS --max-time 20 --config - "${GATEWAY_URL}${path}"
}

api_post_json() {
  local path="$1"
  local payload="$2"
  local esc_key="${LITELLM_MASTER_KEY//\\/\\\\}"
  esc_key="${esc_key//\"/\\\"}"
  printf 'header = "Authorization: Bearer %s"\nheader = "Content-Type: application/json"\n' "$esc_key" \
    | curl -fsS --max-time 20 --config - -X POST --data-binary "$payload" "${GATEWAY_URL}${path}"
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

CMD="${1:-}"
case "$CMD" in
  create)
    ALIAS="${2:?Укажите alias проекта}"
    MODELS_CSV="${3:?Укажите список моделей через запятую}"
    BUDGET="${4:-50}"
    DURATION="${5:-30d}"
    RPM="${6:-60}"
    TPM="${7:-100000}"

    PAYLOAD="$(build_generate_payload "$ALIAS" "$MODELS_CSV" "$BUDGET" "$DURATION" "$RPM" "$TPM" "$ALIAS" "0")"
    RESPONSE="$(api_post_json "/key/generate" "$PAYLOAD")"
    print_created_key "$RESPONSE"
    ;;

  list)
    PAGE=1
    ALL_ITEMS="[]"
    while true; do
      RESP="$(api_get "/key/list?return_full_object=true&page=${PAGE}&size=100")"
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
      HAS_MORE="$(printf '%s\n' "$PARSED" | head -n1)"
      ALL_ITEMS="$(printf '%s\n' "$PARSED" | tail -n +2)"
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
    ALIAS="${2:?Укажите alias проекта}"
    MODELS_CSV="${3:?Укажите список моделей через запятую}"
    BUDGET="${4:-50}"
    DURATION="${5:-30d}"
    RPM="${6:-60}"
    TPM="${7:-100000}"

    SUFFIX="$(python3 -c 'import datetime, secrets; print(datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + secrets.token_hex(2))')"
    NEW_ALIAS="${ALIAS}-${SUFFIX}"

    PAYLOAD="$(build_generate_payload "$NEW_ALIAS" "$MODELS_CSV" "$BUDGET" "$DURATION" "$RPM" "$TPM" "$ALIAS" "1")"
    echo "Создаётся новый ключ с уникальным alias=${NEW_ALIAS}. После обновления .env клиента отзовите старый ключ командой revoke." >&2
    RESPONSE="$(api_post_json "/key/generate" "$PAYLOAD")"
    print_created_key "$RESPONSE"
    ;;

  revoke)
    TARGET="${2:?Укажите token_hash (из list) или key_alias для отзыва}"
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
