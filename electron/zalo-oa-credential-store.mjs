import { randomUUID } from "node:crypto";

const ID = /^[0-9]{1,32}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const SECRET = /^[\x21-\x7e]{1,4096}$/;
const REFRESH = /^[^\p{Cc}\p{Cf}\p{Cs}\s]{1,4096}$/u;
const KEY = "zaloOaCredentials";
const validValue = value => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === "accessToken,appSecret,expiresAt,refreshToken,webhookSecret" &&
  [value.accessToken, value.appSecret, value.webhookSecret].every(x => typeof x === "string" && SECRET.test(x)) &&
  typeof value.refreshToken === "string" && REFRESH.test(value.refreshToken) &&
  Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0;
const validRow = row => row && typeof row === "object" && typeof row.appId === "string" && ID.test(row.appId) &&
  typeof row.accountId === "string" && ID.test(row.accountId) && typeof row.revision === "string" && UUID.test(row.revision) && validValue(row.value);
const validRows = rows => Array.isArray(rows) && rows.length <= 32 && rows.every(validRow) &&
  new Set(rows.map(row => JSON.stringify([row.appId, row.accountId]))).size === rows.length;

/** Only the current desktop utility process can request values from the OS-sealed document. */
export function createZaloOaCredentialReceiver({ read, update, available, safeStorage, current, platform = process.platform }) {
  const usable = () => available() && (platform !== "linux" || (typeof safeStorage.getSelectedStorageBackend === "function" &&
    !["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend())));
  async function handle(proc, message) {
    const { requestId, action, appId, accountId, expectedRevision, value } = message;
    const result = { type: "openmausbot:zalo-oa-credential-result", requestId, ok: false };
    if (typeof requestId !== "string" || !UUID.test(requestId) || typeof appId !== "string" || !ID.test(appId) ||
      typeof accountId !== "string" || !ID.test(accountId) || !["put", "get", "delete", "list", "fence"].includes(action) || !usable() || !current(proc)) return result;
    if (action === "fence") {
      if (appId !== "0" || accountId !== "0" || expectedRevision !== undefined || value !== undefined) return result;
      await update(document => { if (!current(proc) || !usable()) throw Error("credential store unavailable"); return document; },
        () => { if (!current(proc) || !usable()) throw Error("credential store unavailable"); });
      return { ...result, ok: true };
    }
    if (action === "list") {
      if (appId !== "0" || accountId !== "0" || expectedRevision !== undefined || value !== undefined) return result;
      const rows = read()?.[KEY];
      if (rows !== undefined && !validRows(rows)) return result;
      return { ...result, ok: true, connections: (rows ?? []).map(row => ({ appId: row.appId, accountId: row.accountId, expiresAt: row.value.expiresAt })) };
    }
    if (action === "get") {
      if (expectedRevision !== undefined || value !== undefined) return result;
      const rows = read()?.[KEY];
      if (rows !== undefined && !validRows(rows)) return result;
      const found = (rows ?? []).find(row => row.appId === appId && row.accountId === accountId);
      return { ...result, ok: true, ...(found ? { credential: found } : {}) };
    }
    if ((expectedRevision !== null && (typeof expectedRevision !== "string" || !UUID.test(expectedRevision))) ||
      (action === "put" ? !validValue(value) : value !== undefined)) return result;
    const revision = randomUUID();
    await update(document => {
      if (!current(proc) || !usable()) throw Error("credential store unavailable");
      const rows = document[KEY];
      if (rows !== undefined && !validRows(rows)) throw Error("invalid store");
      const found = (rows ?? []).find(row => row.appId === appId && row.accountId === accountId);
      if ((found?.revision ?? null) !== expectedRevision) throw Error("stale credential");
      const remaining = (rows ?? []).filter(row => !(row.appId === appId && row.accountId === accountId));
      if (action === "put") {
        if (remaining.length >= 32) throw Error("credential store full");
        remaining.push({ appId, accountId, revision, value });
      }
      return { ...document, [KEY]: remaining };
    }, () => { if (!current(proc) || !usable()) throw Error("credential store unavailable"); });
    return { ...result, ok: true, ...(action === "put" ? { revision } : {}) };
  }
  return (proc, raw) => {
    const message = raw?.data ?? raw;
    if (message?.type !== "openmausbot:zalo-oa-credential") return false;
    void Promise.resolve().then(() => handle(proc, message)).catch(() => ({ type: "openmausbot:zalo-oa-credential-result", requestId: message.requestId, ok: false }))
      .then(result => { if (current(proc)) try { proc.postMessage(result); } catch {} });
    return true;
  };
}
