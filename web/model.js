// Модель адаптивного теста: P(согласие)=σ(A·(d·θ−t)), байесовская оценка θ на сетке.
// Перенесена без изменений из исходника; этот же файл грузит node в tests/test_model.py (сверка с app/model.py).
(function (root) {
  'use strict';
  const AX = ['econ', 'auth', 'cult', 'glob'];
  const A = 4.5, GRID = Array.from({length: 81}, (_, i) => -1 + i * 0.025);
  const PRIOR = GRID.map(x => Math.exp(-x * x / (2 * .6 * .6)));
  const SD_TARGET = .19, MIN_PER_AXIS = 6, MAX_PER_AXIS = 11, SEED_PER_AXIS = 2, MAX_TOTAL = 44;
  const sig = z => 1 / (1 + Math.exp(-z));
  const pAgree = (it, th) => sig(A * (it.d * th - it.th));
  // ничьи (в банке есть «зеркальные» утверждения с равной информативностью) решаем по порядку в банке,
  // а не по шуму последнего бита — так Python-порт на сервере выбирает те же вопросы
  const EPS = 1e-12;

  function create(bank, ideologies) {
    const ITEMS = bank.items, BY_ID = Object.fromEntries(ITEMS.map(i => [i.id, i]));

    function posterior(log, axis) {
      let post = PRIOR.slice();
      for (const {id, v} of log) {
        const it = BY_ID[id]; if (it.axis !== axis) continue;
        const e = (v + 2) / 4, w = v === 0 ? .35 : 1;
        for (let g = 0; g < GRID.length; g++) { const p = pAgree(it, GRID[g]); post[g] *= Math.pow(p, e * w) * Math.pow(1 - p, (1 - e) * w); }
        const s = post.reduce((a, b) => a + b, 0); post = post.map(x => x / s);
      }
      const s = post.reduce((a, b) => a + b, 0); post = post.map(x => x / s);
      const mean = post.reduce((a, p, g) => a + p * GRID[g], 0);
      const sd = Math.sqrt(post.reduce((a, p, g) => a + p * (GRID[g] - mean) ** 2, 0));
      return {post, mean, sd};
    }
    function state(log) {
      const st = {};
      for (const a of AX) { st[a] = posterior(log, a); st[a].n = log.filter(l => BY_ID[l.id].axis === a).length; }
      return st;
    }
    const axisDone = s => s.n >= MAX_PER_AXIS || (s.n >= MIN_PER_AXIS && s.sd < SD_TARGET);
    function nextItem(log) {
      const st = state(log), used = new Set(log.map(l => l.id));
      if (log.length >= MAX_TOTAL) return null;
      const lastAxis = log.length ? BY_ID[log[log.length - 1].id].axis : null;
      let axis;
      const seeding = AX.filter(a => st[a].n < SEED_PER_AXIS);
      if (seeding.length) { axis = seeding.find(a => a !== lastAxis) || seeding[0]; }
      else {
        const open = AX.filter(a => !axisDone(st[a]));
        if (!open.length) return null;
        axis = open.map(a => ({a, score: st[a].sd * (a === lastAxis && open.length > 1 ? .75 : 1)})).sort((x, y) => y.score - x.score > EPS ? 1 : x.score - y.score > EPS ? -1 : 0)[0].a;
      }
      const cand = ITEMS.filter(i => i.axis === axis && !used.has(i.id));
      if (!cand.length) return null;
      const post = st[axis].post;
      let best = null, bestInfo = -1;
      for (const it of cand) {
        let info = 0;
        if (st[axis].n < SEED_PER_AXIS) { info = -Math.abs(it.th); } // старт: умеренные утверждения
        else for (let g = 0; g < GRID.length; g++) { const p = pAgree(it, GRID[g]); info += post[g] * p * (1 - p); }
        if (info > bestInfo + EPS) { bestInfo = info; best = it; }
      }
      return best;
    }
    // ответы, которые выбиваются из общей картины
    function tensions(log, st) {
      const out = [];
      for (const {id, v} of log) {
        if (v === 0) continue;
        const it = BY_ID[id], e = (v + 2) / 4, p = pAgree(it, st[it.axis].mean);
        if (Math.abs(e - p) > .6) out.push({it, v, gap: Math.abs(e - p)});
      }
      return out.sort((a, b) => b.gap - a.gap > EPS ? 1 : a.gap - b.gap > EPS ? -1 : 0).slice(0, 6);
    }
    // ближайшие направления: совпадение = 1 − расстояние/4
    function ranked(st) {
      const me = AX.map(a => st[a].mean);
      return ideologies.map(i => { const d = Math.sqrt(i.v.reduce((s, c, k) => s + (c - me[k]) ** 2, 0)); return {...i, m: Math.round((1 - d / 4) * 100)}; })
        .sort((a, b) => b.m - a.m).slice(0, 4);
    }
    return {ITEMS, BY_ID, posterior, state, nextItem, tensions, ranked};
  }

  const api = {AX, A, GRID, SD_TARGET, MIN_PER_AXIS, MAX_PER_AXIS, SEED_PER_AXIS, MAX_TOTAL, pAgree, create};
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PolitModel = api;
})(this);
