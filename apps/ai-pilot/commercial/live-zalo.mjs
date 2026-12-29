import { closeSync, constants, lstatSync, openSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Ledger, Fault } from "../ledger.mjs";
import { open, seal } from "../mobile-sessions.mjs";
import { shopSettings } from "./zalo-shop-settings.mjs";
import { requireState as check } from "./periods.mjs";

const invalid="live_zalo_configuration";
export function liveZalo(env) {
  if(env.STARTUPBOT_LIVE_ZALO===undefined || env.STARTUPBOT_LIVE_ZALO==="0")return;
  const dir=env.STARTUPBOT_LIVE_ZALO_DIR;
  check(env.STARTUPBOT_LIVE_ZALO==="1" && env.STARTUPBOT_ZALO_OFFICIAL_PILOT==="1" &&
    env.STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT==="1" && dir && isAbsolute(dir),invalid);
  const shop=shopSettings(env);
  check(shop && (shop.selfServiceLimit || shop.shops.length) && !shop.shops.some(c=>c.qrAllowed) &&
    shop.key.toString("base64")===env.STARTUPBOT_ZALO_STORE_KEY &&
    !shop.key.equals(Buffer.from(env.STARTUPBOT_AI_ENCRYPTION_KEY || "","base64")),invalid);
  return {dir,shop};
}

function privatePath(file,folder) {
  const stat=lstatSync(file);
  check((folder ? stat.isDirectory() : stat.isFile() && stat.nlink===1) &&
    typeof process.getuid==="function" && stat.uid===process.getuid() &&
    !(stat.mode & 0o077) && realpathSync(file)===file,invalid);
}

// Only one process may own the outbox. Claim it before recovering interrupted sends.
// Do not reuse the payment database, customer sessions, or a different identity issuer.
export function liveShopLedger({accountOrigin,mobileOrigin,zalo:{dir,shop}}) {
  privatePath(dir,true);
  const file=join(dir,"zalo.sqlite");
  try {
    closeSync(openSync(file,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600));
  } catch(e){if(e.code!=="EEXIST")throw e;}
  privatePath(file,false);
  for(const ext of ["-wal","-shm","-journal"]) {
    try {privatePath(file+ext,false);} catch(e){if(e.code!=="ENOENT")throw e;}
  }
  const ledger=new Ledger(file);
  try {
    const {db}=ledger;
    db.exec("PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL;");
    ledger.tx(()=>{
      // Reserved parent for unused OPC foreign keys. Authentication stays in RAM.
      db.exec("CREATE TABLE IF NOT EXISTS mobile_sessions(handle TEXT PRIMARY KEY CHECK(0))");
      const context=JSON.stringify(["zalo-v1",accountOrigin,mobileOrigin]);
      const bound=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_binding'").get();
      if(bound) {
        const row=db.prepare("SELECT value FROM zalo_binding WHERE id=1").get();
        check(row && open(shop.key,context,row.value)==="startupbot-zalo",invalid);
      } else {
        check(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='zalo_shops'").get(),invalid);
        db.exec("CREATE TABLE zalo_binding(id INTEGER PRIMARY KEY CHECK(id=1),value BLOB NOT NULL)");
        db.prepare("INSERT INTO zalo_binding VALUES (1,?)").run(seal(shop.key,context,"startupbot-zalo"));
      }
    });
    return ledger;
  } catch {ledger.db.close();throw new Fault(409,invalid);}
}

export function botRequests(http) {
  return (raw,init)=>{
    const url=new URL(raw);
    if(url.origin!=="https://bot-api.zaloplatforms.com" || url.search || url.hash || url.username || url.password ||
        init?.method!=="POST" || init.redirect!=="error" ||
        !/^\/bot[^/]+\/(getMe|getWebhookInfo|setWebhook|testWebhook|deleteWebhook|sendMessage|sendPhoto)$/.test(url.pathname))
      throw new Fault(403,"forbidden");
    return http(raw,init);
  };
}
