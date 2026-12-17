// Контраст токенов web/styles.css (WCAG 2.1) в тёмной и светлой темах:
// текст (--text, --muted) ≥ 4.5:1 на --bg/--surface/--surface-2; текст на кнопке ≥ 4.5:1;
// цвета осей и шкалы ответов — метки и графики, не текст — ≥ 3:1 к --surface (WCAG 1.4.11).
// Запуск: node tests/contrast.mjs
import fs from 'node:fs';
const css = fs.readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
const full = h => h.length === 4 ? '#' + [...h.slice(1)].map(c => c + c).join('') : h;
const vars = block => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6}|#[0-9a-f]{3})\b/gi)].map(m => [m[1], full(m[2])]));
const dark = vars(css.slice(css.indexOf(':root{'), css.indexOf('}', css.indexOf(':root{'))));
const lb = css.indexOf('@media (prefers-color-scheme: light)');
const light = {...dark, ...vars(css.slice(lb, css.indexOf('\n}', lb)))};
const lum = hex => {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
let fail = 0;
for (const [theme, t] of [['тёмная', dark], ['светлая', light]]) {
  const checks = [];
  for (const fg of ['text', 'muted']) for (const bg of ['bg', 'surface', 'surface-2']) checks.push([fg, bg, 4.5]);
  checks.push(['on-accent', 'accent', 4.5], ['accent', 'surface', 3], ['err', 'surface', 4.5], ['warn', 'surface', 4.5]);
  for (const fg of ['econ', 'auth', 'cult', 'glob', 'agree', 'disagree']) checks.push([fg, 'surface', 3]);
  console.log(`\n${theme} тема`);
  for (const [fg, bg, min] of checks) {
    const r = ratio(t[fg], t[bg]);
    const ok = r >= min;
    if (!ok) fail++;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} --${fg} на --${bg}: ${r.toFixed(2)}:1 (нужно ≥ ${min})`);
  }
}
console.log(fail ? `\n${fail} нарушений` : '\nвсе проверки пройдены');
process.exit(fail ? 1 : 0);
