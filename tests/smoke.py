"""25 прохождений через настоящий HTTP к тестовому экземпляру (запускает tests/smoke.sh) и сверка статистики.

Капча проверяется настоящим siteverify Cloudflare с тестовым секретом 1x0…AA (пропускает любой токен).
"""
import base64
import csv
import io
import json
import random
import sys
import urllib.error
import urllib.request

sys.path.insert(0, __file__.rsplit("/tests/", 1)[0])
from app import model  # noqa: E402

BASE, AUTH = sys.argv[1], "Basic " + base64.b64encode(sys.argv[2].encode()).decode()
RUNS = 25


def call(path, body=None, cookie=None, auth=False):
    req = urllib.request.Request(BASE + path, data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0 (iPhone) Mobile",
                                          "CF-IPCountry": "RU", **({"Cookie": cookie} if cookie else {}),
                                          **({"Authorization": AUTH} if auth else {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw, code, hdr = r.read(), r.status, r.headers
    except urllib.error.HTTPError as e:
        raw, code, hdr = e.read(), e.code, e.headers
    sc = hdr.get("Set-Cookie", "")
    return code, raw, (sc.split(";")[0] if sc.startswith("sid=") else None)


def check(cond, msg):
    if not cond:
        print("FAIL:", msg)
        sys.exit(1)
    print("ok  ", msg)


rnd = random.Random(7)
check(call("/api/answer", {"item_id": model.ITEMS[0]["id"], "value": 1, "ord": 0})[0] == 403, "ответ без cookie → 403")
total_answers, early_runs, finished = 0, 0, []
for k in range(RUNS):
    call("/api/hit", {})
    code, raw, cookie = call("/api/session", {"token": "XXXX.DUMMY.TOKEN.XXXX", "ref": "https://vk.com/feed"})
    assert code == 200 and cookie, (code, raw)
    call("/api/event", {"type": "view_intro"}, cookie)
    call("/api/event", {"type": "start"}, cookie)
    theta = {a: rnd.uniform(-1, 1) for a in model.AX}
    stop = 20 if k % 5 == 0 else None  # каждый пятый — «Показать результат сейчас» после 20 ответов
    log = []
    while (stop is None or len(log) < stop) and (it := model.next_item(log)):
        v = max(-2, min(2, round((model.p_agree(it, theta[it["axis"]]) - .5) * 4 + rnd.gauss(0, .6))))
        code, raw, _ = call("/api/answer", {"item_id": it["id"], "value": v, "ord": len(log)}, cookie)
        assert code == 200, (code, raw)
        log.append((it["id"], v))
    code, raw, _ = call("/api/finish", {"n": len(log)}, cookie)
    res = json.loads(raw)
    want = model.score(log)
    assert code == 200 and res["top"] == want["top"] and res["early"] == want["early"], raw
    total_answers += len(log)
    early_runs += want["early"]
    finished.append(want)
check(True, f"{RUNS} прохождений, ответов всего {total_answers}, досрочных {early_runs}")

code, raw, _ = call("/api/stats/overview?days=0")
check(code == 401, "статистика без пароля → 401")
ov = json.loads(call("/api/stats/overview?days=0", auth=True)[1])
check(ov["total"] == RUNS and ov["started"] == RUNS and ov["finished"] == RUNS, "обзор: 25 сессий, 25 начали, 25 завершили")
check([f["n"] for f in ov["funnel"]] == [RUNS, RUNS, RUNS, RUNS, RUNS, RUNS], "воронка: 25 на каждом шаге")
check(abs(ov["early_share"] - early_runs / RUNS) < 1e-9, "доля досрочных совпадает")
check(sum(l["count"] for l in ov["lengths"]) == RUNS, "распределение длины теста — 25 результатов")
check(ov["devices"] == [{"k": "mobile", "n": RUNS}] and ov["countries"] == [{"k": "RU", "n": RUNS}], "устройства и страны")
res = json.loads(call("/api/stats/results?days=0", auth=True)[1])
check(res["n"] == RUNS and all(sum(res["axes"][a]["bins"]) == RUNS for a in model.AX), "гистограммы по осям — 25 результатов")
mean_econ = sum(f["axes"]["econ"]["mean"] for f in finished) / RUNS
check(abs(res["axes"]["econ"]["mean"] - mean_econ) < 1e-9, "средняя по экономике совпадает с пересчётом")
top1 = {}
for f in finished:
    top1[f["top"][0]] = top1.get(f["top"][0], 0) + 1
check({t["n"]: t["count"] for t in res["top1"]} == top1, "ближайшие направления на первом месте совпадают")
items = json.loads(call("/api/stats/items?days=0", auth=True)[1])["items"]
check(sum(i["shown"] for i in items) == total_answers, "сумма показов вопросов = числу ответов")
rows = list(csv.reader(io.StringIO(call("/api/stats/export/results.csv?days=0", auth=True)[1].decode("utf-8-sig"))))
check(len(rows) == RUNS + 1 and len(rows[1][0]) == 12, "CSV результатов: 25 строк, анонимные ID")
print("SMOKE OK")
