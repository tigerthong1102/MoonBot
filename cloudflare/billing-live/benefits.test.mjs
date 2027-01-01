import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import registry from '../../shared/localization/registry.json' with {type:'json'};
import labels from './catalog-copy.json' with {type:'json'};
import messages from './benefits.json' with {type:'json'};
import {benefitsLocale, upcomingPlan} from './benefits.mjs';
import page from './page.mjs';

const resolve = createRequire(import.meta.url).resolve;
const {Window} = await import(pathToFileURL(resolve('happy-dom',{paths:[process.env.BILLING_DOM_MODULES || process.cwd()]})));
const root = 'https://app.startupbot.ai/billing';
async function markup(url, language = '') {
  const res = await page.fetch(new Request(url, {headers:{'Accept-Language':language}}));
  assert.equal(res.status,200);
  return res.text();
}

test('the selected catalog locale determines the checkout language even when the browser prefers another one', async () => {
  for(const [tag,browser,expected] of [['vi-VN','en-US','vi'],['fr','vi-VN','en'],['vi','fr','vi']]){
    const html=await markup(root+'?lang='+tag,browser);
    assert.ok(html.includes('?lang='+expected+'&amp;plan=plus'),tag);
    assert.ok(html.includes('?lang='+expected+'&amp;view=credits'),tag);
  }
});

test('benefits.json renders all 69 billing languages with future benefits only on qualifying cards', async () => {
  assert.equal(Object.keys(messages).length,69);
  assert.equal(registry.length,69);
  assert.deepEqual(Object.keys(labels),registry.map(({id})=>id==='zh'?'zh-cn':id));
  const placeholders = s => (s.match(/\{[a-z]+\}/g) || []).sort();
  for (const {id,tag,dir} of registry) {
    const key = id === 'zh' ? 'zh-cn' : id;
    assert.equal(benefitsLocale(id),key);
    assert.equal(benefitsLocale(tag),key);
    const dict=labels[key];
    assert.deepEqual(Object.keys(dict).sort(),Object.keys(labels.en).sort(),key);
    for(const [field,value] of Object.entries(dict)) {
      assert.ok(value.trim().length>0 && !/[<>]/.test(value) && [...value].every(ch=>ch.charCodeAt(0)>=32),key+' '+field);
      assert.deepEqual(placeholders(value),placeholders(labels.en[field]),key+' '+field);
    }
    const response=await page.fetch(new Request(root+'?lang='+key));
    assert.equal(response.headers.get('content-language'),tag);
    const html=await response.text();
    assert.ok(html.includes('<html lang="'+tag+'" dir="'+dir+'">'),key);
    assert.ok(html.includes('>'+dict.title.replaceAll('&','&amp;').replaceAll('"','&quot;')+'<'),key);
    assert.ok(html.includes('aria-label="'+dict.language.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"'),key);
    assert.ok(!html.split('<script')[0].includes('undefined'),key);
    const cards=html.split('<article>').slice(1).map(part=>part.split('</article>')[0]);
    assert.equal(cards.length,6);
    assert.equal(messages[key].length,6);
    for (const card of cards) {
      const premium=Number(card.match(/data-price="(\d+)"/)[1])>=10000;
      assert.ok(card.includes('<div class="benefits" lang="'+tag+'" dir="'+dir+'">'),key);
      assert.equal(card.split('<li>').length-1,premium?5:3,key);
      assert.ok(card.indexOf('class="benefits"')>card.indexOf('class="btn choice'),key);
      for(const [i,word] of messages[key].entries()){
        const escaped=word.replaceAll('&','&amp;').replaceAll('"','&quot;');
        assert.ok(word);
        assert.equal(card.split('>'+escaped+'<').length-1,i<3||premium?1:0,key+' '+i);
      }
    }
    assert.ok(html.includes('value="'+key+'" selected>'),key);
    assert.equal(html.match(/<article>/g).length,6);
  }
});

test('each price tier reuses the matching Ken gallery image even when mobile reorders cards',async t=>{
  const mapping = {Starter:'mouse',Plus:'buffalo',Pro:'tiger',Super:'cat',Max:'dragon',Ultra:'snake'};
  const gallery = 'https://app.startupbot.ai/animals/';
  for (const width of [390,1366]) {
    const {d}=await openPage(t,'?lang=vi',width);
    const cards=[...d.querySelectorAll('article')];
    const names=Object.keys(mapping);
    assert.deepEqual(cards.map(card=>card.querySelector('h2').textContent.trim()),
      width===390?names:[...names.slice(3),...names.slice(0,3)]);
    for(const card of cards) {
      const name=card.querySelector('h2').textContent.trim();
      const image=card.querySelector('h2 img.ken');
      const file='animal-'+mapping[name]+'.png';
      assert.equal(image.getAttribute('data-src'),gallery+file);
      assert.equal(image.getAttribute('alt'),'');
      assert.equal(readFileSync(new URL('../../public/animals/'+file,import.meta.url)).toString('hex',0,8),'89504e470d0a1a0a');
      assert.equal(new URL(card.querySelector('.choice').href).searchParams.get('plan'),name.toLowerCase());
    }
  }
});

test('switching catalog language while viewing invoices stays in billing',async t=>{
  const {w,d,navigations}=await openPage(t,'?lang=fr&entry=web#billing');
  const picker=d.querySelector('#benefitLanguage');
  assert.equal(picker.closest('[hidden]'),null);
  picker.value='zh-cn';
  picker.dispatchEvent(new w.Event('change'));
  assert.deepEqual(navigations,[root+'?lang=zh-cn&entry=web#billing']);
});

test('explicit choices win, locale aliases and browser preferences can select the benefits independently', async () => {
  assert.equal(benefitsLocale('vi','es-ES'),'vi');
  assert.equal(benefitsLocale('zh-Hant-HK'),'zh-tw');
  assert.equal(benefitsLocale('zh_Hans_CN'),'zh-cn');
  assert.equal(benefitsLocale('pt-BR'),'pt-br');
  assert.equal(benefitsLocale(null,'zh-HK;q=0.5, ja-JP;q=0.8, vi;q=0'),'ja');
  assert.equal(benefitsLocale('unknown','en;q=0, de-DE;q=0.6, ru;q=0.5'),'de');
  assert.equal(benefitsLocale('constructor','zu;q=0'),'en');
  const html = await markup(root+'?lang=bad','fr-CA, en;q=0.5');
  assert.ok(html.includes(messages.fr[1]));
  assert.match(html,/<html lang="fr" dir="ltr">/);
});

async function openPage(t, path, width=360) {
  const url = root + path;
  const w = new Window({url, width, height:740,settings:{
    disableJavaScriptEvaluation:true, disableJavaScriptFileLoading:true,
    disableCSSFileLoading:true,disableIframePageLoading:true,disableComputedStyleRendering:true,
  }});
  t.after(()=>w.happyDOM.close());
  const html = await markup(url);
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  const d = w.document;
  d.write(html.replaceAll('src=', 'data-src=').replace(/<link rel="icon"[^>]+>|<script[^>]*>[\s\S]*?<\/script>/g,''));
  const navigations = [];
  const location = new URL(url);
  location.replace = href => navigations.push(new URL(href,url).href);
  const start = new Function('document','window','location','localStorage','matchMedia','addEventListener','history',script);
  start(d,w,location,w.localStorage,w.matchMedia.bind(w),w.addEventListener.bind(w),w.history);
  return {w,d,navigations};
}

test('each plan has a direct purchase link, comparison, unique descriptions and correct future benefits',async t=>{
  assert.equal(upcomingPlan({cents:9999}),false);
  assert.equal(upcomingPlan({cents:10000}),true);
  const {d} = await openPage(t,'?lang=en&entry=web#plans',1366);
  assert.deepEqual(Array.from(d.querySelectorAll('article h2'), h => h.textContent.trim()),
    ['Super','Max','Ultra','Starter','Plus','Pro']);
  assert.equal(d.querySelectorAll('.benefits').length,6);
  assert.equal(d.querySelectorAll('.upcoming').length,3);
  for(const card of d.querySelectorAll('article')){
    const link=card.querySelector('a.choice');
    const id=card.querySelector('h2').textContent.trim().toLowerCase();
    assert.equal(link.href,root+'?lang=en&plan='+id+'&entry=web');
    assert.equal(card.querySelectorAll('.benefits>ul li svg[aria-hidden="true"]').length,3);
    assert.equal(!!card.querySelector('.upcoming'), Number(card.querySelector('b').dataset.price)>=10000);
    for(const desc of link.getAttribute('aria-describedby').split(' ')) assert.ok(card.querySelector('#'+desc));
  }
  d.querySelector('.compareAction').click();
  const ids=Array.from(d.querySelectorAll('[id]'),x=>x.id);
  assert.equal(new Set(ids).size,ids.length);
  assert.ok(d.querySelector('.catalogTools a[href="#credits"]'));
  assert.ok(d.querySelector('footer a[href$="/terms/"]'));
  assert.doesNotMatch(d.body.innerText,/Not yet available|Cancellation policy/);
  const invoice=d.querySelector('details.invoice-help');
  assert.match(invoice.textContent,/Business invoice/);
  assert.match(invoice.querySelector('details').textContent,/EIN/);
  const renewal=Array.from(d.querySelectorAll('details')).find(item=>
    item.querySelector('summary')?.textContent==='Renewal and cancellation');
  assert.match(renewal.textContent,/Monthly subscriptions renew automatically until you cancel/);
});

for (const [lang,entry] of [['vi',''],['en','&entry=web']]) {
  test('credit entry via catalog, billing and direct hash: '+lang+entry, async t=>{
    const base = '?lang='+lang+entry;
    const expected = root+'?lang='+lang+'&view=credits'+entry;
    const {w,d,navigations} = await openPage(t,base+'#billing');
    const buy = d.querySelector('#extraCredit a');
    assert.equal(buy.href,expected);
    assert.equal(buy.textContent,lang==='vi'?'Mua Startup AI Credit':'Buy Startup AI Credit');
    assert.match(d.querySelector('#extraCredit').textContent,lang==='vi'?/Từ \$10/:/From \$10/);
    assert.equal(d.querySelector('#account').hidden,false);
    assert.equal(d.querySelectorAll('a[href*="view=credits"]').length,1);
    assert.equal(buy.closest('details,[hidden]'),null);
    assert.deepEqual(navigations,[]);
    const direct = await openPage(t,base+'#credits');
    assert.deepEqual(direct.navigations,[expected]);
    if (entry) {
      const data={type:'startupbot-billing-section',section:'#credits',lang:'vi'};
      w.dispatchEvent(new w.MessageEvent('message',{origin:'https://example.org',data}));
      assert.deepEqual(navigations,[]);
      w.dispatchEvent(new w.MessageEvent('message',{origin:'https://app.startupbot.ai',data}));
      assert.deepEqual(navigations,[root+'?lang=vi&view=credits&entry=web']);
    }
  });
}

test('the benefits picker preserves the web entry and checkout only receives its supported language',async t=>{
  const {w,d,navigations} = await openPage(t,'?lang=ar&entry=web#plans');
  assert.deepEqual(Array.from(d.querySelectorAll('article h2'), h => h.textContent.trim()),
    ['Starter','Plus','Pro','Super','Max','Ultra']);
  const picker = d.querySelector('#benefitLanguage');
  assert.equal(picker.options.length,69);
  // happy-dom selects the second option when parsing a later selected attribute.
  assert.deepEqual(Array.from(picker.querySelectorAll('option[selected]'), o => o.value), ['ar']);
  assert.equal(d.querySelector('.benefits').dir,'rtl');
  assert.equal(d.querySelector('#buyCredit').closest('details,[hidden]'),null);
  const compare=d.querySelectorAll('article button.compareAction')[1];
  assert.equal(compare.getAttribute('aria-label'),labels.ar.compare.replace('{plan}','Plus'));
  compare.click();
  assert.equal(d.querySelector('#continue').href,root+'?lang=en&plan=plus&entry=web');
  d.querySelector('.close').click();
  picker.value='fr';
  assert.equal(picker.value,'fr');
  picker.dispatchEvent(new w.Event('change'));
  assert.deepEqual(navigations,[root+'?lang=fr&entry=web#plans']);
});

test('only the app catalog permits same-origin current-plan reads',async()=>{
  for(const host of ['app.startupbot.ai','startupbot.ai','billing.startupbot.ai']){
    const response=await page.fetch(new Request('https://'+host+'/billing'));
    const policy=response.headers.get('content-security-policy');
    assert.match(policy,/img-src https:\/\/startupbot\.ai https:\/\/app\.startupbot\.ai\/animals\/;/);
    assert.match(policy,/default-src 'none'/);
    const connect=policy.split(';').map(x=>x.trim()).filter(x=>x.startsWith('connect-src'));
    assert.deepEqual(connect,host==='app.startupbot.ai'?["connect-src 'self'"]:[]);
    assert.match(response.headers.get('cache-control'),/no-store/);
  }
});
