import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {realpathSync} from 'node:fs';
import {build} from 'esbuild';

test('app billing passes compressed JSON and invoice bytes through the Workers binding', async t => {
  const wrangler = createRequire(import.meta.url).resolve('wrangler/package.json');
  const {Miniflare,convertV4MiniflareOptions = x=>x} = createRequire(realpathSync(wrangler))('miniflare');
  const {outputFiles} = await build({
    stdin:{resolveDir:import.meta.dirname,contents:`
      import {vault} from '../browser-app/auth.mjs';
      import {appBilling} from '../browser-app/billing.mjs';
      import {searchPolicy} from '../browser-app/search.mjs';
      import {DurableObject} from 'cloudflare:workers';
      export class Binding extends DurableObject { exchange(){return true;} }
      export default {async fetch(request,env){
        const user={id:"buyer",email:"buyer@example.test",emailVerified:true};
        const result=await vault(env,request).set(new Response(),"__Host-sb-web",
          {id:"fixture",userId:user.id,token:"fixture"},300);
        const headers = new Headers(request.headers);
        headers.set("cookie",result.headers.get("set-cookie").split(";")[0]);
        headers.set("x-startupbot-session","fixture");
        const reply=await appBilling(new Request(request,{headers}),{
          WEB_SECRET:env.WEB_SECRET,ACCOUNT_PLANS:env.ACCOUNT_PLANS,
          MUTATE:{limit:()=>({success:true})},
          WORKSPACES:env.WORKSPACES,
          ACCOUNTS:{fetch:()=>Response.json({user})}
        });
        return searchPolicy(request,reply);
      }};
    `},write:false,bundle:true,format:'esm',platform:'browser',external:['cloudflare:workers'],
  });
  const base={modules:true,compatibilityDate:'2026-08-11',outboundService:()=>{throw Error('Unexpected network call')}};
  const mf=new Miniflare(convertV4MiniflareOptions({cf:false,ip:'127.0.0.1',workers:[
    {...base,name:'app',script:outputFiles[0].text,bindings:{WEB_SECRET:randomBytes(32).toString('base64')},
      durableObjects:{WORKSPACES:{className:'Binding',useSQLite:true}},
      serviceBindings:{ACCOUNT_PLANS:{name:'billing',entrypoint:'AccountPlans'}}},
    {...base,name:'billing',compatibilityFlags:['nodejs_compat'],script:`
      import {WorkerEntrypoint} from 'cloudflare:workers';
      export class AccountPlans extends WorkerEntrypoint {
        async customer(user,action,body,again){
          if(action==="invoice"&&(await again()).id===user.id)
            return new Response("%PDF-1.7\\nfixture\\n%%EOF",{headers:{"content-type":"application/pdf"}});
          if(action==="manage")return Response.json({error:"wait"},{status:429,headers:{"retry-after":"30"}});
          return Response.json({email:user.email,plan:body.plan,cents:5000,info:"a".repeat(180)},{headers:{"cache-control":"private, no-store"}});
        }
      }
    `},
  ]}));
  t.after(()=>mf.dispose());
  const origin='https://app.startupbot.ai';
  for(const encoding of ['gzip, deflate, br, zstd','gzip','identity']){
    const send=action=>mf.dispatchFetch(origin+'/billing/customer/'+action,{
      method:'POST',headers:{origin,'content-type':'application/json','accept-encoding':encoding},
      body:JSON.stringify({plan:'pro'}),
    });
    const s=await send('session');
    assert.equal(s.status,200);
    assert.deepEqual(await s.json(),{email:'buyer@example.test',plan:'pro',cents:5000,info:'a'.repeat(180)});
    const busy=await send('manage');
    assert.equal(busy.status,429);
    assert.equal(busy.headers.get('retry-after'),'30');
    assert.deepEqual(await busy.json(),{error:'wait'});
    const pdf=await send('invoice');
    assert.equal(pdf.headers.get('content-type'),'application/pdf');
    assert.equal(await pdf.text(),'%PDF-1.7\nfixture\n%%EOF');
  }
});
