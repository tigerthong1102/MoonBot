import { readFileSync, lstatSync } from "node:fs";

export function shopSettings(env) {
  const file=env.STARTUPBOT_ZALO_STORES_FILE;
  const raw=env.STARTUPBOT_ZALO_SELF_SERVICE_LIMIT;
  if (!file && !raw) return;
  if (raw && (!/^[1-9]\d{0,4}$/.test(raw) || Number(raw)>10000)) throw Error("Invalid Zalo self-service limit");
  const parallel=env.STARTUPBOT_ZALO_MAX_IN_FLIGHT;
  const perSecond=env.STARTUPBOT_ZALO_SENDS_PER_SECOND;
  if ((parallel && (!/^[1-9]\d?$/.test(parallel) || Number(parallel)>16)) ||
      (perSecond && !/^[1-9]\d{0,3}$/.test(perSecond)) || (Number(parallel)>1 && !perSecond))
    throw Error("Invalid Zalo delivery limits");
  const stat=file && lstatSync(file);
  const key=Buffer.from(env.STARTUPBOT_ZALO_STORE_KEY || "","base64");
  if ((stat && (!stat.isFile() || stat.mode & 0o077 || stat.size>1048576)) || key.length!==32 ||
    key.equals(Buffer.from(env.STARTUPBOT_PILOT_ENCRYPTION_KEY || "","base64"))) throw Error("Invalid private Zalo configuration");
  let shops=[];
  if (file) {
    try {shops=JSON.parse(readFileSync(file,"utf8"));} catch {throw Error("Invalid shop list");}
    if (!Array.isArray(shops)) throw Error("Invalid shop list");
  }
  return {key,shops,...(parallel?{parallel:Number(parallel)}:{}),...(perSecond?{perSecond:Number(perSecond)}:{}),...(raw?{selfServiceLimit:Number(raw)}:{})};
}
