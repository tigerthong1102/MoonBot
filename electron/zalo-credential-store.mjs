// Values travel only over the desktop utility-process port and are kept in the existing OS-sealed credential document.
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TOKEN = /^\d{1,32}:[A-Za-z0-9_-]{1,256}$/;
const KEY = "zaloOwnerCredentials";

export function createZaloCredentialHandler({ read, update }) {
  return async raw => {
    const message = raw?.data ?? raw;
    if (!message || typeof message !== "object" || message.type !== "openmausbot:zalo-credential") return null;
    const { requestId, action, accountId, grantId, token } = message;
    const result = { type: "openmausbot:zalo-credential-result", requestId, ok: false };
    if (typeof requestId !== "string" || !UUID.test(requestId) || typeof accountId !== "string" || !ID.test(accountId) ||
        typeof grantId !== "string" || !UUID.test(grantId) || !["put", "get", "delete"].includes(action) ||
        (action === "put" ? typeof token !== "string" || !TOKEN.test(token) : token !== undefined)) return result;
    try {
      if (action === "get") {
        const rows = read()?.[KEY];
        const item = Array.isArray(rows) ? rows.find(row => row?.accountId === accountId && row?.grantId === grantId && TOKEN.test(row?.token)) : undefined;
        return { ...result, ok: true, ...(item ? { token: item.token } : {}) };
      }
      await update(credentials => {
        const rows = credentials[KEY];
        if (rows !== undefined && (!Array.isArray(rows) || rows.length > 32 || rows.some(row => !row || typeof row !== "object" ||
          typeof row.accountId !== "string" || !ID.test(row.accountId) || typeof row.grantId !== "string" || !UUID.test(row.grantId) ||
          typeof row.token !== "string" || !TOKEN.test(row.token)))) throw Error("invalid credential store");
        const remaining = (rows ?? []).filter(row => !(row.accountId === accountId && row.grantId === grantId));
        if (action === "put") {
          if (remaining.length >= 32) throw Error("credential store full");
          remaining.push({ accountId, grantId, token });
        }
        return { ...credentials, [KEY]: remaining };
      });
      return { ...result, ok: true };
    } catch { return result; }
  };
}

export function createZaloCredentialReceiver({ read, update, available, safeStorage, current, platform = process.platform }) {
  const usable = () => available() && (platform !== "linux" || (typeof safeStorage.getSelectedStorageBackend === "function" &&
    !["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend())));
  const handle = createZaloCredentialHandler({
    read: () => { if (!usable()) throw Error("credential store unavailable"); return read(); },
    update: derive => { if (!usable()) throw Error("credential store unavailable"); return update(derive); },
  });
  return (proc, raw) => {
    const message = raw?.data ?? raw;
    if (message?.type !== "openmausbot:zalo-credential") return false;
    void handle(message).then(result => { if (result && current(proc)) try { proc.postMessage(result); } catch {} });
    return true;
  };
}
