// Адаптивный тест: экраны, отправка ответов на сервер, результат. Модель — model.js (её же порт считает итог на сервере).
(async () => {
  'use strict';
  const $ = id => document.getElementById(id);
  const AXES = {
    econ: {short: 'Экон.', name: 'Экономика', left: 'Перераспределение', right: 'Рынок'},
    auth: {short: 'Власть', name: 'Власть', left: 'Свобода', right: 'Порядок'},
    cult: {short: 'Культ.', name: 'Культура', left: 'Перемены', right: 'Традиции'},
    glob: {short: 'Мир', name: 'Мир', left: 'Открытость', right: 'Суверенитет'},
  };
  const AX = PolitModel.AX;
  const LABELS = ['Полностью согласен', 'Скорее согласен', 'Затрудняюсь ответить', 'Скорее не согласен', 'Полностью не согласен'];
  const VALUES = [2, 1, 0, -1, -2];
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- сеть ----------
  async function api(path, body) {
    const r = await fetch(path, {method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin',
      headers: body === undefined ? {} : {'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
    let data = null;
    try { data = await r.json(); } catch (e) { /* не JSON */ }
    return {status: r.status, data};
  }

  // ---------- хранилище: ключ привязан к сессии (pid — открытая часть её id) ----------
  let pid = null, saved = {log: [], queue: [], seen: false, finished: false};
  const key = () => 'polit-v1:' + pid;
  function persist() { try { localStorage.setItem(key(), JSON.stringify(saved)); } catch (e) { /* приватный режим */ } }
  function restore() {
    try {
      const s = JSON.parse(localStorage.getItem(key()));
      if (s && Array.isArray(s.log) && Array.isArray(s.queue)) return s;
    } catch (e) { /* пусто */ }
    return {log: [], queue: [], seen: false, finished: false};
  }
  function adopt(newPid) {
    pid = newPid; saved = restore();
    // ключи прошлых сессий больше не нужны; законченные из них переносим в историю
    try {
      for (const k of Object.keys(localStorage)) {
        if (!k.startsWith('polit-v1:') || k === key()) continue;
        try { const o = JSON.parse(localStorage.getItem(k)); if (o && o.finished && Array.isArray(o.log)) remember(k.slice(9), o.log, o.at || 0); } catch (e) { /* битая запись */ }
        localStorage.removeItem(k);
      }
    } catch (e) { /* нет доступа */ }
  }

  // ---------- история: законченные прохождения, только в этом браузере ----------
  const HKEY = 'polit-history-v1', HMAX = 20;
  let history = [];
  try { const h = JSON.parse(localStorage.getItem(HKEY)); if (Array.isArray(h)) history = h.filter(e => e && e.id && Array.isArray(e.log)); } catch (e) { /* пусто */ }
  function remember(id, entryLog, at) {
    if (!entryLog.length) return;
    history = history.filter(e => e.id !== id);
    history.push({id, at, log: entryLog.map(l => ({id: l.id, v: l.v}))});
    history.sort((a, b) => b.at - a.at); history = history.slice(0, HMAX);
    try { localStorage.setItem(HKEY, JSON.stringify(history)); } catch (e) { /* приватный режим */ }
  }

  // ---------- очередь отправки: тест не ждёт сеть, неотправленное досылается при следующем запросе ----------
  let flushing = null, lost = false;
  function enqueue(item) { saved.queue.push(item); persist(); flush(); }
  function flush() {
    if (!flushing) flushing = drain().finally(() => { flushing = null; $('sendFail').hidden = !(lost || saved.queue.length) || $('result').hidden; });
    return flushing;
  }
  async function drain() {
    while (saved.queue.length) {
      const it = saved.queue[0];
      let r;
      try { r = await api(it.path, it.body); } catch (e) { return; } // нет сети — дошлём при следующем запросе
      if (r.status >= 500 || r.status === 429) return;
      if (r.status === 409 && r.data && r.data.error === 'gap') {
        // сервер потерял часть ответов — отправляем весь путь заново, по порядку
        saved.queue = saved.log.map((l, i) => ({path: '/api/answer', body: {item_id: l.id, value: l.v, ord: i}}))
          .concat(saved.queue.filter(q => q.path !== '/api/answer'));
        persist();
        continue;
      }
      if (r.status === 403) lost = true; // сессия истекла — дальше в статистику не пишем
      saved.queue.shift(); persist();
    }
  }
  addEventListener('online', flush);
  const event = (type, meta) => enqueue({path: '/api/event', body: meta ? {type, meta} : {type}});

  // ---------- модель ----------
  let m;
  try {
    const [bank, ideologies] = await Promise.all([fetch('/bank.json').then(r => r.json()), fetch('/ideologies.json').then(r => r.json())]);
    m = PolitModel.create(bank, ideologies);
  } catch (e) { return Gate.fail('Не загрузился тест.'); }
  const log = () => saved.log;
  let current = null;

  function show(id) {
    for (const s of ['intro', 'quiz', 'result']) $(s).hidden = s !== id;
    if (id !== 'result') renderHistory(null);
    window.scrollTo(0, 0);
    if (id === 'intro' && !saved.seen) { saved.seen = true; persist(); event('view_intro'); }
  }
  const precision = sd => Math.max(0, Math.min(1, (.5 - sd) / (.5 - PolitModel.SD_TARGET)));

  function step() {
    current = m.nextItem(log());
    if (!current) return finish(false);
    const st = m.state(log());
    const meters = $('meters'); meters.textContent = '';
    for (const a of AX) {
      const d = document.createElement('div');
      d.className = 'meter' + (a === current.axis ? ' active' : '');
      d.style.setProperty('--c', `var(--${a})`);
      const bar = document.createElement('div'); bar.className = 'm';
      const fill = document.createElement('i'); fill.style.width = Math.round(precision(st[a].sd) * 100) + '%';
      bar.appendChild(fill);
      const lg = document.createElement('span'); lg.className = 'lg'; lg.textContent = AXES[a].name;
      const sh = document.createElement('span'); sh.className = 'sh'; sh.textContent = AXES[a].short;
      d.append(lg, sh, bar); meters.appendChild(d);
    }
    $('counter').textContent = 'Вопрос ' + (log().length + 1);
    $('axisLabel').textContent = AXES[current.axis].name;
    $('axisLabel').style.setProperty('--c', `var(--${current.axis})`);
    $('statement').textContent = current.t;
    const box = $('answers'); box.textContent = '';
    LABELS.forEach((l, i) => {
      const b = document.createElement('button');
      const k = document.createElement('kbd'); k.textContent = i + 1;
      const s = document.createElement('span'); s.textContent = l;
      b.append(k, s); b.onclick = () => answer(VALUES[i], b); box.appendChild(b);
    });
    $('back').style.visibility = log().length ? 'visible' : 'hidden';
    $('finishEarly').hidden = log().length < 20;
  }

  let busy = false;
  function answer(v, btn) {
    if (busy || !current) return;
    const ord = log().length;
    saved.log.push({id: current.id, v}); persist();
    enqueue({path: '/api/answer', body: {item_id: current.id, value: v, ord}});
    // короткая подсветка выбранного варианта, затем следующий вопрос
    if (btn && !calm) { busy = true; btn.classList.add('picked'); setTimeout(() => { busy = false; step(); }, 140); }
    else step();
  }
  function back() {
    if (!log().length) return;
    saved.log.pop(); persist();
    event('back', {ord: log().length});
    step();
  }

  // новая сессия — без повторной капчи, пока жива cookie проверки
  async function fresh() {
    await flush(); // хвост старой сессии уходит до смены cookie, иначе попадёт в новую
    try {
      const r = await api('/api/session', {});
      if (r.status === 200 && r.data && r.data.ok) { adopt(r.data.pid); saved = {log: [], queue: [], seen: true, finished: false}; persist(); return true; }
    } catch (e) { /* сеть */ }
    return false;
  }
  async function begin() {
    if (log().length || saved.finished) {
      if (!(await fresh())) { location.reload(); return; } // проверка устарела — пройти её заново
    }
    saved.log = []; persist();
    event('start');
    show('quiz'); step();
  }

  // ---------- результат ----------
  function finish(early) {
    if (early) event('finish_early', {ord: log().length});
    if (!saved.finished) { saved.finished = true; saved.at = Date.now(); enqueue({path: '/api/finish', body: {n: log().length}}); }
    remember(pid, log(), saved.at || Date.now());
    renderResult({id: pid, at: saved.at, log: log()});
  }
  function verdict(v, ax) {
    const a = Math.abs(v), side = (v < 0 ? ax.left : ax.right).toLowerCase();
    if (a < .15) return 'Центр';
    return (a < .4 ? 'Умеренно: ' : a < .7 ? 'Заметно: ' : 'Сильно: ') + side;
  }
  const SVG = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs, parent) => { const e = document.createElementNS(SVG, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };

  // вопросы, которых уже нет в банке (банк обновился после прохождения), в расчёт не берём
  const known = entryLog => entryLog.filter(l => m.BY_ID[l.id]);
  // «8 окт., 22:10»; год — только если не текущий
  const when = at => {
    const d = new Date(at), o = {day: 'numeric', month: 'short'};
    if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    return d.toLocaleDateString('ru-RU', o).replace(/ г\.$/, '') + ', ' + d.toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'});
  };
  const answersWord = n => n % 10 === 1 && n % 100 !== 11 ? 'ответ' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'ответа' : 'ответов';

  function renderResult(entry) {
    const L = known(entry.log), st = m.state(L);
    show('result');
    renderHistory(entry.id);
    const n = L.length;
    $('resultMeta').textContent = 'По ' + n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? 'ответу' : 'ответам') + (entry.at ? ' · ' + when(entry.at) : '') + '.';
    const svg = $('compass'), S = 320, P = 30, W = S - 2 * P;
    svg.textContent = '';
    const quads = [['auth', P, P], ['econ', P + W / 2, P], ['cult', P, P + W / 2], ['glob', P + W / 2, P + W / 2]];
    for (const [c, x, y] of quads) svgEl('rect', {x, y, width: W / 2, height: W / 2, fill: `color-mix(in srgb,var(--${c}) 9%,var(--surface-2))`}, svg);
    svgEl('rect', {x: P, y: P, width: W, height: W, fill: 'none', stroke: 'var(--border)'}, svg);
    svgEl('line', {x1: P, y1: S / 2, x2: S - P, y2: S / 2, stroke: 'var(--muted)', 'stroke-width': 1}, svg);
    svgEl('line', {x1: S / 2, y1: P, x2: S / 2, y2: S - P, stroke: 'var(--muted)', 'stroke-width': 1}, svg);
    const label = (t, attrs) => { const e = svgEl('text', {'text-anchor': 'middle', ...attrs}, svg); e.textContent = t; };
    label('Порядок', {x: S / 2, y: P - 10});
    label('Свобода', {x: S / 2, y: S - P + 20});
    label('Перераспределение', {x: P - 12, y: S / 2, transform: `rotate(-90 ${P - 12} ${S / 2})`});
    label('Рынок', {x: S - P + 12, y: S / 2, transform: `rotate(90 ${S - P + 12} ${S / 2})`});
    const x = P + (st.econ.mean + 1) / 2 * W, y = P + (1 - (st.auth.mean + 1) / 2) * W;
    const rx = Math.max(6, st.econ.sd * W / 2 * 1.6), ry = Math.max(6, st.auth.sd * W / 2 * 1.6);
    const dot = svgEl('g', {class: 'dot'}, svg);
    dot.style.transform = `translate(${calm ? x : S / 2}px,${calm ? y : S / 2}px)`;
    svgEl('ellipse', {rx, ry, fill: 'var(--text)', opacity: '.12'}, dot);
    svgEl('circle', {r: 11, fill: 'var(--surface)', stroke: 'var(--text)', 'stroke-width': 3}, dot);
    svgEl('circle', {r: 4, fill: 'var(--text)'}, dot);
    if (!calm) requestAnimationFrame(() => requestAnimationFrame(() => { dot.style.transform = `translate(${x}px,${y}px)`; }));

    const bars = $('bars'); bars.textContent = '';
    for (const a of AX) {
      const ax = AXES[a], mm = st[a].mean, sd = st[a].sd;
      const pos = (mm + 1) / 2 * 100, lo = Math.max(0, (mm - 1.6 * sd + 1) / 2 * 100), hi = Math.min(100, (mm + 1.6 * sd + 1) / 2 * 100);
      const bar = document.createElement('div'); bar.className = 'bar'; bar.style.setProperty('--c', `var(--${a})`);
      const ends = document.createElement('div'); ends.className = 'ends';
      for (const [t, c] of [[ax.left, ''], [ax.name, 'name'], [ax.right, '']]) { const s = document.createElement('span'); s.textContent = t; if (c) s.className = c; ends.appendChild(s); }
      const track = document.createElement('div'); track.className = 'track';
      const ci = document.createElement('span'); ci.className = 'ci'; ci.style.left = lo + '%'; ci.style.width = (hi - lo) + '%';
      const pt = document.createElement('span'); pt.className = 'pt'; pt.style.left = pos + '%';
      track.append(ci, pt);
      const v = document.createElement('div'); v.className = 'verdict num';
      v.textContent = `${verdict(mm, ax)} (${mm > 0 ? '+' : ''}${Math.round(mm * 100)}, ${st[a].n} вопр.)`;
      bar.append(ends, track, v); bars.appendChild(bar);
    }

    const matches = $('matches'); matches.textContent = '';
    m.ranked(st).forEach((r, i) => {
      const d = document.createElement('div'); d.className = 'match' + (i ? '' : ' first');
      const head = document.createElement('div'); head.className = 'head';
      const b = document.createElement('b'); b.textContent = r.n;
      const pct = document.createElement('span'); pct.className = 'pct'; pct.textContent = r.m + '%';
      const p = document.createElement('p'); p.textContent = r.t;
      head.append(b, pct); d.append(head, p); matches.appendChild(d);
    });

    const tens = m.tensions(L, st), list = $('tensionList');
    list.textContent = '';
    for (const t of tens) {
      const li = document.createElement('li'); li.style.setProperty('--c', `var(--${t.it.axis})`);
      const s = document.createElement('span'); s.textContent = ' — ' + LABELS[VALUES.indexOf(t.v)].toLowerCase();
      li.append('«' + t.it.t + '»', s); list.appendChild(li);
    }
    $('tensionBox').hidden = !tens.length;
    flush();
  }

  function renderHistory(activeId) {
    const box = $('history'), list = $('historyList');
    box.hidden = !history.length || !$('quiz').hidden;
    if (box.hidden) return;
    list.textContent = '';
    for (const e of history) {
      const L = known(e.log); if (!L.length) continue;
      const top = m.ranked(m.state(L))[0];
      const b = document.createElement('button'); b.type = 'button'; b.className = 'past';
      if (e.id === activeId) b.setAttribute('aria-current', 'true');
      const head = document.createElement('span'); head.className = 'head';
      const d = document.createElement('b'); d.textContent = e.at ? when(e.at) : 'Дата неизвестна';
      const c = document.createElement('span'); c.className = 'num'; c.textContent = L.length + ' ' + answersWord(L.length);
      head.append(d, c);
      const t = document.createElement('span'); t.className = 'top'; t.textContent = top.n + ' · ' + top.m + '%';
      b.append(head, t);
      b.onclick = () => { if (e.id !== activeId) renderResult(e); };
      list.appendChild(b);
    }
  }
  let clearArmed = null;
  $('clearHistory').onclick = () => {
    const b = $('clearHistory');
    if (!clearArmed) { b.textContent = 'Точно очистить?'; clearArmed = setTimeout(() => { clearArmed = null; b.textContent = 'Очистить историю'; }, 3000); return; }
    clearTimeout(clearArmed); clearArmed = null; b.textContent = 'Очистить историю';
    history = [];
    try { localStorage.removeItem(HKEY); } catch (e) { /* нет доступа */ }
    renderHistory(null);
  };

  // ---------- навигация ----------
  let armed = null;
  $('restart1').onclick = () => {
    // вместо confirm(): второе нажатие в течение 3 с подтверждает сброс
    const b = $('restart1');
    if (!armed) { b.textContent = 'Точно сбросить?'; armed = setTimeout(() => { armed = null; b.textContent = 'Заново'; }, 3000); return; }
    clearTimeout(armed); armed = null; b.textContent = 'Заново';
    event('restart'); begin();
  };
  $('restart2').onclick = () => { event('restart'); begin(); };
  $('start').onclick = begin;
  $('back').onclick = back;
  $('finishEarly').onclick = () => finish(true);
  $('resume').onclick = () => { event('resume'); show('quiz'); step(); };
  document.addEventListener('keydown', e => {
    // e.repeat: зажатая цифра не должна отвечать на вопрос за вопросом
    if ($('quiz').hidden || e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
    const k = parseInt(e.key, 10);
    if (k >= 1 && k <= 5) { const b = $('answers').children[k - 1]; answer(VALUES[k - 1], b); }
    if (e.key === 'Backspace') { e.preventDefault(); back(); }
  });

  // после обновления страницы — тот же экран: результат, недопройденный тест или вступление
  function enter() {
    $('resume').hidden = true;
    if (saved.finished && saved.log.length) {
      remember(pid, log(), saved.at || Date.now());
      renderResult({id: pid, at: saved.at, log: log()});
    } else if (saved.log.length) { event('resume'); show('quiz'); step(); }
    else show('intro');
    flush();
  }

  // ---------- старт: заставка → проверка (если нужна) → вступление ----------
  api('/api/hit', {}).catch(() => {});
  let cfg = {}, me = {ok: false};
  try { [cfg, me] = await Promise.all([api('/api/config').then(r => r.data || {}), api('/api/me').then(r => r.data || {ok: false})]); }
  catch (e) { return Gate.fail('Нет связи с сервером.'); }
  if (cfg.beacon) {
    const s = document.createElement('script');
    s.defer = true; s.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    s.setAttribute('data-cf-beacon', JSON.stringify({token: cfg.beacon}));
    document.head.appendChild(s);
  }
  if (me.ok) {
    adopt(me.pid);
    if (me.finished) saved.finished = true;
    return Gate.done(enter);
  }
  Gate.challenge(cfg.sitekey, async token => {
    const r = await api('/api/session', {token, ref: document.referrer || ''});
    if (r.status !== 200 || !r.data || !r.data.ok) throw new Error(r.status === 429 ? 'busy' : 'captcha');
    adopt(r.data.pid);
    Gate.done(enter);
  });
})();
