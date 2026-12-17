// Однократно: банк вопросов и идеологии из исходника -> web/bank.json, web/ideologies.json со стабильными ID.
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../source-original.html', import.meta.url), 'utf8');
const grab = (start, end) => { const i = src.indexOf(start); return src.slice(i + start.length - 1, src.indexOf(end, i) + end.length - 1); };
const BANK = Function('return ' + grab('const BANK={', '\n};'))();
const IDEOLOGIES = Function('return ' + grab('const IDEOLOGIES=[', '\n];'))();
const IDS = {
  econ: 'market-efficient state-strategic tax-rich-higher tax-rich-half free-health-edu less-intervention unions-power inequality-natural min-living privatization abolish-private no-min-wage private-pension small-biz-less-checks regulate-corps planning tax-theft price-control no-bailout basic-income paid-medicine worker-shares',
  auth: 'strong-leader offensive-speech read-messages self-ownership decriminalize-drugs order-over-rights fair-elections block-sites peaceful-protest harsh-punishment independent-media crisis-limits police-powers face-recognition anonymous-internet no-censorship one-party no-state gun-rights death-penalty independent-courts mandatory-service',
  cult: 'family-values same-sex-marriage more-religion revise-customs abortion-choice school-tradition gender-roles shocking-art youth-abandon church-state diversity large-families religious-law gender-self-id respect-elders sex-education harder-divorce restrict-explicit euthanasia drop-tradition believers-feelings cohabitation',
  glob: 'intl-orgs own-production free-trade limit-immigration national-first climate-sovereignty protect-culture free-movement strong-army fewer-borders foreign-ownership academic-exchange negotiate media-quotas intl-courts self-sufficiency aid-poor assimilation no-alliances open-internet currency-union dual-citizenship',
};
const items = [];
for (const a of Object.keys(BANK)) {
  const ids = IDS[a].split(' ');
  if (ids.length !== BANK[a].length) throw new Error(a + ': ' + ids.length + ' ids vs ' + BANK[a].length);
  BANK[a].forEach(([t, d, th], i) => items.push({ id: a + '-' + ids[i], axis: a, t, d, th }));
}
if (new Set(items.map(i => i.id)).size !== items.length) throw new Error('duplicate id');
const out = { version: 1, items };
fs.writeFileSync(new URL('../web/bank.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
fs.writeFileSync(new URL('../web/ideologies.json', import.meta.url), JSON.stringify(IDEOLOGIES.map(({ n, v, t }) => ({ n, v, t })), null, 1) + '\n');
console.log(items.length, 'items,', IDEOLOGIES.length, 'ideologies');
