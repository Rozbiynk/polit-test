// Проверка в headless-браузере (puppeteer-core + Brave): 360×800 @ DPR 3.5 и 1280×900, тёмная и светлая темы.
// Проходит тест целиком (капча — тестовый ключ Cloudflare), снимает экраны, ищет горизонтальную прокрутку и ошибки консоли.
// Запуск: NODE_PATH=/path/to/node_modules node tests/browser_check.mjs http://127.0.0.1:8539 docs/shots [логин:пароль]
import {createRequire} from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const [base = 'http://127.0.0.1:8539', out = 'docs/shots', cred = process.env.STATS_CRED || 'admin:pw'] = process.argv.slice(2);
fs.mkdirSync(out, {recursive: true});
const VIEWS = [
  {name: '360', width: 360, height: 800, deviceScaleFactor: 3.5, isMobile: true, hasTouch: true},
  {name: '1280', width: 1280, height: 900, deviceScaleFactor: 1},
];
const problems = [];
const b = await puppeteer.launch({executablePath: '/usr/bin/brave', headless: 'new', args: ['--no-sandbox', '--force-color-profile=srgb']});

async function overflow(page, where) {
  const o = await page.evaluate(() => {
    const w = document.documentElement.clientWidth, bad = [];
    if (document.documentElement.scrollWidth > w + 1) bad.push('page ' + document.documentElement.scrollWidth + '>' + w);
    for (const e of document.querySelectorAll('main *')) {
      if (e.closest('.tablewrap') || !e.getClientRects().length) continue;
      const r = e.getBoundingClientRect();
      if (r.right > w + 1 && r.width > 0) bad.push((e.id || e.className || e.tagName) + ' right=' + Math.round(r.right));
    }
    return bad.slice(0, 5);
  });
  if (o.length) problems.push(`${where}: выходит за экран: ${o.join('; ')}`);
}

for (const v of VIEWS) for (const theme of ['dark', 'light']) {
  const ctx = await b.createBrowserContext();
  const page = await ctx.newPage();
  const tag = `${v.name}-${theme}`;
  page.on('console', m => { if (m.type() === 'error' && !/challenges\.cloudflare|cloudflareinsights|Private Access Token|preload/.test(m.text())) problems.push(`${tag}: console: ${m.text()}`); });
  page.on('pageerror', e => problems.push(`${tag}: pageerror: ${e.message}`));
  await page.setViewport(v);
  await page.emulateMediaFeatures([{name: 'prefers-color-scheme', value: theme}]);
  await page.goto(base + '/', {waitUntil: 'domcontentloaded'});
  if (v.name === '360' && theme === 'dark') { await new Promise(r => setTimeout(r, 400)); await page.screenshot({path: `${out}/gate-${tag}.png`}); }
  await page.waitForSelector('#intro:not([hidden])', {timeout: 30000});
  await page.waitForFunction(() => document.getElementById('gate').hidden);
  await overflow(page, tag + ' intro');
  await page.screenshot({path: `${out}/intro-${tag}.png`, fullPage: true});
  await page.click('#start');
  await page.waitForSelector('#quiz:not([hidden])');
  // отвечаем «по модели» для случайной позиции, чтобы результат был не в центре
  const theta = {econ: .5, auth: -.4, cult: -.2, glob: .3};
  for (let i = 0; i < 60; i++) {
    if (await page.$('#result:not([hidden])')) break;
    const k = await page.evaluate(th => {
      const ax = document.getElementById('axisLabel').textContent;
      const map = {'Экономика': 'econ', 'Власть': 'auth', 'Культура': 'cult', 'Мир': 'glob'};
      return Math.floor((Math.sin(document.getElementById('statement').textContent.length * 7.3 + th[map[ax]] * 10) + 1) * 2.49);
    }, theta);
    if (i === 12) { await overflow(page, tag + ' quiz'); await page.screenshot({path: `${out}/quiz-${tag}.png`, fullPage: true}); }
    const before = await page.$eval('#counter', e => e.textContent);
    await page.click(`#answers button:nth-child(${k + 1})`);
    await page.waitForFunction(b => document.getElementById('counter').textContent !== b || !document.getElementById('result').hidden, {}, before);
  }
  await page.waitForSelector('#result:not([hidden])');
  await new Promise(r => setTimeout(r, 1300));
  await overflow(page, tag + ' result');
  await page.screenshot({path: `${out}/result-${tag}.png`, fullPage: true});
  // все ответы и завершение дошли до сервера
  await page.waitForFunction(() => Object.keys(localStorage).some(k => k.startsWith('polit-v1:') && JSON.parse(localStorage[k]).queue.length === 0), {timeout: 10000})
    .catch(() => problems.push(`${tag}: очередь отправки не опустела`));
  const me = await page.evaluate(() => fetch('/api/me').then(r => r.json()));
  if (!me.finished) problems.push(`${tag}: сервер не получил завершение: ${JSON.stringify(me)}`);

  // статистика
  const [user, pass] = cred.split(':');
  await page.authenticate({username: user, password: pass});
  await page.goto(base + '/stats/?days=0', {waitUntil: 'networkidle0'});
  await page.waitForFunction(() => document.querySelectorAll('#items tbody tr').length > 0, {timeout: 15000});
  await overflow(page, tag + ' stats');
  await page.screenshot({path: `${out}/stats-${tag}.png`, fullPage: true});
  if (v.name === '1280' && theme === 'dark') {
    await page.click('#items tbody tr');
    await page.waitForFunction(() => document.querySelectorAll('#cardBody .grow').length === 3);
    await page.screenshot({path: `${out}/stats-card-${tag}.png`});
  }
  await ctx.close();
}
await b.close();
console.log(problems.length ? 'ЗАМЕЧАНИЯ:\n' + problems.join('\n') : 'OK: замечаний нет');
process.exit(problems.length ? 1 : 0);
