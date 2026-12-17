// /stats: обзор, воронка, отвал, результаты, вопросы. Графики — свой SVG без библиотек; данные — /api/stats/*.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const AX = ['econ', 'auth', 'cult', 'glob'];
  const AXN = {econ: 'Экономика', auth: 'Власть', cult: 'Культура', glob: 'Мир'};
  const AXS = {econ: 'Экон.', auth: 'Власть', cult: 'Культ.', glob: 'Мир'};
  const axName = a => [el('span', {class: 'lg'}, AXN[a]), el('span', {class: 'sh'}, AXS[a])];
  const ENDS = {econ: ['Перераспределение', 'Рынок'], auth: ['Свобода', 'Порядок'], cult: ['Перемены', 'Традиции'], glob: ['Открытость', 'Суверенитет']};
  const LABELS = ['Полностью согласен', 'Скорее согласен', 'Затрудняюсь', 'Скорее не согласен', 'Полностью не согласен'];
  const DEV = {mobile: 'Телефон', desktop: 'Компьютер', tablet: 'Планшет', '—': 'Не определено'};
  const SVG = 'http://www.w3.org/2000/svg';
  const nf = new Intl.NumberFormat('ru-RU');
  const pct = x => x == null ? '—' : Math.round(x * 100) + ' %';
  const num = (x, d = 2) => x == null ? '—' : (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d);
  const dur = s => s == null ? '—' : s < 90 ? Math.round(s) + ' с' : Math.round(s / 60) + ' мин';
  const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 10 || h >= 20) ? b : c; };

  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const k in props || {}) {
      if (k === 'style') for (const s in props.style) e.style.setProperty(s, props.style[s]);
      else if (k === 'class') e.className = props[k];
      else if (k.startsWith('on')) e[k] = props[k];
      else e.setAttribute(k, props[k]);
    }
    for (const c of kids) if (c != null) e.append(c);
    return e;
  }
  function s(tag, attrs, parent) {
    const e = document.createElementNS(SVG, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  // ---------- подсказка при наведении: у любого элемента с data-tip ----------
  const tip = $('tip');
  document.addEventListener('pointermove', e => {
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.getAttribute('data-tip'); tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.min(innerWidth - w - 8, e.clientX + 12) + 'px';
    tip.style.top = (e.clientY - h - 12 < 4 ? e.clientY + 16 : e.clientY - h - 12) + 'px';
  });

  // ---------- фильтры (в адресе страницы, чтобы ссылкой можно было поделиться) ----------
  const q = new URLSearchParams(location.search);
  const F = {days: q.get('days') || '30', device: q.get('device') || '', country: q.get('country') || '', bank: q.get('bank') || ''};
  const qs = () => new URLSearchParams(Object.entries(F).filter(([, v]) => v !== '')).toString();
  function syncControls() {
    for (const c of document.querySelectorAll('.chip')) c.setAttribute('aria-pressed', String(c.dataset.days === F.days));
    $('fDevice').value = F.device; $('fCountry').value = F.country; $('fBank').value = F.bank;
    $('csvResults').href = '/api/stats/export/results.csv?' + qs();
    $('csvAnswers').href = '/api/stats/export/answers.csv?' + qs();
  }
  function setF(k, v) { F[k] = v; history.replaceState(null, '', '?' + qs()); syncControls(); load(); }
  for (const c of document.querySelectorAll('.chip')) c.onclick = () => setF('days', c.dataset.days);
  $('fDevice').onchange = e => setF('device', e.target.value);
  $('fCountry').onchange = e => setF('country', e.target.value);
  $('fBank').onchange = e => setF('bank', e.target.value);

  async function get(path) {
    const r = await fetch(path, {credentials: 'same-origin'});
    if (!r.ok) throw new Error(path + ': ' + r.status);
    return r.json();
  }

  // ---------- графики ----------
  // столбики: data [{x, v, v2?, tip}], v2 — второй ряд поверх (тот же масштаб)
  function columns(data, {width = 400, height = 150, color = 'var(--glob)', color2 = 'var(--accent)', xlabel = d => d.x, every = 1} = {}) {
    const W = width, H = height, L = 30, B = 20, T = 6;
    const svg = s('svg', {viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img'});
    if (!data.length) return el('p', {class: 'empty'}, 'Нет данных за этот период');
    const max = Math.max(1, ...data.map(d => d.v));
    const ticks = niceTicks(max);
    const top = ticks[ticks.length - 1];
    const y = v => H - B - (v / top) * (H - B - T);
    const g = s('g', {class: 'grid'}, svg);
    for (const t of ticks) {
      s('line', {x1: L, x2: W, y1: y(t), y2: y(t)}, g);
      s('text', {x: L - 6, y: y(t) + 4, 'text-anchor': 'end'}, svg).textContent = nf.format(t);
    }
    const bw = (W - L) / data.length, gap = Math.min(2, bw * .2);
    data.forEach((d, i) => {
      const w = Math.min(28, Math.max(1, bw - gap)), x = L + i * bw + (bw - w) / 2;
      const hit = s('g', {'data-tip': d.tip}, svg);
      s('rect', {x: L + i * bw, y: T, width: bw, height: H - B - T, fill: 'transparent'}, hit);
      if (d.v > 0) bar(hit, x, y(d.v), w, H - B - y(d.v), color);
      if (d.v2 > 0) bar(hit, x + w * .2, y(d.v2), w * .6, H - B - y(d.v2), color2);
      if (i % every === 0) s('text', {x: x + w / 2, y: H - 5, 'text-anchor': 'middle'}, svg).textContent = xlabel(d, i);
    });
    s('line', {x1: L, x2: W, y1: H - B, y2: H - B, stroke: 'var(--muted)'}, svg);
    return svg;
  }
  // столбик со скруглённым верхом, низ — на базовой линии
  function bar(p, x, y, w, h, fill) {
    const r = Math.min(4, w / 2, h);
    s('path', {d: `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`, fill}, p);
  }
  function niceTicks(max) {
    const raw = max / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(k => k * mag).find(k => k >= raw) || mag;
    const out = []; for (let t = 0; t <= max + step * .999; t += step) out.push(Math.round(t * 1e6) / 1e6);
    if (out.length < 2) out.push(step);
    return out;
  }
  const legend = items => el('div', {class: 'legend'}, ...items.map(([c, t]) => el('span', {}, el('i', {style: {'--c': c}}), t)));

  function distBar(dist, cls = 'dist') {
    const n = dist.reduce((a, b) => a + b, 0);
    const box = el('div', {class: cls, 'data-tip': n ? dist.map((c, i) => `${LABELS[i]}: ${c} (${Math.round(c / n * 100)}%)`).join('\n') : 'Нет ответов'});
    if (!n) { box.append(el('i', {class: 's2', style: {flex: '1', opacity: '.3'}})); return box; }
    dist.forEach((c, i) => { if (c) box.append(el('i', {class: 's' + i, style: {flex: String(c)}})); });
    return box;
  }

  // ---------- разделы ----------
  function renderOverview(o) {
    const kp = [
      ['Сессий', nf.format(o.total), 'прошли проверку или начали заново'],
      ['Начали', nf.format(o.started), ''],
      ['Завершили', nf.format(o.finished), ''],
      ['Конверсия', pct(o.conversion), 'из начавших'],
      ['Медиана теста', dur(o.median_duration_s), ''],
      ['Медиана ответа', dur(o.median_answer_s), 'паузы > 5 мин не в счёт'],
      ['Досрочно', pct(o.early_share), 'результат до конца теста'],
    ];
    $('kpis').replaceChildren(...kp.map(([k, v, sub]) => el('div', {class: 'kpi'}, el('div', {class: 'k'}, k), el('div', {class: 'v'}, v), sub ? el('div', {class: 's'}, sub) : null)));

    const days = o.days.map(d => ({x: d.day, v: d.started, v2: d.finished, tip: `${d.day.split('-').reverse().join('.')}\nначали: ${d.started}\nрезультат: ${d.finished}\nсессий: ${d.sessions}`}));
    $('days').replaceChildren(columns(days, {xlabel: d => d.x.slice(8) + '.' + d.x.slice(5, 7), every: Math.ceil(days.length / 8) || 1}),
      legend([['var(--glob)', 'Начали'], ['var(--accent)', 'Получили результат']]));

    const f0 = o.funnel[1].n || o.funnel[0].n || 1;
    $('funnel').replaceChildren(...o.funnel.map((f, i) => el('div', {class: 'frow', 'data-tip': f.note || `${f.step}: ${f.n}`},
      el('span', {}, f.step),
      el('div', {class: 'fb'}, el('i', {style: {width: Math.min(100, f.n / Math.max(f0, o.funnel[0].n, 1) * 100) + '%'}})),
      el('span', {class: 'fv'}, nf.format(f.n), i > 1 && o.funnel[1].n ? el('small', {}, ' ' + Math.round(f.n / o.funnel[1].n * 100) + '%') : null))));

    const reached = o.reached.map((v, i) => ({x: i + 1, v, tip: `До вопроса ${i + 1} дошли: ${v}` + (o.dropout.find(d => d.q === i + 1) ? `\nбросили на нём: ${o.dropout.find(d => d.q === i + 1).n}` : '')}));
    $('reached').replaceChildren(o.started ? columns(reached, {every: 5}) : el('p', {class: 'empty'}, 'Никто ещё не начал тест'));

    const lens = [];
    for (let n = 1; n <= 44; n++) { const c = (o.lengths.find(l => l.n === n) || {}).count || 0; lens.push({x: n, v: c, tip: `${n} ${plural(n, 'вопрос', 'вопроса', 'вопросов')}: ${c}`}); }
    $('lengths').replaceChildren(o.finished ? columns(lens, {color: 'var(--auth)', every: 5}) : el('p', {class: 'empty'}, 'Пока нет результатов'));

    const tally = (box, rows, name) => box.replaceChildren(...(rows.length ? rows.map(r => el('div', {}, el('span', {}, name(r.k)), el('span', {}, `${r.n} · ${Math.round(r.n / o.total * 100)}%`))) : [el('p', {class: 'empty'}, 'Нет данных')]));
    tally($('devices'), o.devices, k => DEV[k] || k);
    tally($('countries'), o.countries, k => k === '—' ? 'Не определена' : k);
  }

  function renderResults(r) {
    // компас: все точки полупрозрачно + средняя
    const S = 320, P = 28, W = S - 2 * P;
    const svg = s('svg', {viewBox: `0 0 ${S} ${S}`, class: 'chart', role: 'img', 'aria-label': 'Компас результатов', style: 'max-width:380px;margin:0 auto'});
    s('rect', {x: P, y: P, width: W, height: W, fill: 'var(--surface-2)', rx: 6}, svg);
    s('line', {x1: P, x2: S - P, y1: S / 2, y2: S / 2, stroke: 'var(--border)'}, svg);
    s('line', {y1: P, y2: S - P, x1: S / 2, x2: S / 2, stroke: 'var(--border)'}, svg);
    const lab = (t, a) => { s('text', {'text-anchor': 'middle', ...a}, svg).textContent = t; };
    lab('Порядок', {x: S / 2, y: P - 9}); lab('Свобода', {x: S / 2, y: S - P + 18});
    lab('Перераспределение', {x: P - 10, y: S / 2, transform: `rotate(-90 ${P - 10} ${S / 2})`});
    lab('Рынок', {x: S - P + 10, y: S / 2, transform: `rotate(90 ${S - P + 10} ${S / 2})`});
    const X = v => P + (v + 1) / 2 * W, Y = v => P + (1 - (v + 1) / 2) * W;
    const op = Math.max(.12, Math.min(.5, 6 / Math.sqrt(r.points.length + 1)));
    for (const p of r.points) s('circle', {cx: X(p[0]), cy: Y(p[1]), r: 4, fill: 'var(--glob)', 'fill-opacity': op}, svg);
    if (r.n) {
      const mx = r.axes.econ.mean, my = r.axes.auth.mean;
      const g = s('g', {'data-tip': `Средняя точка\nэкономика ${num(mx * 100, 0)}, власть ${num(my * 100, 0)}`}, svg);
      s('circle', {cx: X(mx), cy: Y(my), r: 12, fill: 'transparent'}, g);
      s('circle', {cx: X(mx), cy: Y(my), r: 7, fill: 'var(--text)', stroke: 'var(--surface)', 'stroke-width': 2}, g);
    }
    $('compass').replaceChildren(r.n ? svg : el('p', {class: 'empty'}, 'Пока нет результатов'),
      r.n ? legend([['var(--glob)', `Результаты (${r.n})`], ['var(--text)', 'Средняя точка']]) : '');

    // ближайшее направление: горизонтальные полосы, все 13 в одном порядке
    const tmax = Math.max(1, ...r.top1.map(t => t.count));
    $('top1').replaceChildren(...(r.n ? r.ideologies.map(n => ({n, count: (r.top1.find(t => t.n === n) || {}).count || 0})).sort((a, b) => b.count - a.count)
      .map(t => el('div', {class: 'frow', 'data-tip': `${t.n}: ${t.count} (${Math.round(t.count / r.n * 100)}%)`},
        el('span', {}, t.n), el('div', {class: 'fb'}, el('i', {style: {width: t.count / tmax * 100 + '%', background: 'var(--auth)'}})),
        el('span', {class: 'fv'}, String(t.count))))
      : [el('p', {class: 'empty'}, 'Пока нет результатов')]));
    $('top1').className = 'funnel';

    $('hists').replaceChildren(...AX.map(a => {
      const ax = r.axes[a];
      const data = ax.bins.map((v, i) => ({x: i, v, tip: `${AXN[a]}: от ${i * 10 - 100} до ${i * 10 - 90}\n${v} ${plural(v, 'результат', 'результата', 'результатов')}`}));
      return el('div', {class: 'hist', style: {'--c': `var(--${a})`}},
        el('h3', {}, AXN[a]),
        el('div', {class: 'meta'}, r.n ? `медиана ${num(ax.median * 100, 0)} · разброс ${ax.sd == null ? '—' : Math.round(ax.sd * 100)}` : '—'),
        r.n ? columns(data, {width: 260, height: 130, color: `var(--${a})`, xlabel: (d, i) => i === 0 ? '−100' : i === 10 ? '0' : '', every: 10}) : el('p', {class: 'empty'}, 'Нет данных'),
        el('div', {class: 'meta', style: {display: 'flex', 'justify-content': 'space-between'}}, el('span', {}, ENDS[a][0]), el('span', {}, ENDS[a][1])));
    }));

    const t = el('table', {class: 'corr'}, el('tr', {}, el('th', {}), ...AX.map(a => el('th', {}, ...axName(a)))));
    AX.forEach((a, i) => t.append(el('tr', {}, el('th', {style: {'text-align': 'right'}}, ...axName(a)), ...AX.map((b, j) => {
      const v = r.corr[i][j];
      const bg = v == null ? 'var(--surface-2)' : `color-mix(in srgb,var(${v >= 0 ? '--agree' : '--disagree'}) ${Math.round(Math.abs(v) * 55)}%,var(--surface-2))`;
      return el('td', {style: {background: bg}, 'data-tip': v == null ? 'Мало данных' : `${AXN[a]} × ${AXN[b]}: r = ${num(v)}`}, v == null ? '—' : num(v));
    }))));
    $('corr').replaceChildren(t);
  }

  // ---------- вопросы: сортируемая таблица ----------
  // Шапка и строки строятся один раз на загрузку; сортировка только переставляет строки tbody и меняет aria-sort,
  // поэтому фокус остаётся на нажатой кнопке заголовка (раньше таблица пересобиралась и фокус терялся).
  let ITEMS = [], ROWS = [], sort = {k: 'shown', dir: -1};
  const COLS = [
    ['t', 'Утверждение'], ['shown', 'Показан'], ['dist', 'Распределение'], ['mean', 'Среднее'],
    ['neutral', '«Затрудняюсь»'], ['corr', 'Связь с осью'], ['tension', 'Выбивается'],
  ];
  const collator = new Intl.Collator('ru', {numeric: true, sensitivity: 'base'});
  const val = (it, k) => k === 't' ? it.t : k === 'dist' ? (it.shown ? it.dist[0] / it.shown : null) : it[k];
  function renderItems() {
    const head = el('tr', {}, ...COLS.map(([k, name]) => el('th', {scope: 'col', 'data-k': k},
      el('button', {type: 'button', onclick: () => sortBy(k)}, name))));
    ROWS = ITEMS.map(it => ({it, tr: el('tr', {class: 'it', tabindex: '0', onclick: () => openItem(it), onkeydown: e => { if (e.key === 'Enter') openItem(it); }},
      el('td', {}, el('div', {class: 'stmt', style: {'--c': `var(--${it.axis})`}, title: `${AXN[it.axis]} · ${it.id}`}, it.t)),
      el('td', {class: 'n'}, nf.format(it.shown)),
      el('td', {}, distBar(it.dist)),
      el('td', {class: 'n'}, num(it.mean)),
      el('td', {class: 'n'}, pct(it.neutral)),
      el('td', {class: 'n', 'data-tip': 'Корреляция ответа (с учётом направления утверждения) с итоговой оценкой по оси'}, num(it.corr)),
      el('td', {class: 'n', 'data-tip': 'Доля ответов, попавших в «выбивающиеся из картины»'}, pct(it.tension)))}));
    $('items').replaceChildren(el('thead', {}, head), el('tbody', {}));
    applySort();
  }
  function sortBy(k) {
    sort = {k, dir: sort.k === k ? -sort.dir : (k === 't' ? 1 : -1)};
    applySort();
    const name = COLS.find(c => c[0] === k)[1];
    $('sortStatus').textContent = `Сортировка: ${name}, ${sort.dir > 0 ? 'по возрастанию' : 'по убыванию'}`;
  }
  function applySort() {
    const table = $('items');
    for (const th of table.tHead.rows[0].cells) {
      if (th.dataset.k === sort.k) th.setAttribute('aria-sort', sort.dir > 0 ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    }
    const rows = ROWS.toSorted((a, b) => {
      const x = val(a.it, sort.k), y = val(b.it, sort.k);
      if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
      return (typeof x === 'string' ? collator.compare(x, y) : x - y) * sort.dir;
    });
    table.tBodies[0].append(...rows.map(r => r.tr));
  }
  const SEG = ['var(--agree)', 'color-mix(in srgb,var(--agree) 50%,var(--surface-2))', 'var(--neutral)', 'color-mix(in srgb,var(--disagree) 50%,var(--surface-2))', 'var(--disagree)'];
  $('distLegend').replaceChildren(legend(LABELS.map((l, i) => [SEG[i], l])));

  async function openItem(it) {
    $('cardTitle').textContent = it.t;
    $('cardMeta').textContent = `${AXN[it.axis]} · согласие означает «${(it.d > 0 ? ENDS[it.axis][1] : ENDS[it.axis][0]).toLowerCase()}» · ${it.id}`;
    $('cardBody').replaceChildren(el('p', {class: 'empty'}, 'Загрузка…'));
    $('card').showModal();
    try {
      const d = await get(`/api/stats/item/${encodeURIComponent(it.id)}?${qs()}`);
      const [l, r] = ENDS[it.axis];
      const groups = [['left', l], ['center', 'Центр'], ['right', r]];
      $('cardBody').replaceChildren(
        el('p', {class: 'hint', style: {margin: '8px 0 0'}}, 'Ответы в разрезе итоговой позиции по оси (только завершённые тесты)'),
        ...groups.map(([k, name]) => { const n = d.groups[k].reduce((a, b) => a + b, 0); return el('div', {class: 'grow'}, el('span', {}, name), distBar(d.groups[k]), el('span', {class: 'n muted'}, String(n))); }),
        legend(LABELS.map((x, i) => [SEG[i], x])));
    } catch (e) { $('cardBody').replaceChildren(el('p', {class: 'err'}, 'Не удалось загрузить: ' + e.message)); }
  }
  $('cardClose').onclick = () => $('card').close();
  // Закрытие кликом мимо карточки — closedby="any" в разметке. Где его нет (Safari), то же руками: по координатам,
  // а не по e.target (иначе закрывал и клик по отступам самой карточки); нажать и отпустить — оба снаружи.
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const card = $('card');
    const outside = e => { const r = card.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
    let pressedOutside = false;
    card.addEventListener('pointerdown', e => { pressedOutside = outside(e); });
    card.addEventListener('pointerup', e => { if (pressedOutside && outside(e)) card.close(); });
  }

  // ---------- загрузка ----------
  async function load() {
    $('status').textContent = 'Обновляем…';
    try {
      const p = qs();
      const [o, r, i] = await Promise.all([get('/api/stats/overview?' + p), get('/api/stats/results?' + p), get('/api/stats/items?' + p)]);
      renderOverview(o); renderResults(r); ITEMS = i.items; renderItems();
      $('status').textContent = 'Данные кэшируются на 5 минут';
    } catch (e) { $('status').textContent = ''; $('status').append(el('span', {class: 'err'}, 'Ошибка загрузки: ' + e.message)); }
  }
  get('/api/stats/filters').then(m => {
    for (const d of m.devices) $('fDevice').append(el('option', {value: d}, DEV[d] || d));
    for (const c of m.countries) $('fCountry').append(el('option', {value: c}, c));
    for (const b of m.banks) $('fBank').append(el('option', {value: String(b)}, 'Банк v' + b));
    syncControls();
  }).catch(() => {});
  syncControls();
  load();
})();
