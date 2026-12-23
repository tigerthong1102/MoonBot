export const path = (room) => "rooms/" + room + "/secure";
export const pinned = (owner, room) => "inbox:protected:" + owner + ":" + room;

export async function deliverPrivate(api, room, item, signal) {
  const { owner, code } = item.secure;
  const nonce = item.nonce;
  let start = 0, received;
  if (item.restored || item.attempted) {
    const result = await api(path(room) + "/progress?nonce=" + nonce, undefined, signal);
    if (result.sent) return;
    start = result.uploaded;
    if (result.received) received = new Set(result.received);
  }
  const sealed = await item.secure.envelope;
  if (!sealed || sealed.error) throw Error(sealed?.error || "upload_unavailable");
  const requireVerified = () => {
    if (localStorage.getItem(pinned(owner, room)) !== code) throw Error("devices_changed");
  };
  requireVerified();
  item.attempted = true;
  const binary = sealed.parts[0]?.type === "application/octet-stream";
  const width = binary ? 3 : 1;
  let completed = start;
  for (let offset = received ? 0 : start; offset < sealed.parts.length; offset += width) {
    const batch = sealed.parts.slice(offset, offset + width);
    const results = await Promise.allSettled(batch.map(async (part, n) => {
      const index = offset + n;
      if (received?.has(index)) return;
      if (binary) {
        requireVerified();
        await api(path(room) + "/part?nonce=" + nonce + "&index=" + index, part, signal);
      } else {
        const packet = typeof part === "string" ? part : await part.text();
        requireVerified();
        await api(path(room) + "/part", { nonce, index, packet }, signal);
      }
      item.progress?.(Math.floor(99 * ++completed / sealed.parts.length));
    }));
    const error = results.find(r => r.status === "rejected");
    if (error) throw error.reason;
  }
  requireVerified();
  return api(path(room), { nonce, packet: sealed.packet, ...(item.secure.source && {source:item.secure.source}) }, signal);
}
