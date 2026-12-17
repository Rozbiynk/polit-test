// Проверка истории результатов и восстановления экрана после обновления страницы (puppeteer-core + Brave).
// Запуск: NODE_PATH=/path/to/node_modules node tests/history_check.mjs http://127.0.0.1:8539 docs/shots
import {createRequire} from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const [base = 'http://127.0.0.1:8539', out = 'docs/shots'] = process.argv.slice(2);
fs.mkdirSync(out, {recursive: true});
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); };
const b = await puppeteer.launch({executablePath: '/usr/bin/brave', headless: 'new', args: ['--no-sandbox', '--force-color-profile=srgb']});
const page = await (await b.createBrowserContext()).newPage();
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
await page.setViewport({width: 360, height: 800, deviceScaleFactor: 3.5, isMobile: true, hasTouch: true});
const visible = id => page.$eval('#' + id, e => !e.hidden);
const ready = () => page.waitForFunction(() => document.getElementById('gate').hidden && ['intro', 'quiz', 'result'].some(s => !document.getElementById(s).hidden), {timeout: 30000});
const reload = async () => { await page.reload({waitUntil: 'domcontentloaded'}); await ready(); };
const meta = () => page.$eval('#resultMeta', e => e.textContent);
async function answerN(n, seed) {
  for (let i = 0; i < n; i++) {
    if (await visible('result')) return;
    const before = await page.$eval('#counter', e => e.textContent);
    const k = await page.evaluate(s => Math.floor((Math.sin(document.getElementById('statement').textContent.length * 7.3 + s) + 1) * 2.49), seed);
    await page.click(`#answers button:nth-child(${k + 1})`);
    await page.waitForFunction(b => document.getElementById('counter').textContent !== b || !document.getElementById('result').hidden, {}, before);
  }
}
const pasts = () => page.$$eval('#historyList .past', l => l.map(e => ({cur: e.hasAttribute('aria-current'), t: e.textContent})));

await page.goto(base + '/', {waitUntil: 'domcontentloaded'});
await ready();
check(await visible('intro'), 'первый заход: не вступление');
check(!(await visible('history')), 'первый заход: история видна, хотя пуста');
await page.click('#start');
await answerN(60, 1);
check(await visible('result'), 'первое прохождение не дошло до результата');
const meta1 = await meta();
check(/·/.test(meta1), 'в результате нет даты: ' + meta1);

await reload();
check(await visible('result'), 'после обновления страницы результат не открылся');
check(await meta() === meta1, 'после обновления другой результат');
let p = await pasts();
check(p.length === 1 && p[0].cur, 'после первого прохождения в истории не одна открытая запись: ' + JSON.stringify(p));

// второе прохождение: недопройденный тест после обновления продолжается с того же вопроса
await page.click('#restart2');
await page.waitForSelector('#quiz:not([hidden])');
check(!(await visible('history')), 'история видна во время теста');
await answerN(5, 4);
const counter = await page.$eval('#counter', e => e.textContent);
await reload();
check(await visible('quiz'), 'после обновления посреди теста — не вопрос');
check(await page.$eval('#counter', e => e.textContent) === counter, 'после обновления другой номер вопроса');
await answerN(60, 4);
await new Promise(r => setTimeout(r, 1300));
p = await pasts();
check(p.length === 2 && p[0].cur && !p[1].cur, 'после второго прохождения в истории не две записи с новой открытой: ' + JSON.stringify(p));
await page.screenshot({path: `${out}/history-360-dark.png`, fullPage: true});

// открыть прошлый результат
const meta2 = await meta();
await page.click('#historyList .past:nth-child(2)');
check(await meta() === meta1, 'прошлый результат не открылся');
p = await pasts();
check(!p[0].cur && p[1].cur, 'отметка открытой записи не переехала');
const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check(o <= 1, 'горизонтальная прокрутка: ' + o);

// очистка: двойное нажатие
await page.click('#clearHistory');
check((await pasts()).length === 2, 'история очистилась с первого нажатия');
await page.click('#clearHistory');
check(!(await visible('history')), 'история не очистилась');
await reload();
p = await pasts();
check(p.length === 1 && p[0].cur && (await meta()) === meta2, 'после очистки и обновления текущий результат не вернулся в историю: ' + JSON.stringify(p));

await page.emulateMediaFeatures([{name: 'prefers-color-scheme', value: 'light'}]);
await page.screenshot({path: `${out}/history-360-light.png`, fullPage: true});
await b.close();
console.log(problems.length ? 'ЗАМЕЧАНИЯ:\n' + problems.join('\n') : 'OK: замечаний нет');
process.exit(problems.length ? 1 : 0);
