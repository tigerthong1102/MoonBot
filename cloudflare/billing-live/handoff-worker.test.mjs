import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {realpathSync} from 'node:fs';
import {build} from 'esbuild';
import {join} from 'node:path';

test('the app Worker exchanges a link once through the real billing binding and SQLite DO',async t=>{
  const wrangler=createRequire(import.meta.url).resolve('wrangler/package.json');
  const {Miniflare,convertV4MiniflareOptions=x=>x}=createRequire(realpathSync(wrangler))('miniflare');
  const bundle=async(contents,server=false)=>(await build({
    stdin:{resolveDir:import.meta.dirname,contents},write:false,bundle:true,format:'esm',
    platform:server?'node':'browser',external:['cloudflare:workers'],
    plugins:[{name:'durable-sql',setup(builder){
      builder.onResolve({filter:/^node:sqlite$/},()=>({path:join(import.meta.dirname,'sql.mjs')}));
    }}],
  })).outputFiles[0].text;
  const app=await bundle(`
    import {appBilling} from '../browser-app/billing.mjs';
    export default {fetch(request,env) {
      const limit={limit:()=>({success:true})};
      if (new URL(request.url).origin==='https://billing.startupbot.ai')return env.NATIVE.fetch(request);
      return appBilling(request,{WEB_SECRET:env.WEB_SECRET,ACCOUNT_PLANS:env.ACCOUNT_PLANS,LOGIN:limit,MUTATE:limit});
    }};
  `);
  const billing=await bundle(`
    export {AccountPlans,default} from './production.mjs';
    import {Monthly as Base} from './monthly.mjs';
    export class Monthly extends Base {
      status(){return {eligible:true,ready:false,paid:false}}
      receipt(){return null}
    }
  `,true);
  const base={modules:true,compatibilityDate:'2026-08-11',outboundService:()=>{throw Error('No external requests')}};
  const mf=new Miniflare(convertV4MiniflareOptions({cf:false,ip:'127.0.0.1',workers:[
    {...base,name:'app',script:app,bindings:{WEB_SECRET:randomBytes(32).toString('base64')},
      serviceBindings:{NATIVE:'billing',ACCOUNT_PLANS:{name:'billing',entrypoint:'AccountPlans'}}},
    {...base,name:'billing',script:billing,compatibilityFlags:['nodejs_compat'],bindings:{
      SEAL:randomBytes(32).toString('base64'),MONTHLY_ENROLL:'open',PRIVATE_CONFIG:'{}',MONTHLY_CONFIG:'{}'},
      durableObjects:{MONTHLY:{className:'Monthly',useSQLite:true}},serviceBindings:{ACCOUNTS:'issuer'}},
    {...base,name:'issuer',script:`export default {fetch(req){
      if(req.headers.get('authorization')!=='Bearer qa-device-only')return new Response(null,{status:401});
      return Response.json({user:{id:'buyer',email:'buyer@example.test',emailVerified:true}});
    }};`},
  ]}));
  t.after(()=>mf.dispose());
  const origin='https://app.startupbot.ai';
  const post=(url,data,headers)=>mf.dispatchFetch(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)});
  const native=await post('https://billing.startupbot.ai/v1/plan/handoff',{target:'super',lang:'en'},{authorization:'Bearer qa-device-only'});
  assert.equal(native.status,200);
  const {code}=await native.json();
  assert.match(code,/^[0-9a-f]{64}$/);
  const redeem=()=>post(origin+'/billing/handoff',{code},{origin});
  const linked=await redeem();
  assert.equal(linked.status,200);
  const cookie=linked.headers.get('set-cookie').split(';')[0];
  const {path}=await linked.json();
  const flow=new URL(path,origin).searchParams.get('flow');
  assert.equal((await redeem()).status,401);
  const check=await post(origin+'/billing/native/session',{plan:'super'},{cookie,origin,'x-startupbot-session':flow});
  assert.equal(check.status,200);
  const quote=await check.json();
  assert.equal(quote.cents,10000);
  assert.equal(quote.email,'buyer@example.test');
  assert.equal(quote.canPay,true);
});
