"""Сверка app/model.py с web/model.js через node на 50 случайных наборах ответов (расхождение < 0.001)."""
import json
import random
import subprocess
from pathlib import Path

from app import model

HERE = Path(__file__).resolve().parent


def make_cases(n=50, seed=20261008):
    rnd = random.Random(seed)
    cases = []
    for k in range(n):
        if k % 2:
            # «согласованный» человек: ответы из модели при случайной позиции θ — тест доходит до естественного конца
            theta = {a: rnd.uniform(-1, 1) for a in model.AX}
            answers = {}
            for it in model.ITEMS:
                p = model.p_agree(it, theta[it["axis"]])
                answers[it["id"]] = max(-2, min(2, round((p - .5) * 4 + rnd.gauss(0, .7))))
        else:
            answers = {it["id"]: rnd.choice([-2, -1, 0, 1, 2]) for it in model.ITEMS}
        # часть наборов обрываем раньше — проверка досрочного завершения
        cases.append({"answers": answers, "stop": rnd.choice([None, None, None, 12, 25])})
    return cases


def run_py(case):
    log = []
    while len(log) < (case["stop"] or 99):
        it = model.next_item(log)
        if not it:
            break
        log.append((it["id"], case["answers"][it["id"]]))
    s = model.score(log)
    return {"log": [i for i, _ in log], "axes": s["axes"], "top": s["top"],
            "tensions": [t["id"] for t in s["tensions"]], "early": s["early"]}


def test_python_matches_js():
    cases = make_cases()
    js = json.loads(subprocess.run(["node", str(HERE / "js_model.cjs")], input=json.dumps(cases),
                                   capture_output=True, text=True, check=True).stdout)
    assert len(js) == len(cases) == 50
    worst = 0
    for case, j in zip(cases, js):
        p = run_py(case)
        assert p["log"] == j["log"], "разный порядок вопросов"
        for a in model.AX:
            assert p["axes"][a]["n"] == j["axes"][a]["n"]
            for k in ("mean", "sd"):
                d = abs(p["axes"][a][k] - j["axes"][a][k])
                worst = max(worst, d)
                assert d < 1e-3, (a, k, d)
        assert p["top"] == j["top"]
        assert p["tensions"] == j["tensions"]
        assert p["early"] == j["early"]
    print("max |py-js| =", worst)


def test_lengths_in_expected_range():
    """Полный тест у «согласованных» ответов идёт 24–44 вопроса и не повторяет вопросы."""
    for case in make_cases()[1::2]:
        r = run_py({**case, "stop": None})
        assert len(set(r["log"])) == len(r["log"])
        assert 24 <= len(r["log"]) <= model.MAX_TOTAL
        assert not r["early"]
