// This adapter runs inside the local process. It has no HTTP handler. The
// browser can never provide SQL, a database ID, an endpoint or a CF token.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import config from "../wrangler.json" with {type:"json"};

const wrangler=fileURLToPath(new URL("../../control-plane/node_modules/.bin/wrangler",import.meta.url));
const db=config.d1_databases.find(entry=>entry.binding==="DB");
const endpoint="https://api.cloudflare.com/client/v4/accounts/";
const directory=fileURLToPath(new URL(".",import.meta.url));

function credential() {
  const {token}=JSON.parse(execFileSync(wrangler,["auth","token","--json","--profile","startupbot-site"],{
    cwd:directory,timeout:15000,stdio:["ignore","pipe","ignore"],
    env:{HOME:process.env.HOME,PATH:process.env.PATH,WRANGLER_WRITE_LOGS:"false",WRANGLER_SEND_METRICS:"false"},
  }));
  if (!token) throw Error("Wrangler sign-in required");
  return token;
}

export function database() {
  let token;
  const statements=new WeakMap();
  async function batch(list) {
    const batch=list.map(item=>statements.get(item));
    if (!batch.length || batch.some(item=>!item)) throw Error("Unknown statement");
    token ??= credential();
    const result=await fetch(endpoint+config.account_id+"/d1/database/"+db.database_id+"/query",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
      body:JSON.stringify({batch}),
    });
    if (!result.ok) throw Error("Database unavailable");
    const data=await result.json();
    if (!data.success || data.result?.length!==list.length || data.result.some(r=>!r.success || !Array.isArray(r.results)))
      throw Error("Database query failed");
    return data.result;
  }
  function prepare(sql,params=[]) {
    const statement={
      bind(...values) {
        if (values.some(x=>x!==null && typeof x!=="string" && !Number.isSafeInteger(x))) throw Error("Invalid binding");
        return prepare(sql,values);
      },
      async all(){ return (await batch([statement]))[0]; },
      async first(){ return (await statement.all()).results[0] ?? null; },
      run(){ return statement.all(); },
    };
    statements.set(statement,{sql,params});
    return statement;
  }
  return {prepare,batch};
}
