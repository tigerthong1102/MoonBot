import {createHash,randomBytes} from "node:crypto";
import {realpathSync,mkdtempSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const dir=mkdtempSync(join(realpathSync(tmpdir()),"zalo-acceptance-"));
const hex=bytes=>randomBytes(bytes).toString("hex");
const keys={},hashes={};
for(const name of ["publisher","web","desktop","iphone"]){
  keys[name]={auth:hex(32),key:hex(32)};
  hashes[name]=createHash("sha256").update(keys[name].auth).digest("hex");
}
const config={
  name:"startupbot-zalo-verify-"+hex(4),
  main:fileURLToPath(new URL("./edge.mjs",import.meta.url)),
  compatibility_date:"2026-04-01",compatibility_flags:["nodejs_compat"],
  workers_dev:true,preview_urls:false,observability:{enabled:false},
  durable_objects:{bindings:[{name:"REPLICAS",class_name:"Replicas"}]},
  migrations:[{tag:"v1",new_sqlite_classes:["Replicas"]}],
  vars:{UNTIL:String(Date.now()+2*3600000),HASHES:JSON.stringify(hashes)},
};
for(const [name,data] of [["private",keys],["wrangler",config]])
  writeFileSync(join(dir,name+".json"),JSON.stringify(data),{mode:0o600,flag:"wx"});
console.log(dir);
