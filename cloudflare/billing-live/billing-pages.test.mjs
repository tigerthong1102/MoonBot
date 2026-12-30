import {test} from 'node:test';
import {build} from 'esbuild';
import {strict as assert} from 'node:assert';
const {outputFiles}=await build({entryPoints:[import.meta.dirname+'/entry.mjs'],bundle:true,write:false,format:'esm',platform:'browser'});
const entry=(await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))).default;
const root='https://startupbot.ai/billing';
for (const lang of ['vi','en'])for (const path of ['','/acceptance','/credits/test-return']){
  test('Built entry '+lang+' '+(path||'/'), async()=>{
    const res=await entry.fetch(new Request(root+path,{headers:{'Accept-Language':lang}}),{});
    if(path==='/acceptance'){
      assert.equal(res.status,303);
      assert.equal(res.headers.get('location'),'https://app.startupbot.ai/#plan-updated');
      return;
    }
    assert.equal(res.status,200);
    const html=await res.text();
    assert.match(html,/12 (months|tháng)/);
    assert.doesNotMatch(html,/__name\(|bill@startupbot|dodo_live_|whsec_/);
    if(!path)assert.equal(html.split('<article>').length,7);
    if(!path){
      assert.doesNotMatch(html,/0,50 USD|0\.50 USD/);
      const nonce=html.match(/<script nonce="(.+?)">/)[1];
      assert.ok(res.headers.get('content-security-policy').includes('nonce-'+nonce));
      assert.doesNotThrow(()=>new Function(html.split('<script nonce="'+nonce+'">')[1].split('</script>')[0]));
    }
    if(path.endsWith('test-return'))assert.doesNotMatch(html,/0,50 USD|<button|<form/);
  });
}

test('hosted billing keeps the control tab for plans when invoices and orders leave the origin',async()=>{
  const res=await entry.fetch(new Request(root+'?lang=en&entry=web'),{});
  const html=await res.text();
  for (const id of ['invoiceLink','continue']) {
    const tag=html.match(new RegExp('<a [^>]+id="'+id+'"[^>]*>'))?.[0];
    assert.match(tag,/target="_blank" rel="noopener noreferrer"/);
  }
  assert.doesNotMatch(html,/By invitation|0\.50 USD/);
  assert.match(html,/id="extraCredit"/);
  assert.match(html,/data-price="5000"/);
});
