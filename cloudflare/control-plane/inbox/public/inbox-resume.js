import { refreshTransferMarker, transferStore } from "./inbox-transfers.js";
import { uploadFile } from "./inbox-upload.js";

async function resume() {
  const controller = new AbortController();
  const { signal } = controller;
  const meResponse = await fetch("/api/me", { signal });
  if (!meResponse.ok) return;
  const me = await meResponse.json();
  if (!me.id || me.usernameRequired) return;
  const headers = { "x-inbox-sender":me.id };
  const response = await fetch("/api/rooms", { headers, signal });
  if (!response.ok) return;
  const { rooms } = await response.json();
  const transfers = transferStore({ account: () => me.id });
  const batches = [];
  await transfers.restore(() => rooms, {
    entries: () => [],
    enqueue(room, _, items) { batches.push({room, items}); },
  }, () => null);
  for (const {room, items} of batches) {
    for (const item of items) {
      if (signal.aborted) return;
      try {
        await transfers.send(item, signal, async () => {
          if (item.file) return uploadFile(room, item, me, signal, () => controller.abort());
          const result = await fetch("/api/rooms/" + room + "/posts", {
            method:"POST", signal, headers:{ ...headers, "content-type":"application/json" },
            body:JSON.stringify({ nonce:item.nonce, kind:"text", body:item.body, ...item.sender }),
          });
          if (!result.ok) throw Error("caption_failed");
        });
      } catch { break; }
    }
  }
  await refreshTransferMarker();
}

resume().catch(() => {}).finally(() => location.replace("/uploads-finished"));
