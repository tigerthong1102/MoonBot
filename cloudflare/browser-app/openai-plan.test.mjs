import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT } from "jose";
import { prepareChatGPT } from "./openai-plan.mjs";

const config = {
  clientId:"oaiapp_example",clientSecret:"fixture",planApproved:true,
  authMethod:"client_secret_post",redirectUri:"https://app.startupbot.ai/auth/openai/callback",
  grants:["resource.invoke","chatgpt.tokens.use.direct"]
};
test("the hosted flow stays disabled for a missing, identity-only, or mismatched registration",()=>{
  for(const overrides of [{planApproved:false},{clientId:""},{grants:["openid"]},{redirectUri:"https://localhost/"},{authMethod:"none"}])
    assert.equal(prepareChatGPT({...config,...overrides}),null);
});
test("plan authorization binds the browser, consumes one callback, and rejects identity-only tokens",async()=>{
  const {publicKey,privateKey}=await generateKeyPair("RS256");
  const pending=new Map();
  const store={
    save:(state,binding,value)=>pending.set(state,{binding,value}),
    take:(state,binding)=>{
      const item=pending.get(state);
      if(item?.binding!==binding)return;
      pending.delete(state);
      return item.value;
    }
  };
  let start, mode, calls=0;
  const auth=prepareChatGPT(config,store,{keys:publicKey,send:async(url,req)=>{
    calls++;
    assert.equal(url,"https://auth.openai.com/api/accounts/oauth/token");
    assert.equal(req.redirect,"error");
    assert.equal(req.body.get("code"),"example");
    const challenge=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(req.body.get("code_verifier")));
    assert.equal(Buffer.from(challenge).toString("base64url"),start.searchParams.get("code_challenge"));
    const nonce=mode==="nonce"?"other":start.searchParams.get("nonce");
    const id_token=await new SignJWT({nonce}).setProtectedHeader({alg:"RS256"}).setIssuedAt()
      .setSubject("person").setAudience(config.clientId).setIssuer("https://auth.openai.com")
      .setExpirationTime("3m").sign(privateKey);
    return Response.json({id_token,scope:mode==="identity"?"openid email":config.grants.join(" "),
      token_type:"Bearer",access_token:"fixture-access",expires_in:300});
  }});
  for(mode of ["success","identity","nonce","cancel"]){
    start=await auth.start("test-session");
    assert.equal(start.origin,"https://auth.openai.com");
    assert.equal(start.searchParams.has("client_secret"),false);
    const url=new URL(config.redirectUri);
    url.searchParams.set("state",start.searchParams.get("state"));
    url.searchParams.set("code","example");
    await assert.rejects(auth.finish(url,"other-session"),/new sign-in/);
    if(mode==="cancel")url.searchParams.set("error","access_denied");
    if(mode==="success")assert.equal((await auth.finish(url,"test-session")).kind,"chatgpt-plan");
    else await assert.rejects(auth.finish(url,"test-session"),/not authorized|identity|cancelled/);
    await assert.rejects(auth.finish(url,"test-session"),/new sign-in/);
  }
  assert.equal(calls,3);
});
