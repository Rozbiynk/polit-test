"""API: доступ без сессии, проверка капчи, ответы с «Назад», завершение, лимиты, статистика за паролем."""
import base64
import hashlib
import os
import tempfile

import pytest

_tmp = tempfile.mkdtemp()
os.environ.update(DB_PATH=os.path.join(_tmp, "t.db"), COOKIE_SECURE="0", STATS_CACHE_TTL="0",
                  TURNSTILE_SECRET="1x0000000000000000000000000000000AA", TURNSTILE_SITEKEY="1x00000000000000000000AA",
                  ADMIN_USER="admin", ADMIN_PASS_HASH="pbkdf2_sha256$1000$00ff$" +
                  hashlib.pbkdf2_hmac("sha256", b"pw", bytes.fromhex("00ff"), 1000).hex())

from fastapi.testclient import TestClient  # noqa: E402

from app import main, model  # noqa: E402

AUTH = {"Authorization": "Basic " + base64.b64encode(b"admin:pw").decode()}


@pytest.fixture(autouse=True)
def fake_siteverify(monkeypatch):
    monkeypatch.setattr(main, "siteverify", lambda token, ip: token == "good")


def client():
    return TestClient(main.app, headers={"User-Agent": "Mozilla/5.0 (Linux; Android 14) Mobile", "CF-IPCountry": "RU"})


def start(c):
    r = c.post("/api/session", json={"token": "good", "ref": "https://t.me/x"})
    assert r.status_code == 200 and r.json()["ok"]
    return r


def run(c, answers, stop=None):
    log = []
    while (it := model.next_item(log)) and (stop is None or len(log) < stop):
        r = c.post("/api/answer", json={"item_id": it["id"], "value": answers(it), "ord": len(log)})
        assert r.status_code == 200, r.text
        log.append((it["id"], answers(it)))
    return log


def test_no_session_is_403():
    c = client()
    assert c.post("/api/answer", json={"item_id": model.ITEMS[0]["id"], "value": 1, "ord": 0}).status_code == 403
    assert c.post("/api/event", json={"type": "start"}).status_code == 403
    assert c.post("/api/finish", json={"n": 1}).status_code == 403
    assert c.get("/api/me").json() == {"ok": False}


def test_bad_captcha_is_403():
    c = client()
    assert c.post("/api/session", json={"token": "fake"}).status_code == 403
    assert c.post("/api/session", json={}).status_code == 403
    assert "sid" not in c.cookies


def test_session_body_limit_fits_token():
    # Токен Turnstile до 4096 байт + обёртка JSON не должны упираться в лимит тела: 403 (капча), а не 400
    c = client()
    r = c.post("/api/session", json={"token": "x" * 4000})
    assert r.status_code == 403
    assert r.json()["error"] == "captcha"


def test_full_run_and_server_scoring():
    c = client()
    start(c)
    assert c.post("/api/event", json={"type": "start"}).json()["ok"]
    log = run(c, lambda it: 2 if it["d"] > 0 else -1)
    r = c.post("/api/finish", json={"n": len(log), "econ": 1}).json()  # лишние поля клиента игнорируются
    want = model.score(log)
    assert r["top"] == want["top"] and not r["early"]
    for a in model.AX:
        assert abs(r["axes"][a]["mean"] - want["axes"][a]["mean"]) < 1e-12
    assert c.post("/api/finish", json={"n": len(log)}).status_code == 409  # одно завершение
    assert c.post("/api/answer", json={"item_id": log[0][0], "value": 0, "ord": 0}).status_code == 409
    me = c.get("/api/me").json()
    assert me["finished"] and me["answers"] == len(log)


def test_validation_back_and_limits():
    c = client()
    start(c)
    it0, it1 = model.ITEMS[0]["id"], model.ITEMS[1]["id"]
    bad = [{"item_id": "nope", "value": 1, "ord": 0}, {"item_id": it0, "value": 3, "ord": 0},
           {"item_id": it0, "value": True, "ord": 0}, {"item_id": it0, "value": 1, "ord": 60}]
    for b in bad:
        assert c.post("/api/answer", json=b).status_code == 400, b
    assert c.post("/api/answer", json={"item_id": it0, "value": 1, "ord": 1}).status_code == 409  # пропуск
    assert c.post("/api/answer", json={"item_id": it0, "value": 1, "ord": 0}).status_code == 200
    assert c.post("/api/answer", json={"item_id": it0, "value": 1, "ord": 1}).status_code == 400  # повтор вопроса
    assert c.post("/api/answer", json={"item_id": it1, "value": 1, "ord": 1}).status_code == 200
    # «Назад» и другой ответ на вопрос 0 стирают всё после него
    assert c.post("/api/answer", json={"item_id": it1, "value": -2, "ord": 0}).status_code == 200
    assert c.get("/api/me").json()["answers"] == 1
    assert c.post("/api/finish", json={"n": 2}).status_code == 409
    r = c.post("/api/finish", json={"n": 1}).json()
    assert r["ok"] and r["early"]


def test_restart_without_new_captcha_is_capped():
    c = client()
    first = start(c).json()["pid"]
    pids = {first}
    for _ in range(main.MAX_SESSIONS_PER_ROOT - 1):
        r = c.post("/api/session", json={})
        assert r.status_code == 200
        pids.add(r.json()["pid"])
    assert len(pids) == main.MAX_SESSIONS_PER_ROOT
    assert c.post("/api/session", json={}).status_code == 403


def test_answer_limit_per_session():
    c = client()
    start(c)
    it = model.ITEMS[0]["id"]
    codes = {c.post("/api/answer", json={"item_id": it, "value": 0, "ord": 0}).status_code for _ in range(main.MAX_ANSWER_WRITES + 5)}
    assert codes == {200, 429}


def test_stats_need_auth_and_count():
    c = client()
    for path in ("/stats/", "/api/stats/overview", "/api/stats/export/results.csv"):
        assert c.get(path).status_code == 401
    assert c.get("/api/stats/overview", headers={"Authorization": "Basic " + base64.b64encode(b"admin:x").decode()}).status_code == 401
    ov = c.get("/api/stats/overview?days=0", headers=AUTH).json()
    assert ov["finished"] >= 2 and ov["funnel"][-1]["n"] == ov["finished"]
    items = c.get("/api/stats/items?days=0", headers=AUTH).json()["items"]
    assert len(items) == len(model.ITEMS) and sum(i["shown"] for i in items) > 0
    res = c.get("/api/stats/results?days=0&device=mobile", headers=AUTH).json()
    assert res["n"] == ov["finished"] and len(res["corr"]) == 4
    one = c.get(f"/api/stats/item/{model.ITEMS[0]['id']}?days=0", headers=AUTH).json()
    assert set(one["groups"]) == {"left", "center", "right"}
    csv = c.get("/api/stats/export/answers.csv?days=0", headers=AUTH)
    assert csv.status_code == 200 and csv.text.splitlines()[0].endswith("session,ord,item_id,axis,value")
    assert "Basic" not in csv.text
    assert c.get("/stats/", headers=AUTH).status_code == 200


def test_access_mode_requires_jwt(monkeypatch):
    monkeypatch.setattr(main, "ACCESS_AUD", "aud")
    monkeypatch.setattr(main, "ACCESS_TEAM", "example.cloudflareaccess.com")
    c = client()
    assert c.get("/api/stats/overview", headers=AUTH).status_code == 403  # пароль не заменяет Access
    assert c.get("/api/stats/overview", headers={"Cf-Access-Jwt-Assertion": "x.y.z"}).status_code == 403
