import copy from './benefits.json' with { type: 'json' };
import registry from '../../shared/localization/registry.json' with { type: 'json' };

const languages = registry.map(({ id, tag, aliases, native, dir }) => ({
  key: id === 'zh' ? 'zh-cn' : id, tag, aliases: [id, tag, ...aliases], native, dir,
}));
const codes = new Map();
for (const { key, aliases } of languages) {
  for (const name of [key, ...aliases]) codes.set(name.toLowerCase(), key);
}

function supported(input) {
  if (typeof input !== 'string') return;
  let tag = input.trim().toLowerCase().replaceAll('_', '-');
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/.test(tag)) return;
  while (tag) {
    if (codes.has(tag)) return codes.get(tag);
    const i = tag.lastIndexOf('-');
    if (i < 0) return;
    tag = tag.slice(0, i);
  }
}

export function benefitsLocale(lang, acceptLanguage = '') {
  const explicit = supported(lang);
  if (explicit) return explicit;
  let best = 'en', weight = 0;
  for (const entry of (acceptLanguage || '').split(',')) {
    const [tag, ...params] = entry.split(';');
    const q = params.find(p => /^\s*q\s*=/i.test(p));
    const value = q ? Number(q.split('=')[1]) : 1;
    if (!(value > weight && value <= 1)) continue;
    const key = supported(tag);
    if (key) { best = key; weight = value; }
  }
  return best;
}

export function catalogLanguage(locale) {
  return languages.find(row => row.key === benefitsLocale(locale));
}

export const upcomingPlan = ({ cents }) => cents >= 10_000;

const symbols = {
  models: '<path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>',
  advanced: '<path d="m10 4 2.2 6.8L19 13l-6.8 2.2L10 22l-2.2-6.8L1 13l6.8-2.2zM19 2v6m-3-3h6"/>',
  smart: '<path d="M4 19 18 5M11 5h7v7M4 5l4 4m6 6 4 4m-5 0h5v-5"/>',
  business: '<rect x="2" y="7" width="20" height="14" rx="3"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M2 12q10 4 20 0M12 13v3"/>',
  cloud: '<path d="M7 19h10a5 5 0 1 0-.7-9.95A7 7 0 1 0 7 19Z"/>',
};

function feature(symbol, text) {
  return `<li><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${symbols[symbol]}</svg><span>${text}</span></li>`;
}

export function planBenefits(locale, label, escape) {
  const key = benefitsLocale(locale);
  const { tag, dir } = languages.find(row => row.key === key);
  const [models, advanced, smart, coming, business, cloud] = copy[key].map(escape);
  const options = languages.map(language =>
    '<option lang="' + language.tag + '" dir="' + language.dir + '" value="' + language.key + '"' +
    (language.key === key ? ' selected' : '') + '>' + escape(language.native) + '</option>').join('');
  const picker = `<select id="benefitLanguage" aria-label="${label}" title="${label}">${options}</select>`;
  const included = `<ul role="list">${feature('models',models)}${feature('advanced',advanced)}${feature('smart',smart)}</ul>`;
  const upcoming = `<div class="upcoming"><h3>${coming}</h3><ul role="list">${feature('business',business)}${feature('cloud',cloud)}</ul></div>`;
  const render = plan => `<div class="benefits" lang="${tag}" dir="${dir}">${included}${upcomingPlan(plan) ? upcoming : ''}</div>`;
  return { tag, dir, picker, render };
}

export const benefitsStyles = `
#benefitLanguage{font-size:14px;color:var(--accent);padding-inline:10px;max-width:100%;background:var(--panel);cursor:pointer}
.benefits{margin-top:6px;overflow-wrap:anywhere;font-size:14px;line-height:1.4}
.benefits ul{list-style:none;display:grid;margin:0;padding:0;gap:8px}
.benefits li span{text-wrap:pretty}
.benefits li{display:grid;grid-template-columns:18px minmax(0,1fr);gap:10px;align-items:start}
.benefits svg{width:18px;height:18px;color:var(--accent);margin-top:1px}
.upcoming{color:var(--quiet)}
.upcoming h3{display:flex;align-items:center;gap:10px;font-size:12px;font-weight:620;color:var(--accent);margin:12px 0 7px}
.upcoming h3::after{content:"";height:1px;background:var(--line);flex:1}
#extraCredit{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 0;border-block:1px solid var(--line)}
#extraCredit .btn{min-height:44px;padding-inline:20px;text-align:center}
#extraCredit strong{font-size:16px;color:var(--ink)}
@media(min-width:741px) and (max-height:860px){
 .benefits{margin-top:4px;font-size:13.5px;line-height:1.35}
 .benefits ul{gap:5px}
 .benefits li{gap:8px}
 .upcoming h3{margin:8px 0 5px}
}
@media(max-width:740px){
 #benefitLanguage{field-sizing:content;width:auto;min-width:min(108px,100%);font-size:16px;padding-inline:8px}
 #language{flex:none;max-width:100%;margin-inline-start:auto;padding:0}
 #extraCredit{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
 #extraCredit .btn{width:100%}
}
`;
