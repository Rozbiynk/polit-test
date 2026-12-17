#!/bin/bash
# Выполняется на сервере (из deploy.sh). Идемпотентно: повторный запуск только обновляет код и перезапускает службу.
set -euo pipefail
SRC=$HOME/polit-test-src
DST=/srv/polit-test

SITE_DOMAIN=${SITE_DOMAIN:-test.example.com}
ADMIN_OWNER=${ADMIN_OWNER:-$(id -un)}

id polittest >/dev/null 2>&1 || sudo useradd -r -d "$DST" -s /usr/bin/nologin -c "polit-test" polittest
sudo mkdir -p "$DST"
sudo rsync -a --delete --exclude .env --exclude data --exclude backups --exclude .venv --exclude ADMIN_CREDENTIALS \
  --exclude __pycache__ "$SRC/" "$DST/"
# код — root:root; .env, data/, backups/, .venv и ADMIN_CREDENTIALS не трогаем (у них свои владельцы)
sudo find "$DST" -mindepth 1 -maxdepth 1 ! -name .env ! -name data ! -name backups ! -name .venv ! -name ADMIN_CREDENTIALS \
  -exec chown -R root:root {} +
sudo chown root:root "$DST" && sudo chmod 755 "$DST"
sudo install -d -o polittest -g polittest -m 700 "$DST/data" "$DST/backups"

# venv: зависимости приложения + pytest/httpx для tests/
if [ ! -x "$DST/.venv/bin/python" ]; then sudo python3 -m venv "$DST/.venv"; fi
sudo "$DST/.venv/bin/pip" install -q --disable-pip-version-check -r "$DST/app/requirements.txt" pytest httpx

# .env при первой установке: пароль для /stats (запасной вход, пока нет Cloudflare Access) — в ADMIN_CREDENTIALS
if ! sudo test -f "$DST/.env"; then
  PASS=$(head -c 18 /dev/urandom | base64 | tr -d '/+=')
  HASH=$(python3 -c 'import hashlib,os,sys;s=os.urandom(16);print("pbkdf2_sha256$600000$"+s.hex()+"$"+hashlib.pbkdf2_hmac("sha256",sys.argv[1].encode(),s,600000).hex())' "$PASS")
  sudo install -o polittest -g polittest -m 600 /dev/null "$DST/.env"
  printf '%s\n' "# $SITE_DOMAIN — секреты; значения не копировать в чат и логи" \
    "TURNSTILE_SITEKEY=" "TURNSTILE_SECRET=" "TURNSTILE_HOSTNAME=" "CF_BEACON_TOKEN=" \
    "ACCESS_AUD=" "ACCESS_TEAM_DOMAIN=" "ADMIN_EMAIL=" \
    "ADMIN_USER=admin" "ADMIN_PASS_HASH=$HASH" | sudo tee "$DST/.env" >/dev/null
  sudo install -o "$ADMIN_OWNER" -g "$ADMIN_OWNER" -m 600 /dev/null "$DST/ADMIN_CREDENTIALS"
  printf 'https://%s/stats/  логин: admin  пароль: %s\n' "$SITE_DOMAIN" "$PASS" | sudo tee "$DST/ADMIN_CREDENTIALS" >/dev/null
fi

for u in polit-test.service polit-test-maint@.service polit-test-backup.timer polit-test-cleanup.timer; do
  sudo install -m 644 "$DST/deploy/$u" /etc/systemd/system/$u
done
sudo systemctl daemon-reload
sudo systemctl enable -q --now polit-test-backup.timer polit-test-cleanup.timer
sudo systemctl enable -q polit-test.service
sudo systemctl restart polit-test.service
for _ in $(seq 30); do curl -sf -o /dev/null http://127.0.0.1:8530/api/config && break; sleep 0.3; done
systemctl is-active polit-test.service
