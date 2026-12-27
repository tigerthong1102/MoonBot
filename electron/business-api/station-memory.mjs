import { createHash } from "node:crypto";

// Only the desktop that was approved may resume. Keep the account session,
// printer name and station proof together in the OS credential envelope.
export function stationMemory(file, storage) {
  const id = key => createHash("sha256").update(key).digest("hex");
  const read = () => {
    try {
      const map = file.read();
      if (!map || typeof map !== "object" || Array.isArray(map)) throw Error("invalid_station_record");
      return map;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return {};
    }
  };
  async function available() {
    try {
      return !!(await storage?.isAsyncEncryptionAvailable()) &&
        (process.platform !== "linux" || storage.getSelectedStorageBackend() !== "basic_text");
    } catch { return false; }
  }
  return {
    available,
    async save(key, record, current) {
      if (!await available()) throw Error("secure_storage_unavailable");
      const token = await storage.encryptStringAsync(JSON.stringify({ kind: "receipt-station-v1", record }));
      if (!current()) throw Error("account_changed");
      file.write({ ...read(), [id(key)]: token.toString("base64") });
    },
    async restore(start, current) {
      const map = read();
      if (!Object.keys(map).length || !await available()) return;
      for (const [hash, token] of Object.entries(map)) {
        if (!current()) return;
        try {
          const {result, shouldReEncrypt} = await storage.decryptStringAsync(Buffer.from(token, "base64"));
          const {kind, record} = JSON.parse(result);
          const key = JSON.stringify([record.binding, record.slot, record.thread]);
          if (kind !== "receipt-station-v1" || id(key) !== hash || !current() || read()[hash] !== token) continue;
          if (shouldReEncrypt) {
            const rotated = await storage.encryptStringAsync(result);
            const latest = read();
            if (!current() || latest[hash] !== token) continue;
            file.write({ ...latest, [hash]: rotated.toString("base64") });
          }
          start(key, record);
        } catch { /* Never guess a destination or fall back to the default device. */ }
      }
    },
    remove(key) {
      try {
        const map = read();
        if (Object.hasOwn(map, id(key))) {
          delete map[id(key)];
          file.write(map);
        }
      } catch { /* Revocation is enforced on the server. */ }
    },
    clear() { try { if (Object.keys(read()).length) file.write({}); } catch { /* Session revocation still applies. */ } },
  };
}
