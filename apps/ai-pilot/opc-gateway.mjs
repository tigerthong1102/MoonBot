import { expireCompanyUploads, memoryActions } from "./opc-memory.mjs";
import { browserProfileManagement, companyProfiles, pendingCompanyWork, profileActions, profileManagement } from "./opc-profiles.mjs";
import { companyStore } from "./opc.mjs";
import { pendingMemoryWork } from "./opc-delivery.mjs";
import { nativeCompany } from "./opc-native.mjs";
import { opcEntitled } from "./opc-commercial.mjs";
import { workAdmission } from "./opc-work.mjs";
import { Fault } from "./fault.mjs";

const issuer = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev";
const exportActions = new Set(["list","export","privateExport","read","delete","revoke","pause","unschedule","cancelPlan"]);
const reviewActions = new Set(["list","read","visit","accept","reject","pause","resume"]);
const identityFields = ["account","action","id"];
const registrationFields = ["legalName","number","authority","issuedOn"];

function validate(body, native) {
  if (typeof body.action !== "string" || Object.hasOwn(body,"owner")) throw new Fault(400,"opc_invalid");
  if (body.action === "registrationRead" || body.action === "registrationSave") {
    const allowed = [...identityFields];
    if (!native) allowed.push("historyGeneration");
    if (body.action === "registrationSave") {
      allowed.push("revision","registration");
      if (!Number.isSafeInteger(body.revision) || body.revision < 0) throw new Fault(400,"opc_invalid");
    }
    if (Object.keys(body).length !== allowed.length || !allowed.every(k => Object.hasOwn(body,k)))
      throw new Fault(400,"opc_invalid");
  } else {
    for (const key of ["registration",...registrationFields]) {
      if (Object.hasOwn(body,key) || Object.hasOwn(body.profile ?? {},key)) throw new Fault(400,"opc_invalid");
    }
  }
}

async function lookup(service, owner) {
  if (!service) return null;
  try {
    const response = await service.fetch("https://opc-entitlements.internal/v1/check", {
      method:"POST", redirect:"manual", signal:AbortSignal.timeout(3000),
      headers:{"content-type":"application/json","accept":"application/json"},
      body:JSON.stringify({issuer, owner, scope:"opc"}),
    });
    if (response.status !== 200 || response.redirected ||
        response.headers.get("content-type")?.split(";")[0].trim() !== "application/json" || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const bytes = new Uint8Array(2048);
    let used = 0;
    for await (const chunk of response.body) {
      if (chunk.byteLength > bytes.length - used) return null;
      bytes.set(chunk,used);
      used += chunk.byteLength;
    }
    const value = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,used)));
    if (value.issuer !== issuer || value.owner !== owner || value.scope !== "opc" ||
        !["active","review"].includes(value.mode) || !Number.isSafeInteger(value.validUntil) ||
        value.validUntil <= Date.now()) return null;
    return {mode:value.mode, validUntil:value.validUntil};
  } catch {
    return null;
  }
}

export function createCompanyGateway(ledger, settings, GatewayFault, accounts) {
  const {db} = ledger;
  const pending = pendingCompanyWork(db);
  const heldKen = (owner,id)=>settings.commercial?.ken?.held?.(owner,id);
  const pendingCompany = (owner,id)=>pending(owner,id) || heldKen(owner,id);
  const company = ledger.tx(() => companyStore(db,{pendingCompany,
    pendingMemory:pendingMemoryWork(db,pendingCompany,()=>settings.commercial?.ken)}));
  const sweep = () => ledger.tx(()=>expireCompanyUploads(db));
  const hasData = db.prepare("SELECT 1 FROM opc_companies WHERE owner=? LIMIT 1");
  const enabled = !settings.reviewAccounts && settings.accountOrigin === issuer;
  const profilesEnabled = enabled && settings.businessProfiles === "verified-owners";
  const opcOwners = enabled && typeof settings.opcPilotOwners === "string"
    ? settings.opcPilotOwners.split(",").map(v => v.trim()).filter(Boolean) : [];
  const admit = workAdmission(() => 1);

  function access(owner, proof) {
    ledger.requireOpen(owner);
    if (!enabled) return null;
    if (opcEntitled(db,owner,{opcOwners})) return "active";
    if (proof && proof.validUntil > Date.now()) return proof.mode;
    return profilesEnabled ? "profiles" : null;
  }

  function discover(owner, proof, native) {
    const mode = access(owner,proof);
    if (native)
      return mode === "active" || (mode === "review" && hasData.get(owner)) ? {opcAccount:owner} : {};
    if (mode === "active") return {opc:"pilot"};
    if (mode === "profiles" || (profilesEnabled && mode === "review")) return {opc:"profiles"};
    return enabled && hasData.get(owner) ? {opc:"export"} : {};
  }

  const profiles = companyProfiles(db,company,heldKen);

  function operate(owner, proof, body, native, settingsView = false) {
    const mode = access(owner,proof);
    const profileAccess = profilesEnabled && mode === "review";
    if (mode === "profiles" || ((settingsView || (!native && body.action === "export")) && mode === "active") ||
        (profileAccess && (settingsView || (native ? profileManagement : browserProfileManagement).has(body.action)))) {
      validate(body,native);
      return profiles(owner,body,native);
    }
    const limited = mode !== "active";
    const {action} = body;
    if (limited) {
      const permitted = native ? mode === "review" && reviewActions.has(action) : exportActions.has(action);
      if (!enabled || !permitted || !hasData.get(owner)) throw new Fault(403,"opc_disabled");
    }
    validate(body,native);
    if (settingsView || (!native && action === "export")) {
      const result = profiles(owner,body,false);
      delete result.registrationAvailable;
      delete result.renameAvailable;
      return result;
    }
    if ((action === "schedule" && body.hosted) || ["kenPlan","kenAsk","kenAdapt"].includes(action))
      throw new Fault(403,"opc_disabled");
    if (native) {
      const command = limited && action === "visit" ? {action:"read",id:body.id} : body;
      const result = nativeCompany(company,owner,command);
      if (!limited) return result;
      if (action === "list") return {...result,reviewOnly:true,...(profileAccess ? {profileAccess:true} : {})};
      if (!profileAccess) {
        delete result.renameAvailable;
        delete result.registrationAvailable;
      } else if (result.renameAvailable) {
        result.renameAvailable=profiles(owner,{action:"read",id:result.id},true).renameAvailable;
      }
      return {...result,available:[]};
    }
    const result = company(owner,body);
    if (result.profile) result.hostedAvailable = false;
    if (limited) { delete result.registrationAvailable; delete result.renameAvailable; }
    return result;
  }

  async function handle({owner, native, body, generation, request, session, load}) {
    try {
      ledger.requireOpen(owner);
      if (!load) {
        if (request.method !== "POST" || request.url !== (native ? "/api/opc" : "/mobile/opc"))
          throw new Fault(404,"not_found");
        const h = request.headers;
        if (!/^application\/json(?:; *charset=utf-8)?$/i.test(h["content-type"] ?? "") ||
            (native ? h.cookie !== undefined : h.authorization !== undefined))
          throw new Fault(403,"origin_denied");
        if (body.account !== owner) throw new Fault(409,"account_changed");
        const header = h["x-startupbot-history-generation"];
        if ((native && (header ?? "0")!==String(generation)) ||
            (native && !header && (memoryActions.has(body.action) || ["registrationSave","rename"].includes(body.action))) ||
            (!native && body.historyGeneration !== generation) ||
            (native && body.historyGeneration !== undefined && body.historyGeneration !== generation) ||
            (header !== undefined && header !== String(generation))) throw new Fault(409,"history_changed");
      }
      const run = async () => {
        let proof = null;
        if (enabled && settings.opcEntitlements && !opcOwners.includes(owner)) {
          proof = await lookup(settings.opcEntitlements,owner);
          await session.verifyIssuer();
        }
        return session.run(() => {
          if (request.raw.signal.aborted) throw new Fault(409,"opc_changed");
          if (load) {
            const flags = discover(owner,proof,native);
            return {...load(), ...flags};
          }
          return operate(owner,proof,body,native);
        });
      };
      return await (!load && !native && body.action === "work" ? admit(owner,run) : run());
    } catch (error) {
      if (error instanceof Fault) throw new GatewayFault(error.status,error.message);
      throw error;
    }
  }
  async function companyProfile(identity, input) {
    if (!enabled) return {status:403,error:"opc_disabled"};
    if (!identity || typeof identity.account !== "string" ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(identity.account) ||
        typeof identity.token !== "string" || !identity.token || identity.token.length > 8192)
      return {status:401,error:"signed_out"};
    const {account:owner,token} = identity;
    const invalid = {status:400,error:"opc_invalid"};
    if (!input || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype ||
        ["owner","account","token"].some(key=>Object.hasOwn(input,key))) return invalid;
    const discovery = input.action === "discover";
    if (discovery ? Object.keys(input).length !== 1 : !profileActions.has(input.action)) return invalid;
    try {
      const maxBytes = input.action==="memoryPart" && input.count ? 131072 :
        input.action==="create" || input.action==="replace" ? 65536 : 32768;
      if (Buffer.byteLength(JSON.stringify(input)) > maxBytes) return {status:413,error:"request_too_large"};
    } catch { return invalid; }
    const verify = async () => {
      try {
        if ((await accounts.me(token,{requireVerifiedEmail:true})).id !== owner)
          throw new Fault(401,"signed_out");
      } catch (error) {
        if (error.status === 401 || error.status === 403) throw new Fault(401,"signed_out");
        if (error.status === 429) throw new Fault(429,"account_rate_limit");
        throw new Fault(503,"account_unavailable");
      }
    };
    try {
      await verify();
      ledger.requireOpen(owner);
      let proof = null;
      if (settings.opcEntitlements && !opcOwners.includes(owner)) {
        proof = await lookup(settings.opcEntitlements,owner);
        await verify();
      }
      return ledger.tx(() => {
        ledger.requireOpen(owner);
        const generation = db.prepare("SELECT generation FROM mobile_history_generations WHERE owner=?").get(owner)?.generation ?? 0;
        if (discovery) {
          const {opc=null} = discover(owner,proof,false);
          return {status:200,data:{opc,historyGeneration:generation}};
        }
        if (input.historyGeneration !== generation) throw new Fault(409,"history_changed");
        return {status:200,data:operate(owner,proof,{...input,account:owner},false,true)};
      });
    } catch (error) {
      if (error instanceof Fault || error instanceof GatewayFault) return {status:error.status,error:error.message};
      return {status:503,error:"opc_unavailable"};
    }
  }
  return {handle,companyProfile,sweep};
}
