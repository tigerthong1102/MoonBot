import {layoutFields,blankLayout,original} from "./zalo-layout.js";
import {open,seal} from "./ledger-seal.mjs";
import {Fault} from "./fault.mjs";

// Fetch logo pixels only on demand, never on the live order feed.
export function layouts({ledger,settings},channels) {
  const {db}=ledger,key=settings.zaloShop.key;
  db.exec("CREATE TABLE IF NOT EXISTS zalo_layouts(owner TEXT NOT NULL,scope TEXT NOT NULL,kind TEXT NOT NULL,revision INTEGER NOT NULL,content BLOB,PRIMARY KEY(owner,scope,kind));"+
    "CREATE TRIGGER IF NOT EXISTS retire_zalo_layouts AFTER INSERT ON account_deletions BEGIN DELETE FROM zalo_layouts WHERE owner=NEW.owner; END;");
  return (owner,b)=>ledger.tx(()=>{
    const {kind}=b;
    const deny=()=>{throw new Fault(409,"layout_changed");};
    let scope;
    if(kind==="report"){
      scope=b.book??"*";
      if(typeof scope!=="string" || (scope!=="*" && !db.prepare("SELECT 1 FROM zalo_ledgers WHERE owner=? AND book=?").get(owner,scope)))deny();
    }else if(["sale","delivery"].includes(kind)){
      const channel=channels.get(b.slot);
      const row=channel?.enabled(owner) && channel.current(owner);
      if(!row || row.thread!==b.thread)deny();
      scope=row.data.ledgerId;
    }else deny();
    const ad=JSON.stringify(["zalo-layout-v1",owner,scope,kind]);
    const row=db.prepare("SELECT revision,content FROM zalo_layouts WHERE owner=? AND scope=? AND kind=?").get(owner,scope,kind);
    const revision=row?.revision??0;
    if(b.action==="readLayout")return {revision,layout:row?.content?JSON.parse(open(key,ad,row.content)):blankLayout()};
    if(b.action!=="saveLayout" || b.consent!==true || b.revision!==revision)deny();
    let layout;
    try {layout=layoutFields(b.layout);}catch{throw new Fault(400,"invalid_layout");}
    const content=original(layout)?null:seal(key,ad,JSON.stringify(layout));
    db.prepare("INSERT INTO zalo_layouts VALUES(?,?,?,?,?) ON CONFLICT(owner,scope,kind) DO UPDATE SET revision=excluded.revision,content=excluded.content")
      .run(owner,scope,kind,revision+1,content);
    return {revision:revision+1};
  });
}
