import { t } from "./inbox-i18n.js";
// Never pass a clear draft, file, preview or file name to the network transport.
const cryptography = () => import("./inbox-private-crypto.js");
const path = (room) => "rooms/" + room + "/secure";
const pinned = (owner, room) => "inbox:protected:" + owner + ":" + room;
const trusted = (owner, room, code) => pinned(owner, room) + ":" + code;
const readable = (code) => code.match(/.{1,5}/g).join(" ");
const pending = new Map();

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
  return api(path(room), { nonce, packet: sealed.packet }, signal);
}

export function privacyControls({ el, icon, node, api, refresh, fail, active, paint }) {
  const badge = el("privacy"),
    dialog = el("privacy-review"),
    gate = el("verify-chat");
  let state;
  const cache = new Map();
  const reset = () => {
    state = undefined;
    for (const post of cache.values()) if (post.privateURL) URL.revokeObjectURL(post.privateURL);
    cache.clear();
    dialog.close();
    badge.hidden = gate.hidden = true;
    document.body.classList.remove("encrypted-chat");
  };
  const current = (s) => s && active(s.owner, s.id) && s === state;
  function update(s) {
    if (!current(s)) return;
    document.body.classList.toggle("encrypted-chat", s.locked);
    const label = s.ready
      ? t("privacy.active")
      : s.error
        ? t("personalInbox.unavailable")
        : s.locked
          ? t("privacy.verify")
          : t("privacy.cloud");
    badge.hidden = false;
    badge.title = label;
    badge.setAttribute("aria-label", label);
    badge.replaceChildren(icon(s.ready ? "lock" : "info"), node("span", label));
    gate.hidden = !s.locked || s.ready;
    gate.textContent = s.error
      ? t("chat.retry")
      : s.waiting
        ? t("privacy.waiting")
        : s.missing?.length
          ? t("privacy.missing")
          : t("privacy.compare");
    if (dialog.open && dialog.dataset.code !== (s.code || "")) dialog.close();
  }
  async function review() {
    const s = state;
    if (!current(s)) return;
    if (s.error || (s.locked && !s.code)) {
      await refresh();
      if (!state || !active(s.owner, s.id)) return;
      if (state.error || !state.code) return;
      return review();
    }
    const next = el("privacy-confirm");
    const content = el("privacy-copy");
    dialog.dataset.code = s.code || "";
    content.replaceChildren();
    if (s.locked) {
      el("privacy-title").textContent = s.ready ? t("privacy.active") : t("privacy.verify");
      content.append(node("p", t("privacy.how")));
      const mark = node("code", readable(s.code));
      mark.dir = "ltr";
      mark.id = "security-code";
      content.append(mark);
      for (const member of s.members) {
        const devices = s.keys.filter((k) => k.owner === member.id);
        const line = node(
          "p",
          member.email +
            " · " +
            devices.map((k) => k.kid.slice(0, 8) + (k.kid === s.kid ? " (" + t("privacy.here") + ")" : "")).join(", "),
        );
        line.dir = "auto";
        content.append(line);
      }
      content.append(node("p", t("privacy.notice")));
      content.append(node("p", s.files ? t("privacy.files") : t("privacy.noFiles")));
      next.hidden = s.ready;
      next.textContent = t("privacy.match");
    } else {
      el("privacy-title").textContent = t("privacy.cloud");
      content.append(node("p", t("privacy.warning")));
      next.hidden = !s.enable;
      next.textContent = t("privacy.enable");
    }
    next.onclick = async () => {
      if (!current(state) || state.id !== s.id || state.owner !== s.owner || state.code !== s.code) return;
      next.disabled = true;
      try {
        if (!s.locked) {
          el("compose").hidden = true;
          await api(path(s.id) + "/enable", {});
          localStorage.setItem(pinned(s.owner, s.id), "locked");
        } else {
          localStorage.setItem(trusted(s.owner, s.id, s.code), JSON.stringify(s.keys));
          localStorage.setItem(pinned(s.owner, s.id), s.code);
        }
        dialog.close();
        if (active(s.owner, s.id)) await refresh();
      } catch (error) {
        fail(error);
      } finally {
        next.disabled = false;
      }
    };
    if (!dialog.open) dialog.showModal();
  }
  badge.onclick = gate.onclick = () => review().catch(fail);
  el("privacy-close").onclick = () => dialog.close();

  async function load(room, owner, detail, valid) {
    const id = room.id,
      members = detail.members;
    const s = {
      id,
      owner,
      members,
      locked: !!room.encrypted,
      enable: room.isOwner && !room.twinState && !detail.bots.length && !members.some((m) => m.twinInvited),
      waiting: room.kind === "direct" && members.length < 2,
    };
    try {
      const pin = localStorage.getItem(pinned(owner, id));
      if (pin && !room.encrypted) throw Error("encrypted_room");
      if (room.encrypted) {
        if (!pin) localStorage.setItem(pinned(owner, id), "locked");
        const { device, check, verifyRoster, fingerprint } = await cryptography();
        s.local = await device(owner);
        if (!valid()) return;
        const { keys, missing, files, objectFileBytes } = await api(path(id) + "/keys", s.local.public);
        s.kid = await fingerprint(owner, s.local.public.encryption, s.local.public.signing);
        check(
          keys.some((k) => k.kid === s.kid) &&
            keys.every((k) => members.some((m) => m.id === k.owner)) &&
            members.every((m) => keys.some((k) => k.owner === m.id) || missing.includes(m.id)),
        );
        s.keys = keys;
        s.missing = missing;
        s.files = files;
        if (files && objectFileBytes) s.maxBytes = objectFileBytes;
        if (!missing.length && !s.waiting) {
          s.code = await verifyRoster(id, keys);
          s.ready = pin === s.code && !!localStorage.getItem(trusted(owner, id, pin));
        }
        if (valid()) await decrypt(detail.posts, s);
      }
    } catch {
      s.error = true;
      s.locked = true;
      s.ready = false;
      for (const p of detail.posts) if (p.sealed) p.body = t("privacy.locked");
    }
    if (!valid()) return;
    state = s;
    update(s);
    return s.locked && !s.ready;
  }
  async function decrypt(posts, s = state) {
    if (!s?.locked) return;
    const { check, unseal, packetCode, verifyRoster, openPart, validateAttachment } = await cryptography();
    for (const p of posts) {
      if (!p.sealed) continue;
      try {
        const old = cache.get(p.seq);
        if (old && old.sealed === p.sealed) {
          Object.assign(p, old);
          continue;
        }
        const target = { room: s.id, author: p.authorId, nonce: p.nonce };
        const mark = packetCode(p.sealed);
        const keys = JSON.parse(localStorage.getItem(trusted(s.owner, s.id, mark)));
        check(keys && (await verifyRoster(s.id, keys)) === mark);
        const { body, attachment, parts } = await unseal(s.local, s.owner, keys, target, p.sealed);
        p.body = body;
        p.verified = true;
        if (attachment) {
          p.kind = "file";
          p.body = attachment.name;
          p.fileSize = attachment.size;
          p.loadPrivate = async progress => {
            if (pending.has(p.seq) || !active(s.owner, s.id)) return;
            const done = {};
            pending.set(p.seq, done);
            try {
              const bytes = [],
                inspect = validateAttachment(attachment.name);
              const binary = attachment.size > 100_000_000;
              const width = binary ? 3 : 1;
              const valid = () => active(s.owner, s.id) && cache.get(p.seq) === p;
              for (let i = 0; i < parts; i += width) {
                if (!valid()) return;
                const batch = await Promise.all(Array.from({ length: Math.min(width, parts - i) }, async (_, n) => {
                  const index = i + n;
                  const url = path(s.id) + "/part?post=" + p.seq + "&index=" + index;
                  const packet = binary ? await api(url + "&format=binary") : (await api(url)).packet;
                  if (!valid()) throw Error("unavailable");
                  const data = await openPart(packet, target, index, attachment.key);
                  const partBytes = binary ? 4194304 : 524288;
                  check(data.length === Math.min(partBytes, attachment.size - index * partBytes));
                  return data;
                }));
                for (const data of batch) {
                  inspect.push(data);
                  bytes.push(new Blob([data]));
                }
                progress?.(Math.floor(100 * bytes.length / parts));
              }
              inspect.finish();
              const extension = p.body.split(".").pop().toLowerCase();
              const type =
                {
                  jpg: "image/jpeg",
                  jpeg: "image/jpeg",
                  png: "image/png",
                  webp: "image/webp",
                  gif: "image/gif",
                  webm: "audio/webm",
                  m4a: "audio/mp4",
                  pdf: "application/pdf",
                }[extension] || (/^(txt|csv|md|markdown)$/.test(extension) ? "text/plain" : "application/octet-stream");
              const blob = new Blob(bytes, { type });
              check(blob.size === p.fileSize);
              if (!active(s.owner, s.id) || cache.get(p.seq) !== p) return;
              p.privateURL = URL.createObjectURL(blob);
              paint(p);
            } catch (error) {
              if (active(s.owner, s.id)) fail(error);
            } finally {
              if (pending.get(p.seq) === done) pending.delete(p.seq);
            }
          };
        }
        if (active(s.owner, s.id)) cache.set(p.seq, p);
      } catch {
        p.body = t("privacy.locked");
      }
    }
  }
  function retain(posts) {
    for (const [seq, p] of cache)
      if (!posts.some((post) => post.seq === seq && post.sealed === p.sealed)) {
        if (p.privateURL) URL.revokeObjectURL(p.privateURL);
        cache.delete(seq);
      }
  }
  function stage(room, items) {
    const s = state;
    if (!current(s) || !s.ready || !s.locked || room.id !== s.id) throw Error("devices_changed");
    if (items.some((i) => i.share || i.sender || (i.file && !s.files) || (i.kind && i.kind !== "text")))
      throw Error("attachment_blocked");
    return items.map((item) => {
      const target = { room: s.id, author: s.owner, nonce: item.nonce };
      const envelope = cryptography()
        // Keep large encrypted batches outside the IndexedDB structured clone size limit.
        .then(({ seal }) => seal(s.local, s.keys, target, item.body || "", item.file, part => new Blob([part])))
        .catch((error) => ({ error: error.message }));
      return { ...item, secure: { owner: s.owner, code: s.code, envelope } };
    });
  }
  async function send(room, item, signal) {
    if (item.saved) await item.saved;
    return deliverPrivate(api, room, item, signal);
  }
  return { load, decrypt, reset, retain, send, stage, maxBytes: () => state?.maxBytes, files: () => !!state?.files, locked: () => !!state?.locked };
}
