let connection;
export function postPayload({ nonce, kind, body, sender, generatedNotice }) {
  return { nonce, kind, body, ...sender, ...(!sender && generatedNotice && { generatedNotice }) };
}
const pendingWrites = new Set();
function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open("startupbot-inbox-transfers", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        const entries = db.createObjectStore("entries", { keyPath: ["owner", "nonce"] });
        entries.createIndex("owner", "owner");
        db.createObjectStore("manifests");
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = null; };
        db.onclose = () => { connection = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => { connection = null; throw error; });
  }
  return connection;
}

async function transact(mode, action) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["entries", "manifests"], mode);
    let result;
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error ?? Error("storage_unavailable"));
    try {
      result = action(tx.objectStore("entries"), tx.objectStore("manifests"));
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

function markPending(pending) {
  try {
    document.cookie = "__Host-inbox-pending=1; Path=/; Secure; SameSite=Strict; Max-Age=" + (pending ? 2592000 : 0);
  } catch {}
}

export async function refreshTransferMarker() {
  const count = await transact("readonly", entries => entries.count());
  markPending(count || pendingWrites.size);
}

async function erase(keys) {
  await transact("readwrite", (entries, manifests) => {
    for (const key of keys) {
      entries.delete(key);
      manifests.delete(key);
    }
  });
  await refreshTransferMarker();
}

async function persistBatch(records) {
  // WebKit can keep a live reference to the picked file after IndexedDB commits.
  // A stream snapshot survives deletion of the original during reauthentication.
  if (globalThis.navigator?.vendor === "Apple Computer, Inc.") {
    for (const record of records) {
      if (!record.bytes) continue;
      const copy = await new Response(record.bytes.stream()).blob();
      if (copy.size !== record.bytes.size) throw Error("incomplete_copy");
      record.bytes = copy.slice(0, copy.size, record.bytes.type);
    }
  }
  const store = () => transact("readwrite", entries => {
    for (const record of records) entries.add(record);
  });
  try {
    await store();
  } catch (error) {
    // Some ephemeral WebKit stores accept IndexedDB transactions but reject Blob records.
    // Preserve atomic batches and MIME types, keeping the normal large-file path zero-copy.
    if (!["UnknownError","DataCloneError"].includes(error.name)) throw error;
    for (const record of records) {
      const parts = record.secure?.envelope.parts;
      if (parts) {
        for (let i = 0; i < parts.length; i++) {
          if (parts[i]?.type === "application/octet-stream") throw error;
          if (typeof parts[i] !== "string") parts[i] = await parts[i].text();
        }
      }
      if (!record.bytes) continue;
      record.mime = record.bytes.type;
      record.bytes = await record.bytes.arrayBuffer();
    }
    await store();
  }
}

export function transferStore({ account, warn }) {
  let restored, lastTime = 0;
  function bind(item, owner, saved) {
    const key = [owner, item.nonce];
    return {
      ...item, transfer: { key, owner }, saved,
      async checkpoint(manifest) {
        if (!await saved) return;
        try {
          await transact("readwrite", (entries, manifests) => {
            const found = entries.getKey(key);
            found.onsuccess = () => { if (found.result) manifests.put(manifest, key); };
          });
        } catch {}
      },
    };
  }

  function stage(room, items) {
    if (!items.some(item => item.file)) return items;
    const owner = account();
    const created = lastTime = Math.max(Date.now(), lastTime + 1);
    const batch = items[0].nonce;
    const records = items.map(({file, nonce, body, share, sender, generatedNotice, secure}, index) => ({
      owner, nonce, batch, created, index, sender, room:room.id, afterSeq:room.afterSeq,
      ...(secure ? {secure} : file ? { share, name:file.name, bytes:file.slice(0, file.size, file.type) } : { body, generatedNotice }),
    }));
    markPending(true);
    const store = async () => {
      // A private batch, including its caption, must be durable before the first byte leaves.
      for (const record of records) if (record.secure) {
        const envelope=await record.secure.envelope;
        if (!envelope || envelope.error) throw Error("upload_unavailable");
        record.secure={owner,code:record.secure.code,envelope,...(record.secure.source && {source:record.secure.source})};
      }
      await persistBatch(records);
    };
    const saved = store().then(() => true, () => {
      if (owner === account()) warn();
      return false;
    });
    pendingWrites.add(saved);
    void saved.then(ok => {
      pendingWrites.delete(saved);
      if (ok) markPending(true);
      else void refreshTransferMarker().catch(() => {});
    });
    return items.map(item => bind(item, owner, saved));
  }

  async function remove(item) {
    if (!item.transfer || item.transfer.removing) return;
    item.transfer.removing = true;
    if (!await item.saved) return;
    try { await erase([item.transfer.key]); }
    catch { item.transfer.removing = false; }
  }

  async function send(item, signal, deliver) {
    if (!item.transfer) return deliver();
    const { owner, key } = item.transfer;
    async function attempt() {
      signal.throwIfAborted();
      if (owner !== account()) throw Error("account_changed");
      if (item.restored && !await transact("readonly", entries => entries.getKey(key))) return;
      signal.throwIfAborted();
      await deliver();
      await remove(item);
    }
    if (!navigator.locks) return attempt();
    return navigator.locks.request("inbox-send-" + item.nonce, { signal }, attempt);
  }

  async function restore(rooms, box, preview) {
    const owner = account();
    if (!owner || restored === owner) return;
    restored = owner;
    try {
      const records = await transact("readonly", entries => entries.index("owner").getAll(owner));
      const batches = new Map();
      for (const record of records.sort((a,b) => a.created - b.created || a.index - b.index)) {
        if (!batches.has(record.batch)) batches.set(record.batch, []);
        batches.get(record.batch).push(record);
      }
      for (const records of batches.values()) {
        const { room, afterSeq } = records[0];
        const items = [];
        for (const record of records) {
          const { nonce, bytes, name, body } = record;
          const item = record.secure ? {nonce,secure:record.secure,body:"…"} : bytes ? { nonce, share:record.share, file:new File([bytes], name, {type:record.mime ?? bytes.type}) } :
            { nonce, kind:"text", body, generatedNotice:record.generatedNotice };
          if (record.sender) item.sender = record.sender;
          if (bytes) item.manifest = await transact("readonly", (_, manifests) => manifests.get([owner,nonce]));
          items.push(bind({ ...item, restored:true }, owner, Promise.resolve(true)));
        }
        if (owner !== account() || restored !== owner) return;
        const target = rooms().find(r => r.id === room && r.state === "active" && r.afterSeq === afterSeq);
        if (!target || items.some(item=>!!item.secure!==!!target.encrypted) || target.introduction || target.muted || (target.announcements && !target.isOwner && !target.admin)) {
          await erase(items.map(item => item.transfer.key));
          continue;
        }
        if (items.some(item => box.entries(room).some(entry => entry.nonce === item.nonce))) continue;
        for (const item of items) if (item.file) item.preview = preview(item.file);
        box.enqueue(room, afterSeq, items);
      }
    } catch {
      if (owner === account()) restored = undefined;
    }
  }

  function pause() {
    restored = undefined;
  }

  async function clear(owner) {
    pause();
    if (!owner) return;
    await Promise.allSettled(pendingWrites);
    try {
      await transact("readwrite", (entries, manifests) => {
        const keys = entries.index("owner").getAllKeys(owner);
        keys.onsuccess = () => {
          for (const key of keys.result) {
            entries.delete(key);
            manifests.delete(key);
          }
        };
      });
      await refreshTransferMarker();
    } catch {}
  }
  return { stage, send, remove, restore, pause, clear };
}
