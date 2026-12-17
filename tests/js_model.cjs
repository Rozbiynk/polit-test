// Прогон JS-модели (web/model.js) для tests/test_model.py: на вход (stdin) — наборы ответов {item_id: value},
// на выход — путь адаптивного теста и итоговые оценки по каждому набору.
const fs = require('fs'), path = require('path');
const M = require('../web/model.js');
const web = p => JSON.parse(fs.readFileSync(path.join(__dirname, '../web', p), 'utf8'));
const m = M.create(web('bank.json'), web('ideologies.json'));
const cases = JSON.parse(fs.readFileSync(0, 'utf8'));
const out = cases.map(({answers, stop}) => {
  const log = [];
  for (let it; log.length < (stop || 99) && (it = m.nextItem(log));) log.push({id: it.id, v: answers[it.id]});
  const st = m.state(log);
  return {
    log: log.map(l => l.id),
    axes: Object.fromEntries(M.AX.map(a => [a, {mean: st[a].mean, sd: st[a].sd, n: st[a].n}])),
    top: m.ranked(st).map(r => r.n),
    tensions: m.tensions(log, st).map(t => t.it.id),
    early: m.nextItem(log) !== null,
  };
});
process.stdout.write(JSON.stringify(out));
