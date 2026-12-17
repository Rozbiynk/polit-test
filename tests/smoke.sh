#!/bin/bash
# Smoke-тест на сервере: отдельный экземпляр приложения в тестовом режиме на 127.0.0.1:8538 с отдельной БД,
# 25 прохождений и сверка статистики (tests/smoke.py), затем тестовая БД удаляется; рабочая БД не трогается.
# Запуск: bash /srv/polit-test/tests/smoke.sh
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PY=${PY:-$ROOT/.venv/bin/python}
PORT=8538
TMP=$(mktemp -d "${TMPDIR:-/tmp}/polit-smoke.XXXXXX")
trap 'kill $PID 2>/dev/null || true; wait $PID 2>/dev/null || true; rm -rf "$TMP"' EXIT
PASS=$(head -c 12 /dev/urandom | base64 | tr -d '/+=')
HASH=$("$PY" -c 'import hashlib,sys;print("pbkdf2_sha256$1000$00ff$"+hashlib.pbkdf2_hmac("sha256",sys.argv[1].encode(),bytes.fromhex("00ff"),1000).hex())' "$PASS")
cd "$ROOT"
env -i PATH=/usr/bin HOME="$TMP" DB_PATH="$TMP/smoke.db" COOKIE_SECURE=0 STATS_CACHE_TTL=0 \
  TURNSTILE_SECRET=1x0000000000000000000000000000000AA TURNSTILE_SITEKEY=1x00000000000000000000AA \
  ADMIN_USER=smoke ADMIN_PASS_HASH="$HASH" \
  "$PY" -m uvicorn app.main:app --host 127.0.0.1 --port $PORT --log-level warning &
PID=$!
for _ in $(seq 50); do curl -s -o /dev/null "http://127.0.0.1:$PORT/api/config" && break; sleep 0.2; done
"$PY" tests/smoke.py "http://127.0.0.1:$PORT" "smoke:$PASS"
