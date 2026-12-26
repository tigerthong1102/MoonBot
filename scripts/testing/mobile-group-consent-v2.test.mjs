import {randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";
import {replyAccountTranscript} from "../../apps/ai-pilot/account-reply.mjs";

const version="group-managed-ai-v2",legacyPath="/api/account-group-consent";
const consentPath=g=>"/api/account-groups/"+g.id+"/consent";
async function signIn(f,owner){
  const email=owner+"@example.test";
  await f.call("/code",null,{email});
  const login=await f.call("/login",null,{client:"companion",email,otp:"12345678"});
  expect(login.status).toBe(200);return (await login.json()).token;
}
function request(f,token,path,body){
  return fetch(f.url+path,{method:body===undefined?"GET":"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
}
async function group(f,token,name="Research room"){
  const chief=(await (await request(f,token,"/api/bots")).json()).bots[0];
  const agent=(await (await request(f,token,"/api/account-agents",{name:"Research",requestId:randomUUID()})).json()).bot;
  const response=await request(f,token,"/api/account-groups",{name,memberIds:[chief.id,agent.id],defaultResponderId:agent.id,requestId:randomUUID()});
  expect(response.status).toBe(201);
  return {chief,agent,group:(await response.json()).group};
}
async function state(f,token,g){
  const r=await request(f,token,consentPath(g));expect(r.status).toBe(200);
  const current=await r.json();expect(current.groupId).toBe(g.id);return current;
}
function decide(f,token,owner,g,revision,accepted){
  return request(f,token,consentPath(g),{account:owner,version,revision,accepted});
}
async function accept(f,token,owner,g){
  const current=await state(f,token,g),r=await decide(f,token,owner,g,current.revision,true);
  expect(r.status).toBe(200);const next=await r.json();
  expect(next).toMatchObject({account:owner,groupId:g.id,version,accepted:true,grantId:expect.any(String)});
  return {snapshot:next,consent:{version,grantId:next.grantId}};
}
function send(f,token,g,text,consent,id=randomUUID(),responderId){
  return request(f,token,"/api/account-groups/"+g.id+"/messages",{threadId:g.threadId,text,sendId:id,...(responderId?{responderId}:{}),...(consent?{consent}:{})});
}
function balance(f,owner){return f.ledger.balances(owner).reduce((s,b)=>s+b.available,0)}
function turn(f,owner,id){return f.ledger.db.prepare("SELECT state FROM mobile_turns WHERE owner=? AND id=?").get(owner,id)}
function charge(f,owner,id){return f.ledger.db.prepare("SELECT state FROM requests WHERE owner=? AND id=?").get(owner,id)}
function retireIssuer(f,owner){for(const [bearer,user] of f.tokens)if(user.id===owner)f.tokens.delete(bearer)}
it("keeps Node account-workspace capability default off and metadata-only cannot grant or send",async()=>{
  const f=await startMobileFixture({accountWorkspaceMetadataPreview:undefined,accountWorkspaceConversationEnabled:undefined});
  try{
    delete f.settings.accountWorkspaceMetadataPreview;delete f.settings.accountWorkspaceConversationEnabled;
    await f.reopen();
    const owner="group-disabled",token=await signIn(f,owner);
    for(const path of ["/api/account-agents","/api/account-groups",legacyPath,consentPath({id:randomUUID()})])
      expect((await request(f,token,path)).status).toBe(404);
    expect((await request(f,token,consentPath({id:randomUUID()}),{account:owner,version,revision:randomUUID(),accepted:true})).status).toBe(404);
    expect((await request(f,token,"/api/bots")).status).toBe(200);
    f.settings.accountWorkspaceMetadataPreview=true;
    await f.reopen();
    const g=await group(f,token);
    const agents=await (await request(f,token,"/api/account-agents")).json();
    expect(agents).toMatchObject({groupConversationSupported:false,durableGroupTurnState:false});
    expect(agents).not.toHaveProperty("groupConsentVersion");
    expect(g.group).toMatchObject({conversationSupported:false,durableGroupTurnState:false});
    expect(agents).not.toHaveProperty("groupConsentScope");
    expect((await request(f,token,consentPath(g.group))).status).toBe(404);
    expect((await request(f,token,consentPath(g.group),{account:owner,version,revision:randomUUID(),accepted:true})).status).toBe(404);
    expect((await send(f,token,g.group,"Never send",null)).status).toBe(404);
    for (const suffix of ["messages", "export?format=markdown", "export?format=json"]) {
      expect((await request(f,token,"/api/account-groups/"+g.group.id+"/"+suffix)).status).toBe(404);
    }
    expect(f.behavior.keyCalls).toBe(0);expect(f.generations).toHaveLength(0);
  }finally{await f.close()}
});
it("CAS decline wins delayed accept, stale revocation cannot rotate grant, and no management-only group provisioning",async()=>{
  const f=await startMobileFixture(),owner="group-consent-owner";
  try{
    const token=await signIn(f,owner),foreign=await signIn(f,"group-consent-other"),second=await signIn(f,owner);
    f.grant(owner);
    const {group:otherRoom}=await group(f,foreign);
    const {group:g}=await group(f,token),original=await state(f,token,g),foreignState=await state(f,foreign,otherRoom),secondState=await state(f,second,g);
    expect(g).toMatchObject({conversationSupported:true,durableGroupTurnState:true,groupConsentVersion:version,groupConsentScope:"group"});
    expect(original).toMatchObject({account:owner,version,accepted:false});
    expect(original).not.toHaveProperty("grantId");
    expect((await request(f,token,consentPath(g),{account:owner,version:"group-managed-ai-v1",accepted:true})).status).toBe(400);
    expect((await request(f,token,consentPath(g),{account:owner,version,accepted:true})).status).toBe(400);
    expect((await decide(f,token,owner,g,foreignState.revision,true)).status).toBe(409);
    expect((await decide(f,token,owner,g,secondState.revision,true)).status).toBe(409);
    const entered=Promise.withResolvers(),release=Promise.withResolvers();let calls=0;
    f.behavior.beforeMe=async()=>{if(++calls===1){entered.resolve();await release.promise}};
    const delayed=decide(f,token,owner,g,original.revision,true);
    await entered.promise;
    let decline;
    try {
      const r=await decide(f,token,owner,g,original.revision,false);expect(r.status).toBe(200);decline=await r.json();
    }finally{release.resolve()}
    expect((await delayed).status).toBe(409);f.behavior.beforeMe=undefined;
    expect(await state(f,token,g)).toEqual(decline);
    expect(decline.accepted).toBe(false);expect(decline.revision).not.toBe(original.revision);
    await f.reopen();
    expect(await state(f,token,g)).toEqual(decline);
    expect((await decide(f,token,owner,g,original.revision,true)).status).toBe(409);
    const accepted=await accept(f,token,owner,g);
    expect((await decide(f,token,owner,g,decline.revision,false)).status).toBe(409);
    expect(await state(f,token,g)).toEqual(accepted.snapshot);
    expect((await send(f,token,g,"Missing consent",null)).status).toBe(403);
    expect((await send(f,second,g,"Wrong session",accepted.consent)).status).toBe(403);
    expect((await send(f,token,g,"Wrong grant",{version,grantId:randomUUID()})).status).toBe(403);
    const id=randomUUID(),before=balance(f,owner);
    expect((await send(f,token,g,"Exact group message",accepted.consent,id)).status).toBe(503);
    expect(turn(f,owner,id)).toBeUndefined();expect(charge(f,owner,id).state).toBe("retryable");
    expect(balance(f,owner)).toBe(before);expect(f.behavior.keyCalls).toBe(0);expect(f.generations).toHaveLength(0);
    expect(f.ledger.db.prepare("SELECT keyState FROM users WHERE id=?").get(owner).keyState).toBeNull();
    f.readyManagedKey(owner);
    expect((await send(f,token,g,"Exact group message",accepted.consent,id)).status).toBe(200);
    expect(turn(f,owner,id).state).toBe("complete");expect(charge(f,owner,id).state).toBe("settled");
    expect(balance(f,owner)).toBe(before-100);expect(f.behavior.keyCalls).toBe(0);expect(f.generations).toHaveLength(1);
    const today=await(await request(f,token,"/api/today?since="+(Date.now()-60000))).json();
    expect(today.lines).toEqual([]);expect(today.moreLines).toBe(0);
    let rpcCalls=0;
    // Dedicated group thread, not group object ID; route must reject before
    // any generic RPC login or receipt lookup.
    const blocked=await replyAccountTranscript(f.ledger,f.settings.mobileOrigin,()=>{rpcCalls++;throw Error("group generic RPC must not reach login")},
      {account:owner,email:owner+"@example.test",token:"synthetic-issuer-token"},{thread:g.threadId,id:randomUUID(),prompt:"Denied",last:id,consent:true});
    expect(blocked.status).toBe(404);expect(rpcCalls).toBe(0);
  }finally{f.behavior.beforeMe=undefined;await f.close()}
});
it("checks issuer before and after existing-key selection and local consent after awaited verification",async()=>{
  const f=await startMobileFixture();
  try{
    for(const [owner,point] of [["group-revoked-before",1],["group-revoked-after",2]]){
      const token=await signIn(f,owner);f.grant(owner);
      if(point===2)f.readyManagedKey(owner);
      const {group:g}=await group(f,token),accepted=await accept(f,token,owner,g),id=randomUUID(),before=balance(f,owner);
      let calls=0;f.behavior.beforeMe=async()=>{if(++calls===point)retireIssuer(f,owner)};
      const result=await send(f,token,g,"No dispatch after issuer revoke",accepted.consent,id);
      f.behavior.beforeMe=undefined;
      expect(result.status).toBe(401);expect(turn(f,owner,id)).toBeUndefined();
      expect(balance(f,owner)).toBe(before);expect(f.behavior.keyCalls).toBe(0);expect(f.generations).toHaveLength(0);
    }
    const owner="group-local-revoke",token=await signIn(f,owner);f.grant(owner);
    const {group:g}=await group(f,token),accepted=await accept(f,token,owner,g),id=randomUUID(),before=balance(f,owner);
    const entered=Promise.withResolvers(),release=Promise.withResolvers();let calls=0;
    f.behavior.beforeMe=async()=>{if(++calls===2){entered.resolve();await release.promise}};
    const running=send(f,token,g,"No dispatch after local revoke",accepted.consent,id);
    await entered.promise;
    try{ expect((await decide(f,token,owner,g,accepted.snapshot.revision,false)).status).toBe(200) }
    finally{release.resolve()}
    expect((await running).status).toBe(403);f.behavior.beforeMe=undefined;
    expect(turn(f,owner,id)).toBeUndefined();expect(balance(f,owner)).toBe(before);
    expect(f.behavior.keyCalls).toBe(0);expect(f.generations).toHaveLength(0);
  }finally{f.behavior.beforeMe=undefined;await f.close()}
});
it("domain-separated no-charge group retry cannot rebind member, group or ordinary legacy route",async()=>{
  const f=await startMobileFixture(),owner="group-fingerprint";
  try{
    const token=await signIn(f,owner);f.grant(owner);f.readyManagedKey(owner);
    const {chief,agent,group:a}=await group(f,token),accepted=await accept(f,token,owner,a);
    const b=(await(await request(f,token,"/api/account-groups",{name:"Other",memberIds:[chief.id,agent.id],requestId:randomUUID()})).json()).group;
    const id=randomUUID(),text="Same bounded message",before=balance(f,owner);
    f.behavior.chatRejection=429;
    expect((await send(f,token,a,text,accepted.consent,id,agent.id)).status).toBe(503);
    expect(charge(f,owner,id).state).toBe("retryable");expect(turn(f,owner,id)).toBeUndefined();
    expect(balance(f,owner)).toBe(before);f.behavior.chatRejection=undefined;
    expect((await send(f,token,a,text,accepted.consent,id,chief.id)).status).toBe(409);
    expect((await send(f,token,b,text,accepted.consent,id,agent.id)).status).toBe(403);
    const otherGrant=await accept(f,token,owner,b);
    expect((await send(f,token,b,text,otherGrant.consent,id,agent.id)).status).toBe(409);
    expect((await request(f,token,"/api/bots/"+agent.id+"/messages",{threadId:agent.threadId,text,sendId:id})).status).toBe(409);
    expect((await send(f,token,a,text,accepted.consent,id,agent.id)).status).toBe(200);
    expect(charge(f,owner,id).state).toBe("settled");expect(balance(f,owner)).toBe(before-100);
    expect((await request(f,token,"/api/threads/"+a.threadId.toUpperCase()+"/messages")).status).toBe(404);
    expect(f.behavior.keyCalls).toBe(0);expect(f.generations).toHaveLength(1);
    const other="group-other-owner",second=await signIn(f,other);f.grant(other);f.readyManagedKey(other);
    const {group:g}=await group(f,second),grant=await accept(f,second,other,g);
    expect((await send(f,second,g,text,grant.consent,id)).status).toBe(200);
    expect(charge(f,other,id).state).toBe("settled");expect(f.generations).toHaveLength(2);
  }finally{await f.close()}
});
it("binds each decision and grant to one group session and its current history, without promoting legacy grants",async()=>{
  const f=await startMobileFixture(),owner="group-scope";
  try {
    const token=await signIn(f,owner),foreign=await signIn(f,"another-owner");
    f.grant(owner);f.readyManagedKey(owner);
    const {chief,agent,group:a}=await group(f,token);
    const b=(await(await request(f,token,"/api/account-groups",{name:"Other",memberIds:[chief.id,agent.id],requestId:randomUUID()})).json()).group;
    const legacyGrant=randomUUID(),legacyRevision=randomUUID();
    f.ledger.db.exec(`CREATE TABLE mobile_account_group_consent_state(
      session TEXT PRIMARY KEY REFERENCES mobile_sessions(handle) ON DELETE CASCADE,
      owner TEXT NOT NULL,version TEXT NOT NULL,revision TEXT NOT NULL UNIQUE,grant_id TEXT UNIQUE,changed_at INTEGER NOT NULL)`);
    f.ledger.db.prepare(`INSERT INTO mobile_account_group_consent_state
      SELECT handle,owner,?,?,?,? FROM mobile_sessions WHERE owner=?`).run(version,legacyRevision,legacyGrant,Date.now(),owner);
    await f.reopen();
    expect((await request(f,token,legacyPath)).status).toBe(404);
    expect((await request(f,token,legacyPath,{account:owner,version,revision:legacyRevision,accepted:true})).status).toBe(404);
    expect((await request(f,foreign,consentPath(a))).status).toBe(404);
    const initial=await state(f,token,a);
    expect(initial.accepted).toBe(false);
    expect((await decide(f,token,owner,a,legacyRevision,true)).status).toBe(409);
    expect((await send(f,token,a,"Old grant",{version,grantId:legacyGrant})).status).toBe(403);
    const first=await accept(f,token,owner,a),secondState=await state(f,token,b);
    expect(secondState.accepted).toBe(false);
    expect((await decide(f,token,owner,b,first.snapshot.revision,true)).status).toBe(409);
    expect((await request(f,token,consentPath(b),{account:owner,version,revision:secondState.revision,accepted:true,groupId:a.id})).status).toBe(400);
    expect((await send(f,token,b,"Wrong room",first.consent)).status).toBe(403);
    const second=await accept(f,token,owner,b);
    expect((await send(f,token,b,"Wrong room after acceptance",first.consent)).status).toBe(403);
    expect((await decide(f,token,owner,a,first.snapshot.revision,false)).status).toBe(200);
    await f.reopen();
    expect((await state(f,token,a)).accepted).toBe(false);
    expect(await state(f,token,b)).toEqual(second.snapshot);
    expect((await send(f,token,a,"Revoked",first.consent)).status).toBe(403);
    const history=await(await request(f,token,"/api/mobile-history")).json();
    expect((await request(f,token,"/api/mobile-history/erase",{...history,confirm:"erase-standalone-history"})).status).toBe(200);
    const replacement=(await(await request(f,token,"/api/account-groups/"+b.id+"/messages")).json()).group;
    expect(replacement.threadId).not.toBe(b.threadId);
    expect((await state(f,token,replacement)).accepted).toBe(false);
    expect((await decide(f,token,owner,replacement,second.snapshot.revision,true)).status).toBe(409);
    expect((await send(f,token,replacement,"Old thread grant",second.consent)).status).toBe(403);
    expect(f.behavior.keyCalls).toBe(0);expect(f.generations).toHaveLength(0);
  }finally{await f.close()}
});
