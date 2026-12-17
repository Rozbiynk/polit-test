"""API адаптивного теста политических взглядов.

Статика (web/) отдаётся Caddy; сюда приходят /api/* и /stats*. Анонимность: не храним IP, User-Agent и
сторонние cookie — только тип устройства, страну из CF-IPCountry и домен реферера. В БД id сессии — sha256
от cookie, поэтому утечка базы не даёт чужих cookie.
"""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response

from . import db, model, stats

ROOT = Path(__file__).resolve().parent.parent
ENV = os.environ
TS_SECRET = ENV.get("TURNSTILE_SECRET", "")
TS_SITEKEY = ENV.get("TURNSTILE_SITEKEY", "")
TS_HOSTNAME = ENV.get("TURNSTILE_HOSTNAME", "")  # пусто — не сверять (тестовый ключ отвечает example.com)
# По умолчанию ожидается локальный сервис капчи с API /siteverify как у Cloudflare Turnstile (например rozb-captcha)
TS_VERIFY_URL = ENV.get("TURNSTILE_VERIFY_URL", "http://127.0.0.1:8535/siteverify")
BEACON = ENV.get("CF_BEACON_TOKEN", "")
COOKIE_SECURE = ENV.get("COOKIE_SECURE", "1") == "1"
ACCESS_AUD = ENV.get("ACCESS_AUD", "")
ACCESS_TEAM = ENV.get("ACCESS_TEAM_DOMAIN", "")  # например your-team.cloudflareaccess.com
ADMIN_EMAIL = ENV.get("ADMIN_EMAIL", "").lower()
ADMIN_USER = ENV.get("ADMIN_USER", "admin")
ADMIN_PASS_HASH = ENV.get("ADMIN_PASS_HASH", "")  # pbkdf2_sha256$итерации$соль$хэш

SESSION_TTL = 86400
MAX_ANSWERS = 60          # не больше 60 ответов на сессию
MAX_ANSWER_WRITES = 240   # с учётом «Назад» и повторных отправок
MAX_EVENTS = 300
MAX_SESSIONS_PER_ROOT = 30  # «Пройти заново» без новой капчи — не больше 30 раз от одной проверки
EVENT_TYPES = {"view_intro", "start", "back", "finish_early", "restart", "resume"}

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.router.on_startup.append(db.conn)  # БД и схема создаются при старте службы


# ---------- общее ----------

class Bucket:
    """Глобальный ограничитель частоты (без IP): rate событий в секунду, запас burst."""

    def __init__(self, rate, burst):
        self.rate, self.burst, self.tokens, self.t, self.lock = rate, burst, burst, time.monotonic(), threading.Lock()

    def take(self):
        with self.lock:
            now = time.monotonic()
            self.tokens = min(self.burst, self.tokens + (now - self.t) * self.rate)
            self.t = now
            if self.tokens < 1:
                return False
            self.tokens -= 1
            return True


HITS = Bucket(10, 200)
NEW_SESSIONS = Bucket(2, 60)


def err(code, msg):
    return JSONResponse({"ok": False, "error": msg}, status_code=code)


def now():
    return int(time.time())


async def body(request, limit=4096):
    raw = await request.body()
    if len(raw) > limit:
        return None
    try:
        data = json.loads(raw or b"{}")
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def sid_hash(raw):
    return hashlib.sha256(raw.encode()).hexdigest()


def current(request):
    """Строка сессии по cookie sid или None (нет, чужая, старше суток)."""
    raw = request.cookies.get("sid", "")
    if not raw or len(raw) > 64:
        return None
    rows = db.query("SELECT * FROM sessions WHERE id = ?", (sid_hash(raw),))
    if not rows or rows[0]["created_at"] < now() - SESSION_TTL:
        return None
    return rows[0]


def device_of(ua):
    ua = ua or ""
    if re.search(r"iPad|Tablet|PlayBook|Silk|Kindle", ua) or (re.search(r"Android", ua) and not re.search(r"Mobi", ua)):
        return "tablet"
    if re.search(r"Mobi|iPhone|iPod|Android|Opera Mini|IEMobile", ua):
        return "mobile"
    return "desktop"


def ref_host(ref, request):
    try:
        h = (urllib.parse.urlsplit(ref).hostname or "").lower()
    except ValueError:
        return None
    if not h or h == (request.headers.get("host") or "").split(":")[0].lower():
        return None
    return h[:100] if re.fullmatch(r"[a-z0-9.-]+", h) else None


def siteverify(token, ip):
    data = urllib.parse.urlencode({"secret": TS_SECRET, "response": token, **({"remoteip": ip} if ip else {})}).encode()
    req = urllib.request.Request(TS_VERIFY_URL, data=data)
    with urllib.request.urlopen(req, timeout=10) as r:
        res = json.load(r)
    if not res.get("success"):
        return False
    return not TS_HOSTNAME or res.get("hostname") == TS_HOSTNAME


def new_session(request, root=None, ref=None):
    raw = secrets.token_urlsafe(24)
    sid = sid_hash(raw)
    country = (request.headers.get("cf-ipcountry") or "").upper()
    with db.tx() as c:
        c.execute("INSERT INTO sessions (id, created_at, bank_version, device, country, referrer_host, root) VALUES (?,?,?,?,?,?,?)",
                  (sid, now(), model.BANK_VERSION, device_of(request.headers.get("user-agent")),
                   country if re.fullmatch(r"[A-Z0-9]{2}", country) else None, ref, root or sid))
        if not root:
            c.execute("INSERT INTO events (session_id, type, ts) VALUES (?, 'captcha_ok', ?)", (sid, now()))
    resp = JSONResponse({"ok": True, "pid": sid[:12]})
    resp.set_cookie("sid", raw, max_age=SESSION_TTL, httponly=True, secure=COOKIE_SECURE, samesite="lax", path="/")
    return resp


def session_info(s):
    n = db.query("SELECT COUNT(*) c FROM answers WHERE session_id = ?", (s["id"],))[0]["c"]
    return {"ok": True, "pid": s["id"][:12], "answers": n, "finished": bool(s["finished_at"])}


# ---------- тест ----------

@app.get("/api/config")
def config():
    return {"sitekey": TS_SITEKEY, "beacon": BEACON, "bank_version": model.BANK_VERSION}


@app.post("/api/hit")
def hit():
    """«Открыли страницу» — до проверки, без cookie и без каких-либо данных о посетителе."""
    if HITS.take():
        with db.tx() as c:
            c.execute("INSERT INTO events (session_id, type, ts) VALUES (NULL, 'open', ?)", (now(),))
    return {"ok": True}


@app.get("/api/me")
def me(request: Request):
    s = current(request)
    return session_info(s) if s else {"ok": False}


@app.post("/api/session")
async def session(request: Request):
    # Токен Turnstile может достигать 4096 байт — телу нужен запас сверх общего лимита
    data = await body(request, limit=8192)
    if data is None:
        return err(400, "bad request")
    token = data.get("token")
    ref = ref_host(str(data.get("ref") or ""), request)
    if token:
        if not isinstance(token, str) or len(token) > 4096 or not TS_SECRET:
            return err(403, "captcha")
        try:
            ok = siteverify(token, request.headers.get("cf-connecting-ip"))
        except Exception:
            return err(502, "siteverify")
        if not ok:
            return err(403, "captcha")
        if not NEW_SESSIONS.take():
            return err(429, "busy")
        return new_session(request, ref=ref)
    # «Пройти заново»: новая сессия от уже пройденной проверки
    s = current(request)
    if not s:
        return err(403, "captcha")
    if db.query("SELECT COUNT(*) c FROM sessions WHERE root = ?", (s["root"],))[0]["c"] >= MAX_SESSIONS_PER_ROOT:
        return err(403, "captcha")
    return new_session(request, root=s["root"], ref=s["referrer_host"])


@app.post("/api/event")
async def event(request: Request):
    s = current(request)
    if not s:
        return err(403, "no session")
    data = await body(request)
    if data is None or data.get("type") not in EVENT_TYPES:
        return err(400, "bad event")
    meta = data.get("meta")
    meta = json.dumps({"ord": meta["ord"]}) if isinstance(meta, dict) and isinstance(meta.get("ord"), int) else None
    with db.tx() as c:
        if c.execute("SELECT COUNT(*) FROM events WHERE session_id = ?", (s["id"],)).fetchone()[0] >= MAX_EVENTS:
            return err(429, "too many events")
        c.execute("INSERT INTO events (session_id, type, ts, meta) VALUES (?,?,?,?)", (s["id"], data["type"], now(), meta))
        if data["type"] == "start" and not s["started_at"]:
            c.execute("UPDATE sessions SET started_at = ? WHERE id = ? AND started_at IS NULL", (now(), s["id"]))
    return {"ok": True}


@app.post("/api/answer")
async def answer(request: Request):
    s = current(request)
    if not s:
        return err(403, "no session")
    if s["finished_at"]:
        return err(409, "finished")
    data = await body(request)
    if data is None:
        return err(400, "bad request")
    item_id, value, ord_ = data.get("item_id"), data.get("value"), data.get("ord")
    if item_id not in model.BY_ID or type(value) is not int or not -2 <= value <= 2 \
            or type(ord_) is not int or not 0 <= ord_ < MAX_ANSWERS:
        return err(400, "bad answer")
    with db.tx() as c:
        if s["answer_writes"] >= MAX_ANSWER_WRITES:
            return err(429, "too many answers")
        prev = c.execute("SELECT item_id FROM answers WHERE session_id = ? AND ord < ?", (s["id"], ord_)).fetchall()
        if len(prev) != ord_:
            return err(409, "gap")  # клиент дошлёт пропущенные ответы по порядку
        if item_id in {r[0] for r in prev}:
            return err(400, "duplicate item")
        # ответ на вопрос k заменяет его и всё, что было после (вернулись «Назад» и ответили иначе)
        c.execute("DELETE FROM answers WHERE session_id = ? AND ord >= ?", (s["id"], ord_))
        c.execute("INSERT INTO answers (session_id, item_id, value, ord, answered_at) VALUES (?,?,?,?,?)",
                  (s["id"], item_id, value, ord_, now()))
        c.execute("UPDATE sessions SET answer_writes = answer_writes + 1, started_at = COALESCE(started_at, ?) WHERE id = ?",
                  (now(), s["id"]))
    return {"ok": True}


@app.post("/api/finish")
async def finish(request: Request):
    s = current(request)
    if not s:
        return err(403, "no session")
    if s["finished_at"]:
        return err(409, "finished")
    data = await body(request)
    n = data.get("n") if data else None
    if type(n) is not int or not 1 <= n <= MAX_ANSWERS:
        return err(400, "bad request")
    rows = db.query("SELECT item_id, value, ord FROM answers WHERE session_id = ? AND ord < ? ORDER BY ord", (s["id"], n))
    if len(rows) != n:
        return err(409, "gap")
    log = [(r["item_id"], r["value"]) for r in rows]
    sc = model.score(log)  # оценки считаем сами, клиентским не доверяем
    ax, top = sc["axes"], sc["top"] + [None] * 3
    t = now()
    with db.tx() as c:
        if c.execute("SELECT finished_at FROM sessions WHERE id = ?", (s["id"],)).fetchone()[0]:
            return err(409, "finished")
        c.execute("DELETE FROM answers WHERE session_id = ? AND ord >= ?", (s["id"], n))
        c.execute("""INSERT INTO results (session_id, econ, auth, cult, glob, econ_sd, auth_sd, cult_sd, glob_sd,
                     top1, top2, top3, n_questions, duration_s, early_finish, tensions) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                  (s["id"], *(ax[a]["mean"] for a in model.AX), *(ax[a]["sd"] for a in model.AX), *top[:3], n,
                   t - (s["started_at"] or t), int(sc["early"]), json.dumps([x["id"] for x in sc["tensions"]])))
        c.execute("UPDATE sessions SET finished_at = ? WHERE id = ?", (t, s["id"]))
    return {"ok": True, "axes": ax, "top": sc["top"], "early": sc["early"]}


# ---------- статистика (только админ) ----------

_jwk = None


def access_ok(request):
    """Cloudflare Access: подпись JWT из Cf-Access-Jwt-Assertion, AUD приложения и почта владельца."""
    global _jwk
    token = request.headers.get("cf-access-jwt-assertion", "")
    if not token:
        return False
    import jwt  # PyJWT[crypto]
    if _jwk is None:
        _jwk = jwt.PyJWKClient(f"https://{ACCESS_TEAM}/cdn-cgi/access/certs", cache_keys=True, lifespan=3600)
    try:
        key = _jwk.get_signing_key_from_jwt(token).key
        claims = jwt.decode(token, key, algorithms=["RS256"], audience=ACCESS_AUD, issuer=f"https://{ACCESS_TEAM}", options={"require": ["exp", "aud", "iss"]})
    except Exception:
        return False
    return not ADMIN_EMAIL or str(claims.get("email", "")).lower() == ADMIN_EMAIL


_basic_ok = {}  # sha256(заголовка) → время: pbkdf2 на слабом процессоре дорог, не считаем его на каждый запрос
BAD_LOGINS = Bucket(1, 10)  # неверных попыток — не больше ~1 в секунду на всех


def basic_ok(request):
    h = request.headers.get("authorization", "")
    if not h.startswith("Basic ") or not ADMIN_PASS_HASH:
        return False
    key = hashlib.sha256(h.encode()).hexdigest()
    if time.time() - _basic_ok.get(key, 0) < 3600:
        return True
    if not BAD_LOGINS.take():
        return False
    try:
        user, _, pw = base64.b64decode(h[6:]).decode().partition(":")
        algo, iters, salt, digest = ADMIN_PASS_HASH.split("$")
    except ValueError:
        return False
    calc = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), int(iters)).hex()
    if not (hmac.compare_digest(user, ADMIN_USER) & hmac.compare_digest(calc, digest)):
        return False
    BAD_LOGINS.tokens += 1  # верный вход не расходует лимит неверных
    _basic_ok[key] = time.time()
    return True


@app.middleware("http")
async def guard_stats(request: Request, call_next):
    p = request.url.path
    if p == "/stats" or p.startswith("/stats/") or p.startswith("/api/stats"):
        if ACCESS_AUD and ACCESS_TEAM:
            if not access_ok(request):
                return PlainTextResponse("Forbidden", status_code=403)
        elif not basic_ok(request):
            return PlainTextResponse("Нужен вход", status_code=401, headers={"WWW-Authenticate": 'Basic realm="stats", charset="UTF-8"'})
    resp = await call_next(request)
    if p.startswith("/api/"):
        resp.headers.setdefault("Cache-Control", "no-store")
    return resp


def stats_json(name, request, fn):
    f = stats.parse_filters(request.query_params)
    resp = JSONResponse(stats.cached(name, f, fn))
    resp.headers["Cache-Control"] = "private, max-age=300"
    return resp


@app.get("/stats")
def stats_root():
    return RedirectResponse("/stats/", status_code=308)


@app.get("/stats/")
def stats_page():
    return FileResponse(ROOT / "stats" / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/stats/stats.js")
def stats_js():
    return FileResponse(ROOT / "stats" / "stats.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


@app.get("/api/stats/filters")
def stats_filters():
    return stats.filters_meta()


@app.get("/api/stats/overview")
def stats_overview(request: Request):
    return stats_json("overview", request, stats.overview)


@app.get("/api/stats/results")
def stats_results(request: Request):
    return stats_json("results", request, stats.results)


@app.get("/api/stats/items")
def stats_items(request: Request):
    return stats_json("items", request, stats.items)


@app.get("/api/stats/item/{item_id}")
def stats_item(item_id: str, request: Request):
    if item_id not in model.BY_ID:
        return err(404, "no such item")
    return stats_json("item:" + item_id, request, lambda f: stats.item(f, item_id))


@app.get("/api/stats/export/{kind}.csv")
def stats_export(kind: str, request: Request):
    if kind not in ("results", "answers"):
        return err(404, "no such export")
    f = stats.parse_filters(request.query_params)
    return Response("﻿" + stats.export_csv(f, kind), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="polit-{kind}.csv"', "Cache-Control": "no-store"})


# Статика без Caddy — только для локальной проверки (SERVE_STATIC=1); на сервере её отдаёт Caddy
if ENV.get("SERVE_STATIC") == "1":
    from fastapi.staticfiles import StaticFiles
    app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="web")
