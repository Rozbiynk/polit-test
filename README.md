# polit-test — адаптивный тест политических взглядов

Веб-приложение с адаптивным подбором вопросов (информативность по Фишеру + 4 оси взглядов: экономика, власть, культура, мир), подбором ближайших идеологий и закрытой панелью статистики `/stats`.

Бэкенд — FastAPI + SQLite, фронтенд — чистый HTML/CSS/JS без сборки и с self-hosted шрифтами.

## Возможности

- Адаптивный выбор следующего вопроса в зависимости от текущих оценок и неопределённости по осям (обычно 30–44 вопроса).
- Сохранение анонимных сессий (в БД хранится SHA-256 от cookie, без IP и User-Agent).
- История результатов в браузере и возврат назад к предыдущему вопросу.
- Защита старта теста от ботов через [rozb-captcha](https://github.com/Rozbiynk/rozb-captcha) или Cloudflare Turnstile.
- Закрытая панель статистики `/stats` с фильтрами и экспортом CSV (поддерживает HTTP Basic Auth или Cloudflare Access JWT).

## Локальный запуск

```bash
python3 -m venv .venv
.venv/bin/pip install -r app/requirements.txt
COOKIE_SECURE=0 .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8530
```

Для отладки без отдельного веб-сервера файлы фронтенда `web/` можно раздать через Caddy (пример в `deploy/Caddyfile.snippet`, блок `http://:8531`) или локальный статический сервер с проксированием `/api/*` и `/stats*` на `:8530`.

## Переменные окружения

- `TURNSTILE_VERIFY_URL` — URL проверки капчи (по умолчанию `http://127.0.0.1:8535/siteverify` для локальной `rozb-captcha`, либо `https://challenges.cloudflare.com/turnstile/v0/siteverify`).
- `TURNSTILE_SITEKEY`, `TURNSTILE_SECRET`, `TURNSTILE_HOSTNAME` — ключи капчи (если `TURNSTILE_SECRET` пуст и не используется локальная проверка, капча работает в тестовом режиме при соответствующей настройке).
- `COOKIE_SECURE` — `1` (по умолчанию, HTTPS) или `0` (для локального HTTP).
- Защита `/stats`:
  - **Cloudflare Access**: задайте `ACCESS_AUD`, `ACCESS_TEAM_DOMAIN` (например `your-team.cloudflareaccess.com`) и опционально `ADMIN_EMAIL`.
  - **HTTP Basic**: задайте `ADMIN_USER` (по умолчанию `admin`) и `ADMIN_PASS_HASH` (`pbkdf2_sha256$<iter>$<salt_hex>$<hash_hex>`, пример генерации есть в `deploy/install.sh`).

## Деплой (systemd + Caddy)

Готовые юниты systemd и сниппет Caddy лежат в каталоге `deploy/`:
- `deploy/polit-test.service` — API-сервер uvicorn (`127.0.0.1:8530`);
- `deploy/polit-test-maint@.service`, `polit-test-backup.timer`, `polit-test-cleanup.timer` — ежедневный бэкап SQLite и еженедельная очистка брошенных сессий;
- `deploy/Caddyfile.snippet` — раздача статики `web/`, заголовки CSP и проксирование `/api/*`, `/stats*`, `/_captcha/*`.

## Тесты

```bash
.venv/bin/pip install pytest httpx
.venv/bin/python -m pytest -v
```

## Лицензия

MIT
