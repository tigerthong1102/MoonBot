import { handoffStore, scheduleMonthly } from './native-handoff.mjs';
import { replyInfo, streamFailure } from '../../apps/ai-pilot/commercial/pass-chat.mjs';
import { DurableObject } from 'cloudflare:workers';
import { Ledger } from '../../apps/ai-pilot/ledger.mjs';
import { monthlyService } from './monthly-core.mjs';

class DurableLedger extends Ledger {
  tx(fn) { return this.db.tx(fn); }
}

export class Monthly extends DurableObject {
  #service;
  #wake = async when => {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > when) await this.ctx.storage.setAlarm(when);
  };
  #load() {
    // No per-buyer instances: splitting this authority would double count the same money.
    if (!this.ctx.id.equals(this.env.MONTHLY.idFromName('monthly-v1'))) throw Error('monthly_binding');
    return this.#service ??= monthlyService(new DurableLedger(this.ctx.storage),this.env,this.#wake,
      undefined,task=>this.ctx.waitUntil(task));
  }
  #links() {
    if (!this.ctx.id.equals(this.env.MONTHLY.idFromName('monthly-v1'))) throw Error('monthly_binding');
    return handoffStore(this.ctx.storage,this.env.SEAL);
  }
  async issueLink(key,grant) {
    const now = Date.now();
    const issued = this.#links().issue(key,grant,now);
    if (issued) await this.#wake(now+60000);
    return issued;
  }
  async swapLink(key,session) { return this.#links().exchange(key,session,Date.now()); }
  async readLink(key) { return this.#links().read(key,Date.now()); }
  async checkout(user,planId,terms) { return (await this.#load()).checkout(user,planId,terms); }
  async creditStatus(user,cents) { return (await this.#load()).creditStatus(user,cents); }
  async creditCheckout(user,input) { return (await this.#load()).creditCheckout(user,input); }
  async manage(user,input) { return (await this.#load()).manage(user,input); }
  async status(user,planId,allowSwitch=false,withReceipt=false) { return (await this.#load()).status(user,planId,allowSwitch,withReceipt); }
  async invoiceGate(scope,token,release=false,seconds=0){
    if(!/^[a-f0-9]{64}$/.test(scope)||!/^[a-f0-9-]{36}$/.test(token))throw Error('scope');
    const key='invoice:'+scope,now=Date.now();
    return this.ctx.storage.transactionSync(()=>{
      const sql=this.ctx.storage.sql;
      sql.exec('CREATE TABLE IF NOT EXISTS invoice_wait (scope TEXT PRIMARY KEY, token TEXT, untilMs INTEGER)');
      const prior=sql.exec('SELECT token,untilMs FROM invoice_wait WHERE scope=?',key).toArray()[0];
      if(release){
        if(prior?.token===token){
          if(seconds>0)sql.exec('UPDATE invoice_wait SET untilMs=? WHERE scope=?',now+seconds*1000,key);
          else sql.exec('DELETE FROM invoice_wait WHERE scope=?',key);
        }
        return 0;
      }
      if(prior?.untilMs>now)return Math.ceil((prior.untilMs-now)/1000);
      sql.exec('DELETE FROM invoice_wait WHERE untilMs<=?',now);
      sql.exec('INSERT INTO invoice_wait VALUES(?,?,?)',key,token,now+65000);
      return 0;
    });
  }
  async receipt(user) { return (await this.#load()).receipt(user); }
  async hook(bytes,headers) { return (await this.#load()).hook(bytes,headers); }
  async draft(user,input) {
    const service = await this.#load();
    if (input?.stream !== true) return service.draft(user,input);
    const {readable,writable} = new TransformStream();
    const writer = writable.getWriter(), encoder = new TextEncoder();
    let disconnected = false;
    function send(item) {
      if (!disconnected) writer.write(encoder.encode(JSON.stringify(item)+'\n')).catch(() => { disconnected = true; });
    }
    const pending = service.draft(user,input,text => send({text}))
      .then(result => send({done:true,settling:result.settling,...replyInfo(result)}))
      .catch(error => send(streamFailure(error)))
      .finally(() => writer.close().catch(() => {}));
    this.ctx.waitUntil(pending);
    return new Response(readable,{headers:{'Content-Type':'application/x-ndjson; charset=utf-8',
      'Cache-Control':'private, no-store, no-transform','X-Content-Type-Options':'nosniff'}});
  }
  async alarm() {
    return scheduleMonthly(this.ctx.storage,
      async () => (await this.#load()).tick(),
      now => this.#links().clean(now));
  }
}
