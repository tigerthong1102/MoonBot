export const MAX_BODY = 65536;
export const MAX_OPEN = 12;
export const PAIR = "/api/pair";
export const EVENTS = "/api/events";

export function allowed(method, target) {
  if (typeof target !== "string" || target.length > 2048 || /[^!-~]|[#\\]/.test(target)) return false;
  const [path] = target.split("?");
  if (method === "POST") return target === PAIR || /^\/api\/(bots|groups)\/[\w-]+\/(messages|interrupt|read)$/.test(target);
  return method === "GET" && (/^\/api\/(health|config|instances|routines|bots|events|companion\/endpoints|team-map)$/.test(path)
    || /^\/api\/threads\/[\w-]+\/messages$/.test(path));
}
export const validBearer = value => typeof value === "string" && /^Bearer omb_[\w-]{43}$/.test(value);
export const validQR = value => typeof value === "string" && /^omb_pair_[\w-]{43}$/.test(value);
export const validHostSecret = value => typeof value === "string" && /^[\w-]{43}$/.test(value);

export function refuse(status) {
  return Response.json({ error: status === 503 ? "Host offline" : "Unavailable" },
    { status, headers: { "cache-control": "no-store" } });
}
