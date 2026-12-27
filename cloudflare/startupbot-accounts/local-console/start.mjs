import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { database } from "./database.mjs";
import { listen } from "./loopback.mjs";

process.umask(0o077);
const here=fileURLToPath(new URL(".",import.meta.url));
const directory=join(homedir(),"Library","Application Support","StartupBot","Referral Console");
function privatePath(path,folder=false) {
  const info=lstatSync(path);
  if (info.uid!==process.getuid() || (info.mode&0o077) || (folder ? !info.isDirectory() : !info.isFile()))
    throw Error("Unsafe permissions");
  return path;
}

async function run() {
  if (process.platform!=="darwin" || process.getuid()===0) throw Error("Mac user required");
  mkdirSync(directory,{recursive:true,mode:0o700});
  privatePath(directory,true);
  const pin=join(directory,"owner-id");
  const owner=readFileSync(privatePath(pin),"utf8").trim();
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(owner)) throw Error("Owner ID required");
  execFileSync("/usr/bin/xcrun",["swift",join(here,"unlock.swift")],{stdio:"ignore",timeout:90000});
  const db=database();
  const ready=await db.prepare(`SELECT 1 AS ok FROM sb_require_mfa m JOIN "user" u ON m.userId=u.id
    JOIN sb_security s ON u.id=s.userId WHERE u.id=? AND u.emailVerified=1 AND s.totp IS NOT NULL
    AND EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='sb_referral_staff')`).bind(owner).first();
  if (!ready) throw Error("Owner MFA or migration missing");
  const key=join(directory,"console-key");
  try { writeFileSync(key,randomBytes(32).toString("hex"),{mode:0o600,flag:"wx"}); }
  catch (e) { if (e.code!=="EEXIST") throw e; }
  const secret=readFileSync(privatePath(key),"utf8");
  if (!/^[a-f0-9]{64}$/.test(secret)) throw Error("Invalid console key");
  const bundle=await build({entryPoints:[join(here,"console.ts")],bundle:true,platform:"node",format:"esm",write:false});
  const {createConsole}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
  const path=join(directory,"access.jsonl");
  let remaining=500;
  const audit=(action,status)=>{
    if (status===429) console.warn("Unusual request volume. Access temporarily limited.");
    if (action==="blocked" && --remaining<0) return;
    if (action==="revoke" && status>=400) console.warn("Could not confirm sign-out. Revoke this session from account settings.");
    appendFileSync(path,JSON.stringify({time:new Date().toISOString(),action,status})+"\n",
      {mode:0o600,flag:constants.O_WRONLY|constants.O_APPEND|constants.O_CREAT|constants.O_NOFOLLOW});
  };
  const env={DB:db,STARTUPBOT_REFERRAL_ADMIN_ID:owner,BETTER_AUTH_SECRET:secret};
  const billing=join(directory,"billing.json");
  if (existsSync(billing)) {
    const {origin,key}=JSON.parse(readFileSync(privatePath(billing),"utf8"));
    if (!/^https:\/\/[a-z0-9-]+\.startupbot\.ai$/.test(origin) || typeof key!=="string" || key.length<32)
      throw Error("Invalid billing configuration");
    env.STARTUPBOT_FRIEND_REPORT_ORIGIN=origin;
    env.STARTUPBOT_FRIEND_REPORT_KEY=key;
  } else console.warn("Billing is disconnected. No live plan or commission amounts are available.");
  const server=await listen(origin=>createConsole(env,origin,audit));
  for (const signal of ["SIGINT","SIGTERM","SIGHUP"]) process.once(signal,()=>void server.stop());
  try {
    // Keep the one-time bootstrap fragment off the command line and terminal.
    const link=server.origin+"/referrals#referrals=en&launch="+server.launch;
    execFileSync("/usr/bin/osascript",["-"],{input:'open location "'+link+'"',stdio:["pipe","ignore","ignore"],timeout:15000});
    console.log("StartupBot opened on this Mac. Close this window to end access.");
  } catch { await server.stop();throw Error("Browser unavailable"); }
}

run().catch(()=>{
  console.error("Console closed. Check the private owner ID, Mac unlock, Cloudflare profile, authenticator policy and database migration.");
  process.exitCode=1;
});
