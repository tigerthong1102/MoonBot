const KEY = "zaloPersonalCredentials";
const id = value => typeof value === "string" && /^[1-9][0-9]{0,31}$/.test(value);
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const validSecret = value => {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 65536) return false;
  try {
    const data = JSON.parse(value);
    return !!data && typeof data === "object" && !Array.isArray(data) &&
      typeof data.imei === "string" && data.imei.length > 0 && data.imei.length <= 1024 &&
      typeof data.userAgent === "string" && data.userAgent.length > 0 && data.userAgent.length <= 4096 &&
      Array.isArray(data.cookie) && data.cookie.length > 0 && data.cookie.length <= 128 &&
      data.cookie.every(cookie => cookie && typeof cookie === "object" && !Array.isArray(cookie)) &&
      (data.language === undefined || (typeof data.language === "string" && data.language.length <= 32)) &&
      Object.keys(data).every(key => ["imei", "userAgent", "cookie", "language"].includes(key));
  } catch { return false; }
};

export function createZaloPersonalCredentialHandler({ read, update, current = () => true, now = Date.now }) {
  return async raw => {
    const message = raw?.data ?? raw;
    if (!message || typeof message !== "object" || message.type !== "openmausbot:zalo-personal-credential") return null;
    const { requestId, action, accountId, expectedRevision, credential, expiresAt, newRevision } = message;
    const result = { type: "openmausbot:zalo-personal-credential-result", requestId, ok: false };
    if (!uuid(requestId) || (action === "list" ? accountId !== "0" : !id(accountId)) || !["get", "put", "delete", "list"].includes(action) ||
      (action === "get" || action === "list" ? expectedRevision !== undefined || credential !== undefined || expiresAt !== undefined || newRevision !== undefined :
        !Number.isSafeInteger(expiresAt) || expiresAt <= now() || expiresAt > now() + 16000 || (expectedRevision !== null && !uuid(expectedRevision)) ||
        (action === "put" ? !validSecret(credential) || !uuid(newRevision) : credential !== undefined || newRevision !== undefined))) return result;
    try {
      if (action === "list") {
        const rows = read()?.[KEY];
        if (rows !== undefined && (!Array.isArray(rows) || rows.length > 32 || rows.some(row => !row || !id(row.accountId) || !uuid(row.revision) || !validSecret(row.credential)) || new Set(rows.map(row => row.accountId)).size !== rows.length)) throw Error("invalid credential store");
        return { ...result, ok: true, accounts: (rows ?? []).map(row => row.accountId) };
      }
      if (action === "get") {
        const rows = read()?.[KEY];
        if (rows !== undefined && (!Array.isArray(rows) || rows.length > 32 || rows.some(row => !row || !id(row.accountId) || !uuid(row.revision) || !validSecret(row.credential)) || new Set(rows.map(row => row.accountId)).size !== rows.length)) throw Error("invalid credential store");
        const item = rows?.find(row => row.accountId === accountId);
        return { ...result, ok: true, ...(item ? { revision: item.revision, credential: item.credential } : {}) };
      }
      let revision;
      const valid = () => { if (!current() || now() >= expiresAt) throw Error("credential request expired"); };
      await update(document => {
        valid();
        const rows = document[KEY];
        if (rows !== undefined && (!Array.isArray(rows) || rows.length > 32 || rows.some(row => !row || !id(row.accountId) || !uuid(row.revision) || !validSecret(row.credential)) || new Set(rows.map(row => row.accountId)).size !== rows.length)) throw Error("invalid credential store");
        const existing = (rows ?? []).find(row => row.accountId === accountId);
        if ((existing?.revision ?? null) !== expectedRevision) throw Error("stale credential");
        const remaining = (rows ?? []).filter(row => row.accountId !== accountId);
        if (action === "put") {
          if (remaining.length >= 32) throw Error("credential store full");
          revision = newRevision; remaining.push({ accountId, revision, credential });
        }
        return { ...document, [KEY]: remaining };
      }, () => { valid(); });
      return { ...result, ok: true, ...(revision ? { revision } : {}) };
    } catch { return result; }
  };
}

export function createZaloPersonalCredentialReceiver({ read, update, available, safeStorage, current, platform = process.platform }) {
  const usable = () => available() && (platform !== "linux" || (typeof safeStorage.getSelectedStorageBackend === "function" &&
    !["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend())));
  const handle = (proc) => createZaloPersonalCredentialHandler({
    read: () => { if (!usable()) throw Error("credential store unavailable"); return read(); },
    update: (derive, afterPersist) => { if (!usable()) throw Error("credential store unavailable"); return update(derive, afterPersist); },
    current: () => current(proc) && usable(),
  });
  return (proc, raw) => {
    if ((raw?.data ?? raw)?.type !== "openmausbot:zalo-personal-credential") return false;
    void handle(proc)(raw).then(result => { if (result && current(proc)) try { proc.postMessage(result); } catch {} });
    return true;
  };
}
