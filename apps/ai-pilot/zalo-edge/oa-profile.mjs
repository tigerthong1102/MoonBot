import {randomUUID} from "node:crypto";
import {open,seal} from "../ledger-seal.mjs";
import {Fault} from "../fault.mjs";

// An OA access token authorizes the profile endpoint only here. It must never be
// passed to the Bot API, the shop inbox, the model or a client after submission.
export async function oaProfile({db,key,scope,provider,active},body){
  const {action,oaId,version}=body;
  const fail=()=>{throw new Fault(400,"invalid_request");};
  db.exec("CREATE TABLE IF NOT EXISTS oa_profiles(id TEXT PRIMARY KEY,version TEXT NOT NULL,vault BLOB NOT NULL)");
  const get=id=>db.prepare("SELECT * FROM oa_profiles WHERE id=?").get(id);
  const context=id=>JSON.stringify([scope,"oa-access-v1",id]);
  const decode=row=>JSON.parse(open(key,context(row.id),row.vault));
  const list=()=>({phase:"oa",profiles:db.prepare("SELECT * FROM oa_profiles ORDER BY rowid DESC").all().map(row=>{
    const {name,checked}=decode(row);
    return {oaId:row.id,version:row.version,name,checked};
  })});
  if(action==="oaList")return list();
  if(body.consent!==true||typeof oaId!=="string"||!/^\d{1,32}$/.test(oaId))fail();
  const existing=get(oaId);
  const current=row=>{if(row?.version!==version)throw new Fault(409,"shop_changed");};
  current(existing);
  if(action==="oaDisconnect"&&existing){
    db.prepare("DELETE FROM oa_profiles WHERE id=? AND version=?").run(oaId,version);
    return list();
  }
  if(action!=="oaConnect" && !(action==="oaRefresh"&&existing))fail();
  const token=action==="oaRefresh"?decode(existing).token:body.accessToken;
  if(typeof token!=="string"||!/^[\x21-\x7e]{1,4096}$/.test(token)||token.includes(":"))fail();
  const name=await readOa(provider,oaId,token);
  if(!await active())throw new Fault(403,"forbidden");
  current(get(oaId));
  const vault=seal(key,context(oaId),JSON.stringify({name,token,checked:Date.now()}));
  db.prepare("INSERT OR REPLACE INTO oa_profiles(id,version,vault) VALUES(?,?,?)").run(oaId,randomUUID(),vault);
  return list();
}

async function readOa(provider,oaId,token){
  const signal=AbortSignal.timeout(10000);
  let reader;
  try{
    const response=await provider("https://openapi.zalo.me/v2.0/oa/getoa",{
      method:"GET",headers:{access_token:token},redirect:"error",signal
    });
    reader=response.body?.getReader();
    if(!response.ok||!reader)throw Error();
    const decoder=new TextDecoder("utf-8",{fatal:true});
    let data="",size=0;
    for(;;){
      const part=await reader.read();
      if(part.done)break;
      if((size+=part.value.byteLength)>65536)throw Error();
      data+=decoder.decode(part.value,{stream:true});
    }
    const profile=JSON.parse(data+decoder.decode());
    const name=profile?.data?.name;
    if(profile.error!==0||profile.data?.oaid!==oaId||typeof name!=="string"||!name.trim()||
       name.length>256||name.includes(token))throw Error();
    return name.trim();
  }catch{
    throw new Fault(400,"oa_unverified");
  }finally{await reader?.cancel().catch(()=>{});}
}
