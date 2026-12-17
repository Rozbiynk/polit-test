"""Статистика для /stats: воронка, отвал, длина теста, результаты по осям, отдельные вопросы, экспорт CSV.

Данных немного (тысячи сессий), поэтому всё считается в Python поверх простых выборок; ответы кэшируются (STATS_CACHE_TTL, 5 мин).
"""
import csv
import io
import json
import math
import os
import statistics
import threading
import time
from datetime import datetime, timedelta

from . import db, model

AX = model.AX
CACHE_TTL = int(os.environ.get("STATS_CACHE_TTL", "300"))
_cache, _cache_lock = {}, threading.Lock()


def cached(name, f, fn):
    key = (name, tuple(sorted(f.items())))
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < CACHE_TTL:
            return hit[1]
    val = fn(f)
    with _cache_lock:
        if len(_cache) > 200:
            _cache.clear()
        _cache[key] = (now, val)
    return val


def parse_filters(q):
    """Фильтры из query: days (0 — всё время), device, country, bank."""
    f = {}
    try:
        days = int(q.get("days", "30"))
    except ValueError:
        days = 30
    f["days"] = max(0, min(days, 3650))
    for k in ("device", "country"):
        v = (q.get(k) or "").strip()
        if v and len(v) <= 16 and v.replace("-", "").isalnum():
            f[k] = v
    if (q.get("bank") or "").isdigit():
        f["bank"] = int(q["bank"])
    return f


def since(f):
    return int(time.time()) - f["days"] * 86400 if f["days"] else 0


def where(f, alias="s"):
    w, a = [f"{alias}.created_at >= ?"], [since(f)]
    if "device" in f:
        w.append(f"{alias}.device = ?"); a.append(f["device"])
    if "country" in f:
        w.append(f"{alias}.country = ?"); a.append(f["country"])
    if "bank" in f:
        w.append(f"{alias}.bank_version = ?"); a.append(f["bank"])
    return " AND ".join(w), a


def median(xs):
    return statistics.median(xs) if xs else None


def pearson(xs, ys):
    n = len(xs)
    if n < 3:
        return None
    mx, my = sum(xs) / n, sum(ys) / n
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    if sxx <= 0 or syy <= 0:
        return None
    return sxy / math.sqrt(sxx * syy)


def day(ts):
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d")


def overview(f):
    w, a = where(f)
    sess = db.query(f"SELECT id, root, created_at, started_at, finished_at, device, country FROM sessions s WHERE {w}", a)
    counts = {r["session_id"]: r["n"] for r in db.query(
        f"SELECT session_id, COUNT(*) n FROM answers WHERE session_id IN (SELECT id FROM sessions s WHERE {w}) GROUP BY session_id", a)}
    res = db.query(f"SELECT r.n_questions, r.duration_s, r.early_finish FROM results r JOIN sessions s ON s.id = r.session_id WHERE {w}", a)
    opened = db.query("SELECT COUNT(*) c FROM events WHERE type = 'open' AND ts >= ?", (since(f),))[0]["c"]

    total = len(sess)
    started = [s for s in sess if s["started_at"]]
    finished = [s for s in sess if s["finished_at"]]
    n_of = lambda s: counts.get(s["id"], 0)

    # отвал: на каком вопросе остановились начавшие и не дошедшие до результата
    dropped = {}
    for s in started:
        if not s["finished_at"]:
            k = n_of(s) + 1
            dropped[k] = dropped.get(k, 0) + 1
    reached = [sum(1 for s in started if n_of(s) >= k) for k in range(1, model.MAX_TOTAL + 1)]

    # время одного ответа: разница соседних ответов, паузы дольше 5 минут не считаем
    gaps = []
    rows = db.query(f"SELECT session_id, answered_at FROM answers WHERE session_id IN (SELECT id FROM sessions s WHERE {w}) ORDER BY session_id, ord", a)
    prev = None
    for r in rows:
        if prev and prev["session_id"] == r["session_id"]:
            g = r["answered_at"] - prev["answered_at"]
            if 0 <= g <= 300:
                gaps.append(g)
        prev = r

    by_day = {}
    for s in sess:
        d = by_day.setdefault(day(s["created_at"]), {"sessions": 0, "started": 0, "finished": 0})
        d["sessions"] += 1
        d["started"] += bool(s["started_at"])
        d["finished"] += bool(s["finished_at"])
    if by_day:
        start = datetime.strptime(min(by_day), "%Y-%m-%d")
        if f["days"]:
            start = min(start, datetime.now() - timedelta(days=f["days"] - 1))
        cur, end, days = start, datetime.now(), []
        while cur.date() <= end.date():
            k = cur.strftime("%Y-%m-%d")
            days.append({"day": k, **by_day.get(k, {"sessions": 0, "started": 0, "finished": 0})})
            cur += timedelta(days=1)
    else:
        days = []

    lengths = {}
    for r in res:
        lengths[r["n_questions"]] = lengths.get(r["n_questions"], 0) + 1

    def tally(key):
        out = {}
        for s in sess:
            k = s[key] or "—"
            out[k] = out.get(k, 0) + 1
        return sorted(({"k": k, "n": n} for k, n in out.items()), key=lambda x: -x["n"])

    return {
        "total": total, "started": len(started), "finished": len(finished),
        "conversion": len(finished) / len(started) if started else None,
        "median_duration_s": median([r["duration_s"] for r in res if r["duration_s"] is not None]),
        "median_answer_s": median(gaps),
        "early_share": (sum(r["early_finish"] for r in res) / len(res)) if res else None,
        "funnel": [
            {"step": "Открыли страницу", "n": opened, "note": "все посещения, без фильтров устройства и страны"},
            {"step": "Прошли проверку", "n": sum(1 for s in sess if s["root"] == s["id"])},
            {"step": "Начали тест", "n": len(started)},
            {"step": "10 ответов", "n": sum(1 for s in started if n_of(s) >= 10)},
            {"step": "20 ответов", "n": sum(1 for s in started if n_of(s) >= 20)},
            {"step": "Получили результат", "n": len(finished)},
        ],
        "dropout": [{"q": k, "n": dropped[k]} for k in sorted(dropped)],
        "reached": reached,
        "lengths": [{"n": k, "count": lengths[k]} for k in sorted(lengths)],
        "days": days,
        "devices": tally("device"),
        "countries": tally("country"),
    }


def _results(f):
    w, a = where(f)
    return db.query(f"""SELECT r.*, s.created_at, s.device, s.country, s.bank_version FROM results r
                        JOIN sessions s ON s.id = r.session_id WHERE {w} ORDER BY s.created_at""", a)


def results(f):
    rows = _results(f)
    n = len(rows)
    axes = {}
    for ax in AX:
        vals = [r[ax] for r in rows]
        bins = [0] * 20
        for v in vals:
            bins[min(19, max(0, int((v * 100 + 100) // 10)))] += 1
        axes[ax] = {"bins": bins, "median": median(vals), "mean": (sum(vals) / n) if n else None,
                    "sd": statistics.pstdev(vals) if n > 1 else None}
    top1 = {}
    for r in rows:
        top1[r["top1"]] = top1.get(r["top1"], 0) + 1
    corr = [[(1.0 if i == j else pearson([r[x] for r in rows], [r[y] for r in rows])) if n >= 3 else None
             for j, y in enumerate(AX)] for i, x in enumerate(AX)]
    pts = rows[-3000:]  # для компаса хватает последних 3000 точек
    return {
        "n": n,
        "points": [[round(r[ax], 3) for ax in AX] for r in pts],
        "axes": axes,
        "top1": sorted(({"n": k, "count": c} for k, c in top1.items()), key=lambda x: -x["count"]),
        "ideologies": [i["n"] for i in model.IDEOLOGIES],
        "corr": corr,
    }


def _answers(f):
    w, a = where(f)
    return db.query(f"""SELECT a.session_id, a.item_id, a.value, a.ord FROM answers a JOIN sessions s ON s.id = a.session_id
                        WHERE {w} ORDER BY a.session_id, a.ord""", a)


def items(f):
    rows = _answers(f)
    res = {r["session_id"]: r for r in _results(f)}
    tens = {sid: set(json.loads(r["tensions"] or "[]")) for sid, r in res.items()}
    per = {it["id"]: {"dist": [0] * 5, "x": [], "y": [], "fin": 0, "tens": 0} for it in model.ITEMS}
    for r in rows:
        p = per.get(r["item_id"])
        if p is None:
            continue
        p["dist"][2 - r["value"]] += 1  # 0 — «полностью согласен», 4 — «полностью не согласен»
        fr = res.get(r["session_id"])
        # ответ, засчитанный в итог (ord < n_questions) завершённой сессии
        if fr is not None and r["ord"] < fr["n_questions"]:
            it = model.BY_ID[r["item_id"]]
            p["x"].append(r["value"] * it["d"])
            p["y"].append(fr[it["axis"]])
            p["fin"] += 1
            p["tens"] += r["item_id"] in tens[r["session_id"]]
    out = []
    for it in model.ITEMS:
        p = per[it["id"]]
        shown = sum(p["dist"])
        mean = (sum((2 - k) * c for k, c in enumerate(p["dist"])) / shown) if shown else None
        out.append({
            "id": it["id"], "axis": it["axis"], "t": it["t"], "d": it["d"], "th": it["th"],
            "shown": shown, "dist": p["dist"], "mean": mean,
            "neutral": (p["dist"][2] / shown) if shown else None,
            "corr": pearson(p["x"], p["y"]),
            "tension": (p["tens"] / p["fin"]) if p["fin"] else None,
        })
    return {"items": out, "bank_version": model.BANK_VERSION}


def item(f, item_id):
    it = model.BY_ID[item_id]
    res = {r["session_id"]: r for r in _results(f)}
    groups = {"left": [0] * 5, "center": [0] * 5, "right": [0] * 5}
    for r in _answers(f):
        if r["item_id"] != item_id or r["session_id"] not in res:
            continue
        fr = res[r["session_id"]]
        if r["ord"] >= fr["n_questions"]:
            continue
        v = fr[it["axis"]]
        g = "left" if v < -.15 else "right" if v > .15 else "center"
        groups[g][2 - r["value"]] += 1
    return {"id": item_id, "axis": it["axis"], "t": it["t"], "d": it["d"], "th": it["th"], "groups": groups}


def export_csv(f, kind):
    buf = io.StringIO()
    wr = csv.writer(buf)
    if kind == "answers":
        wr.writerow(["session", "ord", "item_id", "axis", "value"])
        for r in _answers(f):
            wr.writerow([r["session_id"][:12], r["ord"], r["item_id"], model.BY_ID.get(r["item_id"], {}).get("axis", ""), r["value"]])
    else:
        wr.writerow(["session", "date", "device", "country", "bank_version", *AX, *(a + "_sd" for a in AX),
                     "top1", "top2", "top3", "n_questions", "duration_s", "early_finish"])
        for r in _results(f):
            wr.writerow([r["session_id"][:12], day(r["created_at"]), r["device"], r["country"], r["bank_version"],
                         *(round(r[a], 4) for a in AX), *(round(r[a + "_sd"], 4) for a in AX),
                         r["top1"], r["top2"], r["top3"], r["n_questions"], r["duration_s"], r["early_finish"]])
    return buf.getvalue()


def filters_meta():
    return {
        "devices": [r["device"] for r in db.query("SELECT DISTINCT device FROM sessions WHERE device IS NOT NULL ORDER BY 1")],
        "countries": [r["country"] for r in db.query(
            "SELECT country, COUNT(*) c FROM sessions WHERE country IS NOT NULL GROUP BY country ORDER BY c DESC LIMIT 50")],
        "banks": [r["bank_version"] for r in db.query("SELECT DISTINCT bank_version FROM sessions ORDER BY 1")],
    }
