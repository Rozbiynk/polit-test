"""Порт модели из web/model.js: posterior, next_item, tensions, ranked.

Сервер пересчитывает оценки сам — клиентским числам не доверяем. Расхождение с JS проверяет tests/test_model.py.
log — список (item_id, value) в порядке ответов, value от −2 до 2.
"""
import functools
import json
import math
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / "web"
AX = ("econ", "auth", "cult", "glob")
A = 4.5
GRID = [-1 + i * 0.025 for i in range(81)]
PRIOR = [math.exp(-x * x / (2 * .6 * .6)) for x in GRID]
EPS = 1e-12  # ничьи решаем по порядку в банке, а не по шуму последнего бита (как в web/model.js)
SD_TARGET, MIN_PER_AXIS, MAX_PER_AXIS, SEED_PER_AXIS, MAX_TOTAL = .19, 6, 11, 2, 44

BANK = json.loads((WEB / "bank.json").read_text(encoding="utf-8"))
BANK_VERSION = BANK["version"]
ITEMS = BANK["items"]
BY_ID = {it["id"]: it for it in ITEMS}
IDEOLOGIES = json.loads((WEB / "ideologies.json").read_text(encoding="utf-8"))


def p_agree(it, th):
    return 1 / (1 + math.exp(-(A * (it["d"] * th - it["th"]))))


def js_round(x):
    """Math.round из JS: половины — вверх (у Python round — к чётному)."""
    return math.floor(x + 0.5)


def _sum(xs):
    """Наивная сумма слева направо, как reduce в JS (sum() в Python 3.12+ компенсирует ошибку и даёт другие последние биты)."""
    s = 0.0
    for x in xs:
        s += x
    return s


def posterior(log, axis):
    post = PRIOR[:]
    for item_id, v in log:
        it = BY_ID[item_id]
        if it["axis"] != axis:
            continue
        e, w = (v + 2) / 4, (.35 if v == 0 else 1)
        for g, x in enumerate(GRID):
            p = p_agree(it, x)
            post[g] *= math.pow(p, e * w) * math.pow(1 - p, (1 - e) * w)
        s = _sum(post)
        post = [x / s for x in post]
    s = _sum(post)
    post = [x / s for x in post]
    mean = _sum(p * GRID[g] for g, p in enumerate(post))
    sd = math.sqrt(_sum(p * (GRID[g] - mean) ** 2 for g, p in enumerate(post)))
    return {"post": post, "mean": mean, "sd": sd}


def state(log):
    st = {}
    for a in AX:
        st[a] = posterior(log, a)
        st[a]["n"] = sum(1 for item_id, _ in log if BY_ID[item_id]["axis"] == a)
    return st


def axis_done(s):
    return s["n"] >= MAX_PER_AXIS or (s["n"] >= MIN_PER_AXIS and s["sd"] < SD_TARGET)


def next_item(log):
    st, used = state(log), {item_id for item_id, _ in log}
    if len(log) >= MAX_TOTAL:
        return None
    last_axis = BY_ID[log[-1][0]]["axis"] if log else None
    seeding = [a for a in AX if st[a]["n"] < SEED_PER_AXIS]
    if seeding:
        axis = next((a for a in seeding if a != last_axis), seeding[0])
    else:
        open_ = [a for a in AX if not axis_done(st[a])]
        if not open_:
            return None
        scored = [(a, st[a]["sd"] * (.75 if a == last_axis and len(open_) > 1 else 1)) for a in open_]
        cmp = lambda x, y: 1 if y[1] - x[1] > EPS else -1 if x[1] - y[1] > EPS else 0
        axis = sorted(scored, key=functools.cmp_to_key(cmp))[0][0]
    cand = [it for it in ITEMS if it["axis"] == axis and it["id"] not in used]
    if not cand:
        return None
    post = st[axis]["post"]
    best, best_info = None, -1
    for it in cand:
        if st[axis]["n"] < SEED_PER_AXIS:
            info = -abs(it["th"])  # старт: умеренные утверждения
        else:
            info = 0
            for g, x in enumerate(GRID):
                p = p_agree(it, x)
                info += post[g] * p * (1 - p)
        if info > best_info + EPS:
            best_info, best = info, it
    return best


def tensions(log, st):
    out = []
    for item_id, v in log:
        if v == 0:
            continue
        it = BY_ID[item_id]
        e, p = (v + 2) / 4, p_agree(it, st[it["axis"]]["mean"])
        if abs(e - p) > .6:
            out.append({"id": item_id, "v": v, "gap": abs(e - p)})
    cmp = lambda x, y: 1 if y["gap"] - x["gap"] > EPS else -1 if x["gap"] - y["gap"] > EPS else 0
    return sorted(out, key=functools.cmp_to_key(cmp))[:6]


def ranked(st):
    me = [st[a]["mean"] for a in AX]
    out = []
    for i in IDEOLOGIES:
        d = math.sqrt(_sum((c - me[k]) ** 2 for k, c in enumerate(i["v"])))
        out.append({"n": i["n"], "m": js_round((1 - d / 4) * 100)})
    return sorted(out, key=lambda x: -x["m"])[:4]


def score(log):
    """Итог для сохранения: оценки и разброс по осям, ближайшие направления, досрочно ли закончен тест."""
    st = state(log)
    return {
        "axes": {a: {"mean": st[a]["mean"], "sd": st[a]["sd"], "n": st[a]["n"]} for a in AX},
        "top": [r["n"] for r in ranked(st)],
        "tensions": tensions(log, st),
        "early": next_item(log) is not None,
    }
